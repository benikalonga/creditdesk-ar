import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  addDays,
  allocateOldestFirst,
  codeSchema,
  creditCheck,
  creditNoteSchema,
  customerSchema,
  dunningDecision,
  idSchema,
  invoiceIssueSchema,
  isoDateSchema,
  promiseSchema,
  receiptSchema,
  type OpenItem,
} from '@creditdesk/shared';
import type { Conn } from '../db/pool';
import { ConflictError, DomainError, NotFoundError, invariant } from '../errors';
import type { RequestContext } from '../http/context';
import type { Change, CommandRegistry } from '../sync/engine';

const CLERK = 'AR_CLERK';
const MANAGER = 'CREDIT_MANAGER';
/** Clerks may issue credit notes up to this share of the invoice (basis points); above needs a manager. */
const CLERK_CN_BPS = 500;

function requireRole(ctx: RequestContext, ...roles: string[]): void {
  if (!roles.some((r) => ctx.roles.includes(r))) throw new DomainError(`Requires role ${roles.join(' or ')}`, 'FORBIDDEN');
}
function requireScope(ctx: RequestContext, company: string): void {
  if (!ctx.scopes.includes(company)) throw new DomainError(`Device is not scoped to company ${company}`, 'FORBIDDEN');
}

async function lockCustomer(conn: Conn, code: string, ctx: RequestContext) {
  const [c] = await conn.query('SELECT * FROM customers WHERE code = ? FOR UPDATE', [code]);
  if (!c) throw new NotFoundError(`Customer ${code}`);
  requireScope(ctx, c.company_code);
  return c;
}

async function openItems(conn: Conn, customer: string): Promise<OpenItem[]> {
  const rows = await conn.query('SELECT id, issue_date, due_date, open_amount FROM invoices WHERE customer_code = ? AND open_amount > 0', [customer]);
  return rows.map((r: Record<string, unknown>) => ({ id: String(r.id), issueDate: String(r.issue_date), dueDate: String(r.due_date), openAmount: Number(r.open_amount) }));
}

async function unappliedCash(conn: Conn, customer: string): Promise<number> {
  const [r] = await conn.query('SELECT COALESCE(SUM(unapplied), 0) AS u FROM receipts WHERE customer_code = ?', [customer]);
  return Number(r.u);
}

const customerChange = (c: Record<string, unknown>): Change => ({
  entity: 'customer', id: String(c.code), scope: String(c.company_code),
  data: { id: c.code, code: c.code, companyCode: c.company_code, creditLimit: Number(c.credit_limit), termsDays: Number(c.terms_days), riskClass: c.risk_class, onHold: Boolean(c.on_hold), holdReason: c.hold_reason, version: Number(c.version) },
});

async function invoiceChanges(conn: Conn, ids: string[]): Promise<Change[]> {
  if (!ids.length) return [];
  const rows = await conn.query('SELECT * FROM invoices WHERE id IN (?)', [ids]);
  return rows.map((r: Record<string, unknown>): Change => ({
    entity: 'invoice', id: String(r.id), scope: String(r.company_code),
    data: { id: r.id, companyCode: r.company_code, customerCode: r.customer_code, invoiceNo: r.invoice_no, issueDate: r.issue_date, dueDate: r.due_date, amount: Number(r.amount), openAmount: Number(r.open_amount), overrideBy: r.override_by, createdBy: r.created_by },
  }));
}

async function receiptChange(conn: Conn, id: string): Promise<Change> {
  const [r] = await conn.query('SELECT * FROM receipts WHERE id = ?', [id]);
  return {
    entity: 'receipt', id, scope: r.company_code,
    data: { id, companyCode: r.company_code, customerCode: r.customer_code, receivedOn: r.received_on, amount: Number(r.amount), unapplied: Number(r.unapplied), reference: r.reference, createdBy: r.created_by },
  };
}

/** Apply allocations to invoices under lock; returns touched invoice ids. */
async function applyAllocations(conn: Conn, customer: string, allocations: Array<{ invoiceId: string; amount: number }>, source: { receiptId?: string; creditNoteId?: string }, on: string): Promise<string[]> {
  const touched: string[] = [];
  for (const a of allocations) {
    const [inv] = await conn.query('SELECT customer_code, open_amount FROM invoices WHERE id = ? FOR UPDATE', [a.invoiceId]);
    invariant(inv && inv.customer_code === customer, 'Allocation to an invoice of another customer');
    invariant(a.amount <= Number(inv.open_amount), `Allocation exceeds the open amount of the invoice (${inv.open_amount})`);
    await conn.query('UPDATE invoices SET open_amount = open_amount - ? WHERE id = ?', [a.amount, a.invoiceId]);
    await conn.query('INSERT INTO allocations (invoice_id, receipt_id, credit_note_id, amount, allocated_on) VALUES (?, ?, ?, ?, ?)', [
      a.invoiceId, source.receiptId ?? null, source.creditNoteId ?? null, a.amount, on,
    ]);
    touched.push(a.invoiceId);
  }
  return touched;
}

const holdSchema = z.object({ code: codeSchema, onHold: z.boolean(), reason: z.string().min(5).max(200), version: z.number().int().positive() });
const upsertSchema = customerSchema.extend({ version: z.number().int().min(0) });
const dunningRunSchema = z.object({ companyCode: codeSchema, asOf: isoDateSchema });
const applySchema = z.object({ receiptId: idSchema });

export const receivableCommands: CommandRegistry = {
  async 'customer.upsert'(conn, raw, ctx) {
    requireRole(ctx, MANAGER);
    const d = upsertSchema.parse(raw);
    requireScope(ctx, d.companyCode);
    const [c] = await conn.query('SELECT * FROM customers WHERE code = ? FOR UPDATE', [d.code]);
    if (!c) {
      invariant(d.version === 0, 'Customer does not exist yet');
      await conn.query('INSERT INTO customers (code, company_code, credit_limit, terms_days, risk_class) VALUES (?, ?, ?, ?, ?)', [d.code, d.companyCode, d.creditLimit, d.termsDays, d.riskClass]);
    } else {
      invariant(c.company_code === d.companyCode, 'Customer belongs to another company');
      if (Number(c.version) !== d.version) throw new ConflictError('Customer was changed elsewhere', customerChange(c).data);
      await conn.query('UPDATE customers SET credit_limit = ?, terms_days = ?, risk_class = ?, version = version + 1 WHERE code = ?', [d.creditLimit, d.termsDays, d.riskClass, d.code]);
    }
    const [after] = await conn.query('SELECT * FROM customers WHERE code = ?', [d.code]);
    return [customerChange(after)];
  },

  async 'customer.hold'(conn, raw, ctx) {
    requireRole(ctx, MANAGER);
    const d = holdSchema.parse(raw);
    const c = await lockCustomer(conn, d.code, ctx);
    if (Number(c.version) !== d.version) throw new ConflictError('Customer was changed elsewhere', customerChange(c).data);
    await conn.query('UPDATE customers SET on_hold = ?, hold_reason = ?, version = version + 1 WHERE code = ?', [d.onHold ? 1 : 0, d.reason, d.code]);
    const [after] = await conn.query('SELECT * FROM customers WHERE code = ?', [d.code]);
    return [customerChange(after)];
  },

  async 'invoice.issue'(conn, raw, ctx) {
    requireRole(ctx, CLERK, MANAGER);
    const d = invoiceIssueSchema.parse(raw);
    requireScope(ctx, d.companyCode);
    const c = await lockCustomer(conn, d.customerCode, ctx);
    invariant(c.company_code === d.companyCode, 'Customer belongs to another company');
    const check = creditCheck({ creditLimit: Number(c.credit_limit), onHold: Boolean(c.on_hold) }, await openItems(conn, d.customerCode), await unappliedCash(conn, d.customerCode), d.amount, d.issueDate);
    let overrideBy: string | null = null;
    if (!check.ok) {
      invariant(ctx.roles.includes(MANAGER) && (d.overrideReason ?? '').trim().length >= 10, `Credit check failed (${check.reasons.join(', ')}); a credit manager override with a reason is required`);
      overrideBy = ctx.actorId;
    }
    const [dup] = await conn.query('SELECT id FROM invoices WHERE company_code = ? AND invoice_no = ?', [d.companyCode, d.invoiceNo]);
    invariant(!dup, `Invoice ${d.invoiceNo} already exists`);
    await conn.query(
      'INSERT INTO invoices (id, company_code, customer_code, invoice_no, issue_date, due_date, amount, open_amount, override_by, override_reason, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [d.id, d.companyCode, d.customerCode, d.invoiceNo, d.issueDate, addDays(d.issueDate, Number(c.terms_days)), d.amount, d.amount, overrideBy, overrideBy ? d.overrideReason : null, ctx.actorId],
    );
    return invoiceChanges(conn, [d.id]);
  },

  async 'receipt.record'(conn, raw, ctx) {
    requireRole(ctx, CLERK, MANAGER);
    const d = receiptSchema.parse(raw);
    requireScope(ctx, d.companyCode);
    await lockCustomer(conn, d.customerCode, ctx);
    const items = await openItems(conn, d.customerCode);
    const plan = d.allocations ?? allocateOldestFirst(items, d.amount).allocations.map((a) => ({ invoiceId: a.itemId, amount: a.amount }));
    const allocated = plan.reduce((a, x) => a + x.amount, 0);
    invariant(allocated <= d.amount, 'Allocations exceed the receipt amount');
    await conn.query('INSERT INTO receipts (id, company_code, customer_code, received_on, amount, unapplied, reference, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      d.id, d.companyCode, d.customerCode, d.receivedOn, d.amount, d.amount - allocated, d.reference, ctx.actorId,
    ]);
    const touched = await applyAllocations(conn, d.customerCode, plan, { receiptId: d.id }, d.receivedOn);
    return [await receiptChange(conn, d.id), ...(await invoiceChanges(conn, touched))];
  },

  async 'receipt.applyUnapplied'(conn, raw, ctx) {
    requireRole(ctx, CLERK, MANAGER);
    const { receiptId } = applySchema.parse(raw);
    const [r] = await conn.query('SELECT * FROM receipts WHERE id = ? FOR UPDATE', [receiptId]);
    if (!r) throw new NotFoundError('Receipt');
    await lockCustomer(conn, r.customer_code, ctx);
    invariant(Number(r.unapplied) > 0, 'Receipt is fully applied');
    const { allocations } = allocateOldestFirst(await openItems(conn, r.customer_code), Number(r.unapplied));
    invariant(allocations.length > 0, 'No open invoices to apply to');
    const plan = allocations.map((a) => ({ invoiceId: a.itemId, amount: a.amount }));
    const touched = await applyAllocations(conn, r.customer_code, plan, { receiptId }, new Date().toISOString().slice(0, 10));
    await conn.query('UPDATE receipts SET unapplied = unapplied - ? WHERE id = ?', [plan.reduce((a, x) => a + x.amount, 0), receiptId]);
    return [await receiptChange(conn, receiptId), ...(await invoiceChanges(conn, touched))];
  },

  async 'creditNote.issue'(conn, raw, ctx) {
    requireRole(ctx, CLERK, MANAGER);
    const d = creditNoteSchema.parse(raw);
    const [inv] = await conn.query('SELECT * FROM invoices WHERE id = ?', [d.invoiceId]);
    if (!inv) throw new NotFoundError('Invoice');
    await lockCustomer(conn, inv.customer_code, ctx);
    if (!ctx.roles.includes(MANAGER)) {
      invariant(d.amount * 10_000 <= Number(inv.amount) * CLERK_CN_BPS, `Credit notes above ${CLERK_CN_BPS / 100}% of the invoice need a credit manager`);
    }
    await conn.query('INSERT INTO credit_notes (id, invoice_id, amount, reason, created_by) VALUES (?, ?, ?, ?, ?)', [d.id, d.invoiceId, d.amount, d.reason, ctx.actorId]);
    const touched = await applyAllocations(conn, inv.customer_code, [{ invoiceId: d.invoiceId, amount: d.amount }], { creditNoteId: d.id }, new Date().toISOString().slice(0, 10));
    return [
      { entity: 'creditNote', id: d.id, scope: inv.company_code, data: { id: d.id, invoiceId: d.invoiceId, customerCode: inv.customer_code, amount: d.amount, reason: d.reason, createdBy: ctx.actorId } },
      ...(await invoiceChanges(conn, touched)),
    ];
  },

  async 'promise.record'(conn, raw, ctx) {
    requireRole(ctx, CLERK, MANAGER);
    const d = promiseSchema.parse(raw);
    requireScope(ctx, d.companyCode);
    await lockCustomer(conn, d.customerCode, ctx);
    const today = new Date().toISOString().slice(0, 10);
    invariant(d.promisedDate >= today, 'Promised date cannot be in the past');
    const [open] = await conn.query("SELECT COUNT(*) AS n FROM promises WHERE customer_code = ? AND status = 'OPEN'", [d.customerCode]);
    invariant(Number(open.n) === 0, 'Customer already has an open promise to pay');
    await conn.query('INSERT INTO promises (id, company_code, customer_code, amount, promised_date, recorded_on, recorded_by) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      d.id, d.companyCode, d.customerCode, d.amount, d.promisedDate, today, ctx.actorId,
    ]);
    return [{ entity: 'promise', id: d.id, scope: d.companyCode, data: { ...d, recordedOn: today, status: 'OPEN', recordedBy: ctx.actorId } }];
  },

  /** Settle due promises, then issue the next dunning letter per customer and apply holds. */
  async 'dunning.run'(conn, raw, ctx) {
    requireRole(ctx, MANAGER);
    const d = dunningRunSchema.parse(raw);
    requireScope(ctx, d.companyCode);
    await conn.query('SELECT code FROM companies WHERE code = ? FOR UPDATE', [d.companyCode]);
    const changes: Change[] = [];

    const due = await conn.query("SELECT * FROM promises WHERE company_code = ? AND status = 'OPEN' AND promised_date < ?", [d.companyCode, d.asOf]);
    for (const p of due) {
      const [paid] = await conn.query('SELECT COALESCE(SUM(amount), 0) AS s FROM receipts WHERE customer_code = ? AND received_on BETWEEN ? AND ?', [p.customer_code, p.recorded_on, p.promised_date]);
      const status = Number(paid.s) >= Number(p.amount) ? 'KEPT' : 'BROKEN';
      await conn.query('UPDATE promises SET status = ? WHERE id = ?', [status, p.id]);
      changes.push({ entity: 'promise', id: p.id, scope: d.companyCode, data: { id: p.id, companyCode: d.companyCode, customerCode: p.customer_code, amount: Number(p.amount), promisedDate: p.promised_date, recordedOn: p.recorded_on, status, recordedBy: p.recorded_by } });
    }

    const customers = await conn.query('SELECT * FROM customers WHERE company_code = ? FOR UPDATE', [d.companyCode]);
    for (const c of customers) {
      const items = await openItems(conn, c.code);
      const [last] = await conn.query('SELECT level, as_of FROM dunning_letters WHERE customer_code = ? ORDER BY as_of DESC, level DESC LIMIT 1', [c.code]);
      const [promise] = await conn.query("SELECT amount, promised_date FROM promises WHERE customer_code = ? AND status = 'OPEN'", [c.code]);
      // A letter only counts for the current cycle if it was sent after the oldest item now overdue fell due;
      // once a customer clears their arrears, the next overdue invoice starts again at level 1.
      const oldestOverdue = items.filter((i) => i.dueDate < d.asOf).map((i) => i.dueDate).sort()[0];
      const lastLetter = last && oldestOverdue && String(last.as_of) > oldestOverdue ? { level: Number(last.level), sentOn: String(last.as_of) } : null;
      const decision = dunningDecision(items, d.asOf, lastLetter, promise ? { amount: Number(promise.amount), promisedDate: String(promise.promised_date) } : null);
      if (!decision) continue;
      const [co] = await conn.query('SELECT next_letter_no FROM companies WHERE code = ?', [d.companyCode]);
      const id = randomUUID();
      const letterNo = Number(co.next_letter_no);
      await conn.query('UPDATE companies SET next_letter_no = next_letter_no + 1 WHERE code = ?', [d.companyCode]);
      await conn.query('INSERT INTO dunning_letters (id, company_code, letter_no, customer_code, level, as_of, overdue, max_dpd, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        id, d.companyCode, letterNo, c.code, decision.level, d.asOf, decision.overdue, decision.maxDpd, ctx.actorId,
      ]);
      changes.push({ entity: 'dunningLetter', id, scope: d.companyCode, data: { id, companyCode: d.companyCode, letterNo, customerCode: c.code, level: decision.level, asOf: d.asOf, overdue: decision.overdue, maxDpd: decision.maxDpd } });
      if (decision.hold && !c.on_hold) {
        await conn.query('UPDATE customers SET on_hold = 1, hold_reason = ?, version = version + 1 WHERE code = ?', [`Automatic hold at dunning level ${decision.level}`, c.code]);
        const [after] = await conn.query('SELECT * FROM customers WHERE code = ?', [c.code]);
        changes.push(customerChange(after));
      }
    }
    return changes;
  },
};
