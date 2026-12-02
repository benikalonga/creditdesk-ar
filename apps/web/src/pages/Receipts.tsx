import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState, type FormEvent } from 'react';
import { allocateOldestFirst, toMinor } from '@creditdesk/shared';
import { Card, Empty, Field, PendingTag } from '../components/ui';
import { db } from '../db/local';
import { today, useCompany } from '../hooks/useCompany';
import { syncManager } from '../sync/manager';

export function Receipts() {
  const { code, currency, fmt, actorId } = useCompany();
  const customers = useLiveQuery(() => db.customers.where('companyCode').equals(code).sortBy('code'), [code], []);
  const receipts = useLiveQuery(() => db.receipts.where('companyCode').equals(code).reverse().sortBy('receivedOn'), [code], []);
  const [f, setF] = useState({ customerCode: '', amount: '', receivedOn: today(), reference: '' });
  const [error, setError] = useState('');
  const open = useLiveQuery(() => db.invoices.where('customerCode').equals(f.customerCode).filter((i) => i.openAmount > 0).toArray(), [f.customerCode], []);

  const amount = useMemo(() => {
    try {
      return f.amount ? toMinor(f.amount, currency) : 0;
    } catch {
      return 0;
    }
  }, [f.amount, currency]);
  const preview = amount > 0 ? allocateOldestFirst(open, amount) : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!amount) return setError('Enter a valid amount');
    const id = crypto.randomUUID();
    const data = { id, companyCode: code, customerCode: f.customerCode, receivedOn: f.receivedOn, amount, reference: f.reference };
    await db.transaction('rw', db.receipts, db.invoices, db.outbox, async () => {
      await db.receipts.add({ ...data, unapplied: preview?.unapplied ?? amount, createdBy: actorId, _pending: 1 });
      for (const a of preview?.allocations ?? []) {
        const inv = await db.invoices.get(a.itemId);
        if (inv) await db.invoices.update(a.itemId, { openAmount: inv.openAmount - a.amount });
      }
      await syncManager.enqueue('receipt', 'record', data, { table: 'receipts', id });
    });
    setF({ ...f, amount: '', reference: '' });
  };

  return (
    <>
      <Card title="Record receipt">
        <form className="form" onSubmit={submit}>
          <div className="grid">
            <Field label="Customer">
              <select value={f.customerCode} onChange={(e) => setF({ ...f, customerCode: e.target.value })} required>
                <option value="">Select…</option>
                {customers.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
              </select>
            </Field>
            <Field label={`Amount (${currency})`}><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
            <Field label="Received on"><input type="date" value={f.receivedOn} onChange={(e) => setF({ ...f, receivedOn: e.target.value })} required /></Field>
            <Field label="Bank reference"><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} maxLength={60} required /></Field>
          </div>
          {preview && (
            <div>
              <p className="muted">Applied oldest-due-first:</p>
              <ul className="list">
                {preview.allocations.map((a) => <li key={a.itemId}><span>{open.find((i) => i.id === a.itemId)?.invoiceNo}</span><span>{fmt(a.amount)}</span></li>)}
                {preview.unapplied > 0 && <li><span>Unapplied (on account)</span><strong>{fmt(preview.unapplied)}</strong></li>}
              </ul>
            </div>
          )}
          <button className="primary" type="submit">Record & apply</button>
          {error && <p className="error">{error}</p>}
        </form>
      </Card>
      <Card title="Receipts">
        {receipts.length === 0 && <Empty>No receipts.</Empty>}
        <table>
          <thead><tr><th>Date</th><th>Customer</th><th>Reference</th><th className="num">Amount</th><th className="num">Unapplied</th><th /></tr></thead>
          <tbody>
            {receipts.map((r) => (
              <tr key={r.id}>
                <td>{r.receivedOn}</td><td>{r.customerCode}</td><td>{r.reference} <PendingTag pending={r._pending} /></td>
                <td className="num">{fmt(r.amount)}</td><td className="num">{fmt(r.unapplied)}</td>
                <td>{r.unapplied > 0 && !r._pending && <button onClick={() => void syncManager.enqueue('receipt', 'applyUnapplied', { receiptId: r.id })}>Apply</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
