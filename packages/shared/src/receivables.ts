import { z } from 'zod';
import { codeSchema, idSchema, isoDateSchema } from './sync';

/** Receivables and credit-control rules shared by client and server. Amounts in minor units. */

export interface OpenItem {
  id: string;
  dueDate: string;
  issueDate: string;
  openAmount: number;
}

export const AGEING_BUCKETS = ['CURRENT', 'D1_30', 'D31_60', 'D61_90', 'D90_PLUS'] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];

export function daysPastDue(dueDate: string, asOf: string): number {
  return Math.round((Date.parse(asOf + 'T00:00:00Z') - Date.parse(dueDate + 'T00:00:00Z')) / 86_400_000);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

export function bucketOf(dpd: number): AgeingBucket {
  if (dpd <= 0) return 'CURRENT';
  if (dpd <= 30) return 'D1_30';
  if (dpd <= 60) return 'D31_60';
  if (dpd <= 90) return 'D61_90';
  return 'D90_PLUS';
}

export function ageing(items: OpenItem[], asOf: string): Record<AgeingBucket, number> & { total: number } {
  const out = { CURRENT: 0, D1_30: 0, D31_60: 0, D61_90: 0, D90_PLUS: 0, total: 0 };
  for (const i of items) {
    if (i.openAmount === 0 || i.issueDate > asOf) continue;
    out[bucketOf(daysPastDue(i.dueDate, asOf))] += i.openAmount;
    out.total += i.openAmount;
  }
  return out;
}

/** Allocate a receipt to open items, oldest due date first (then oldest issue date). */
export function allocateOldestFirst(items: OpenItem[], amount: number): { allocations: Array<{ itemId: string; amount: number }>; unapplied: number } {
  let left = amount;
  const allocations: Array<{ itemId: string; amount: number }> = [];
  const sorted = [...items].filter((i) => i.openAmount > 0).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.issueDate.localeCompare(b.issueDate) || a.id.localeCompare(b.id));
  for (const i of sorted) {
    if (left <= 0) break;
    const take = Math.min(left, i.openAmount);
    allocations.push({ itemId: i.id, amount: take });
    left -= take;
  }
  return { allocations, unapplied: left };
}

export interface CreditCheck {
  exposure: number;
  available: number;
  ok: boolean;
  reasons: string[];
}

/**
 * Exposure = open invoices - unapplied cash + the new amount. A customer passes when
 * not on hold, has nothing more than `maxDaysPastDue` overdue, and stays within the limit.
 */
export function creditCheck(
  customer: { creditLimit: number; onHold: boolean },
  items: OpenItem[],
  unappliedCash: number,
  newAmount: number,
  asOf: string,
  maxDaysPastDue = 60,
): CreditCheck {
  const open = items.reduce((a, i) => a + i.openAmount, 0);
  const exposure = open - unappliedCash + newAmount;
  const reasons: string[] = [];
  if (customer.onHold) reasons.push('ON_HOLD');
  if (exposure > customer.creditLimit) reasons.push('OVER_LIMIT');
  if (items.some((i) => i.openAmount > 0 && daysPastDue(i.dueDate, asOf) > maxDaysPastDue)) reasons.push('SEVERELY_OVERDUE');
  return { exposure, available: customer.creditLimit - exposure + newAmount, ok: reasons.length === 0, reasons };
}

export interface DunningLevel {
  level: number;
  minDaysPastDue: number;
  /** Put the account on credit hold when this level is reached. */
  hold: boolean;
}

export const DEFAULT_DUNNING: DunningLevel[] = [
  { level: 1, minDaysPastDue: 7, hold: false },
  { level: 2, minDaysPastDue: 30, hold: false },
  { level: 3, minDaysPastDue: 60, hold: true },
  { level: 4, minDaysPastDue: 90, hold: true },
];

/**
 * Decide the next dunning letter for a customer. Escalate only above the last level sent,
 * respect a minimum gap between letters, and stay quiet while an unbroken promise to pay
 * covers the overdue amount.
 */
export function dunningDecision(
  items: OpenItem[],
  asOf: string,
  last: { level: number; sentOn: string } | null,
  promise: { amount: number; promisedDate: string } | null,
  levels: DunningLevel[] = DEFAULT_DUNNING,
  minGapDays = 7,
): { level: number; hold: boolean; overdue: number; maxDpd: number } | null {
  const overdueItems = items.filter((i) => i.openAmount > 0 && daysPastDue(i.dueDate, asOf) > 0);
  if (!overdueItems.length) return null;
  const overdue = overdueItems.reduce((a, i) => a + i.openAmount, 0);
  const maxDpd = Math.max(...overdueItems.map((i) => daysPastDue(i.dueDate, asOf)));
  if (promise && promise.promisedDate >= asOf && promise.amount >= overdue) return null;
  const target = [...levels].reverse().find((l) => maxDpd >= l.minDaysPastDue);
  if (!target) return null;
  if (last && target.level <= last.level) return null;
  if (last && daysPastDue(last.sentOn, asOf) < minGapDays) return null;
  return { level: target.level, hold: target.hold, overdue, maxDpd };
}

/** Countback DSO: walk back through monthly sales until the receivable balance is consumed. */
export function dsoCountback(receivable: number, monthlySales: Array<{ days: number; sales: number }>): number {
  let left = receivable;
  let days = 0;
  for (const m of monthlySales) {
    if (left <= 0) break;
    if (m.sales <= 0) {
      days += m.days;
      continue;
    }
    if (left >= m.sales) {
      days += m.days;
      left -= m.sales;
    } else {
      days += (left / m.sales) * m.days;
      left = 0;
    }
  }
  return Math.round(days * 10) / 10;
}

export const customerSchema = z.object({
  code: z.string().regex(/^CUST_[A-Z0-9_]{2,28}$/, 'Customer code must look like CUST_XXX (no names)'),
  companyCode: codeSchema,
  creditLimit: z.number().int().min(0),
  termsDays: z.number().int().min(0).max(180),
  riskClass: z.enum(['A', 'B', 'C', 'D']),
});

export const invoiceIssueSchema = z.object({
  id: idSchema,
  companyCode: codeSchema,
  customerCode: codeSchema,
  invoiceNo: z.string().regex(/^[A-Z0-9][A-Z0-9_/-]{0,30}$/),
  issueDate: isoDateSchema,
  amount: z.number().int().positive(),
  overrideReason: z.string().max(200).optional(),
});

export const receiptSchema = z.object({
  id: idSchema,
  companyCode: codeSchema,
  customerCode: codeSchema,
  receivedOn: isoDateSchema,
  amount: z.number().int().positive(),
  reference: z.string().min(1).max(60),
  /** Explicit allocations (remittance advice); omitted = oldest-due-first. */
  allocations: z.array(z.object({ invoiceId: idSchema, amount: z.number().int().positive() })).max(100).optional(),
});

export const creditNoteSchema = z.object({
  id: idSchema,
  invoiceId: idSchema,
  amount: z.number().int().positive(),
  reason: z.enum(['PRICE_DISPUTE', 'RETURN', 'DAMAGED', 'GOODWILL', 'BILLING_ERROR']),
});

export const promiseSchema = z.object({
  id: idSchema,
  companyCode: codeSchema,
  customerCode: codeSchema,
  amount: z.number().int().positive(),
  promisedDate: isoDateSchema,
});
