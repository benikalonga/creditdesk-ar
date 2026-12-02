import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { creditCheck, daysPastDue, toMinor } from '@creditdesk/shared';
import { Card, Empty, Field, PendingTag, Stat } from '../components/ui';
import { db } from '../db/local';
import { today, useCompany } from '../hooks/useCompany';
import { syncManager } from '../sync/manager';

export function CustomerDetail() {
  const { code: customerCode = '' } = useParams();
  const { code, currency, fmt, hasRole, actorId } = useCompany();
  const data = useLiveQuery(async () => ({
    customer: await db.customers.get(customerCode),
    invoices: await db.invoices.where('customerCode').equals(customerCode).sortBy('dueDate'),
    receipts: await db.receipts.where('customerCode').equals(customerCode).toArray(),
    promises: await db.promises.where('customerCode').equals(customerCode).reverse().sortBy('promisedDate'),
    letters: await db.letters.where('customerCode').equals(customerCode).reverse().sortBy('asOf'),
  }), [customerCode]);
  const [p, setP] = useState({ amount: '', date: today() });
  const [error, setError] = useState('');
  if (!data?.customer) return <Card><Empty>Customer not found on this device.</Empty></Card>;
  const { customer, invoices, receipts, promises, letters } = data;
  const open = invoices.filter((i) => i.openAmount > 0);
  const cash = receipts.reduce((a, r) => a + r.unapplied, 0);
  const check = creditCheck(customer, open, cash, 0, today());

  const toggleHold = async () => {
    const reason = prompt(customer.onHold ? 'Reason for releasing the hold' : 'Reason for the credit hold');
    if (!reason || reason.trim().length < 5) return;
    await db.customers.update(customer.code, { onHold: !customer.onHold, holdReason: reason, _pending: 1 });
    await syncManager.enqueue('customer', 'hold', { code: customer.code, onHold: !customer.onHold, reason, version: customer.version });
  };

  const promise = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    let amount: number;
    try {
      amount = toMinor(p.amount, currency);
    } catch {
      return setError('Invalid amount');
    }
    if (promises.some((x) => x.status === 'OPEN')) return setError('There is already an open promise to pay.');
    const id = crypto.randomUUID();
    const d = { id, companyCode: code, customerCode, amount, promisedDate: p.date };
    await db.transaction('rw', db.promises, db.outbox, async () => {
      await db.promises.add({ ...d, recordedOn: today(), status: 'OPEN', recordedBy: actorId, _pending: 1 });
      await syncManager.enqueue('promise', 'record', d, { table: 'promises', id });
    });
    setP({ amount: '', date: today() });
  };

  const creditNote = async (invoiceId: string) => {
    const v = prompt('Credit note amount');
    if (!v) return;
    const reason = prompt('Reason: PRICE_DISPUTE, RETURN, DAMAGED, GOODWILL or BILLING_ERROR', 'PRICE_DISPUTE')?.toUpperCase();
    if (!reason) return;
    try {
      const amount = toMinor(v, currency);
      await syncManager.enqueue('creditNote', 'issue', { id: crypto.randomUUID(), invoiceId, amount, reason });
    } catch {
      alert('Invalid amount');
    }
  };

  return (
    <>
      <Card title={customer.code} actions={hasRole('CREDIT_MANAGER') && <button className={customer.onHold ? '' : 'danger'} onClick={() => void toggleHold()}>{customer.onHold ? 'Release hold' : 'Put on hold'}</button>}>
        <div className="grid">
          <Stat label="Credit limit" value={fmt(customer.creditLimit)} />
          <Stat label="Exposure" value={fmt(check.exposure)} tone={check.exposure > customer.creditLimit ? 'danger' : undefined} />
          <Stat label="Available" value={fmt(customer.creditLimit - check.exposure)} tone={customer.creditLimit - check.exposure > 0 ? 'ok' : 'danger'} />
          <Stat label="Status" value={check.ok ? 'OK to sell' : check.reasons.join(', ')} tone={check.ok ? 'ok' : 'danger'} />
        </div>
        {customer.holdReason && <p className="muted">Hold note: {customer.holdReason}</p>}
      </Card>
      <Card title="Open invoices">
        {open.length === 0 && <Empty>Nothing open.</Empty>}
        <table>
          <thead><tr><th>Invoice</th><th>Due</th><th className="num">Days late</th><th className="num">Amount</th><th className="num">Open</th><th /></tr></thead>
          <tbody>
            {open.map((i) => {
              const dpd = daysPastDue(i.dueDate, today());
              return (
                <tr key={i.id}>
                  <td>{i.invoiceNo} <PendingTag pending={i._pending} /></td>
                  <td>{i.dueDate}</td>
                  <td className="num">{dpd > 0 ? <span className={dpd > 60 ? 'error' : ''}>{dpd}</span> : '-'}</td>
                  <td className="num">{fmt(i.amount)}</td>
                  <td className="num">{fmt(i.openAmount)}</td>
                  <td><button onClick={() => void creditNote(i.id)}>Credit note</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <Card title="Promise to pay">
        <form className="form" onSubmit={promise}>
          <div className="grid">
            <Field label={`Amount (${currency})`}><input inputMode="decimal" value={p.amount} onChange={(e) => setP({ ...p, amount: e.target.value })} required /></Field>
            <Field label="Promised date"><input type="date" min={today()} value={p.date} onChange={(e) => setP({ ...p, date: e.target.value })} required /></Field>
          </div>
          <button type="submit">Record promise</button>
          {error && <p className="error">{error}</p>}
        </form>
        <ul className="list">
          {promises.map((x) => (
            <li key={x.id}><span>{x.promisedDate} · {fmt(x.amount)}</span><span className={`tag ${x.status === 'KEPT' ? 'tag-ok' : x.status === 'BROKEN' ? 'tag-danger' : 'tag-warn'}`}>{x.status}</span></li>
          ))}
        </ul>
      </Card>
      <Card title="Dunning history">
        {letters.length === 0 && <Empty>No letters sent.</Empty>}
        <ul className="list">
          {letters.map((l) => <li key={l.id}><span>#{l.letterNo} · level {l.level} · {l.asOf}</span><span>{fmt(l.overdue)} overdue · {l.maxDpd} d</span></li>)}
        </ul>
      </Card>
    </>
  );
}
