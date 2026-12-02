import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState, type FormEvent } from 'react';
import { addDays, creditCheck, toMinor } from '@creditdesk/shared';
import { Card, Empty, Field, PendingTag } from '../components/ui';
import { db } from '../db/local';
import { today, useCompany } from '../hooks/useCompany';
import { syncManager } from '../sync/manager';

export function Invoices() {
  const { code, currency, fmt, hasRole, actorId } = useCompany();
  const customers = useLiveQuery(() => db.customers.where('companyCode').equals(code).sortBy('code'), [code], []);
  const invoices = useLiveQuery(() => db.invoices.where('companyCode').equals(code).reverse().sortBy('issueDate'), [code], []);
  const receipts = useLiveQuery(() => db.receipts.where('companyCode').equals(code).toArray(), [code], []);
  const [f, setF] = useState({ customerCode: '', invoiceNo: '', issueDate: today(), amount: '', override: '' });
  const [error, setError] = useState('');

  const amount = useMemo(() => {
    try {
      return f.amount ? toMinor(f.amount, currency) : 0;
    } catch {
      return null;
    }
  }, [f.amount, currency]);
  const customer = customers.find((c) => c.code === f.customerCode);
  const check = customer && amount
    ? creditCheck(customer, invoices.filter((i) => i.customerCode === customer.code && i.openAmount > 0), receipts.filter((r) => r.customerCode === customer.code).reduce((a, r) => a + r.unapplied, 0), amount, f.issueDate)
    : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!customer || !amount) return setError('Pick a customer and a valid amount.');
    if (check && !check.ok && !(hasRole('CREDIT_MANAGER') && f.override.trim().length >= 10)) return setError('Credit check failed - a credit manager must override with a reason (10+ characters).');
    if (invoices.some((i) => i.invoiceNo === f.invoiceNo)) return setError('Invoice number already used.');
    const id = crypto.randomUUID();
    const data = { id, companyCode: code, customerCode: customer.code, invoiceNo: f.invoiceNo, issueDate: f.issueDate, amount, overrideReason: f.override || undefined };
    await db.transaction('rw', db.invoices, db.outbox, async () => {
      await db.invoices.add({ ...data, dueDate: addDays(f.issueDate, customer.termsDays), openAmount: amount, overrideBy: check?.ok ? null : actorId, createdBy: actorId, _pending: 1 });
      await syncManager.enqueue('invoice', 'issue', data, { table: 'invoices', id });
    });
    setF({ ...f, invoiceNo: '', amount: '', override: '' });
  };

  return (
    <>
      <Card title="Issue invoice">
        <form className="form" onSubmit={submit}>
          <div className="grid">
            <Field label="Customer">
              <select value={f.customerCode} onChange={(e) => setF({ ...f, customerCode: e.target.value })} required>
                <option value="">Select…</option>
                {customers.map((c) => <option key={c.code} value={c.code}>{c.code}{c.onHold ? ' (on hold)' : ''}</option>)}
              </select>
            </Field>
            <Field label="Invoice no."><input value={f.invoiceNo} onChange={(e) => setF({ ...f, invoiceNo: e.target.value.toUpperCase() })} pattern="[A-Z0-9][A-Z0-9_/-]{0,30}" required /></Field>
            <Field label="Issue date"><input type="date" value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} required /></Field>
            <Field label={`Amount (${currency})`}><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
          </div>
          {check && (
            <p className={check.ok ? 'muted' : 'error'}>
              Exposure after invoice {fmt(check.exposure)} of {fmt(customer!.creditLimit)} · {check.ok ? 'credit check passed' : `blocked: ${check.reasons.join(', ')}`}
            </p>
          )}
          {check && !check.ok && hasRole('CREDIT_MANAGER') && (
            <Field label="Override reason (credit manager)"><input value={f.override} onChange={(e) => setF({ ...f, override: e.target.value })} minLength={10} /></Field>
          )}
          <button className="primary" type="submit">Issue</button>
          {error && <p className="error">{error}</p>}
        </form>
      </Card>
      <Card title="Recent invoices">
        {invoices.length === 0 && <Empty>No invoices.</Empty>}
        <table>
          <thead><tr><th>No.</th><th>Customer</th><th>Issued</th><th>Due</th><th className="num">Amount</th><th className="num">Open</th></tr></thead>
          <tbody>
            {invoices.slice(0, 100).map((i) => (
              <tr key={i.id}>
                <td>{i.invoiceNo} <PendingTag pending={i._pending} />{i.overrideBy && <span className="tag tag-warn">override</span>}</td>
                <td>{i.customerCode}</td><td>{i.issueDate}</td><td>{i.dueDate}</td><td className="num">{fmt(i.amount)}</td><td className="num">{fmt(i.openAmount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
