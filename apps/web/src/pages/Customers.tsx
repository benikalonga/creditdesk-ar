import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { toMinor } from '@creditdesk/shared';
import { Card, Empty, Field, PendingTag } from '../components/ui';
import { db } from '../db/local';
import { useCompany } from '../hooks/useCompany';
import { syncManager } from '../sync/manager';

export function Customers() {
  const { code, currency, fmt, hasRole } = useCompany();
  const customers = useLiveQuery(() => db.customers.where('companyCode').equals(code).sortBy('code'), [code], []);
  const [f, setF] = useState({ code: 'CUST_', limit: '', terms: '30', risk: 'B' as 'A' | 'B' | 'C' | 'D' });
  const [error, setError] = useState('');

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    let creditLimit: number;
    try {
      creditLimit = toMinor(f.limit, currency);
    } catch {
      return setError('Invalid credit limit');
    }
    const existing = customers.find((c) => c.code === f.code);
    const data = { code: f.code, companyCode: code, creditLimit, termsDays: Number(f.terms), riskClass: f.risk, version: existing?.version ?? 0 };
    await db.customers.put({ id: f.code, ...data, onHold: existing?.onHold ?? false, holdReason: existing?.holdReason ?? null, version: existing?.version ?? 0, _pending: 1 });
    await syncManager.enqueue('customer', 'upsert', data, existing ? undefined : { table: 'customers', id: f.code });
    setF({ code: 'CUST_', limit: '', terms: '30', risk: 'B' });
  };

  return (
    <>
      {hasRole('CREDIT_MANAGER') && (
        <Card title="Create / update customer credit terms">
          <form className="form" onSubmit={save}>
            <div className="grid">
              <Field label="Customer code" hint="Opaque code (CUST_XXX). Names and contacts stay in your CRM.">
                <input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} pattern="CUST_[A-Z0-9_]{2,28}" required />
              </Field>
              <Field label={`Credit limit (${currency})`}><input inputMode="decimal" value={f.limit} onChange={(e) => setF({ ...f, limit: e.target.value })} required /></Field>
              <Field label="Payment terms (days)"><input type="number" min={0} max={180} value={f.terms} onChange={(e) => setF({ ...f, terms: e.target.value })} /></Field>
              <Field label="Risk class">
                <select value={f.risk} onChange={(e) => setF({ ...f, risk: e.target.value as typeof f.risk })}>
                  {['A', 'B', 'C', 'D'].map((r) => <option key={r}>{r}</option>)}
                </select>
              </Field>
            </div>
            <button className="primary" type="submit">Save</button>
            {error && <p className="error">{error}</p>}
          </form>
        </Card>
      )}
      <Card title={`Customers (${customers.length})`}>
        {customers.length === 0 && <Empty>No customers synced.</Empty>}
        <table>
          <thead><tr><th>Code</th><th>Risk</th><th className="num">Limit</th><th>Terms</th><th>Status</th></tr></thead>
          <tbody>
            {customers.map((c) => (
              <tr key={c.code}>
                <td><Link to={`/customers/${c.code}`}>{c.code}</Link> <PendingTag pending={c._pending} /></td>
                <td>{c.riskClass}</td>
                <td className="num">{fmt(c.creditLimit)}</td>
                <td>{c.termsDays} d</td>
                <td>{c.onHold ? <span className="tag tag-danger">on hold</span> : <span className="tag tag-ok">active</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
