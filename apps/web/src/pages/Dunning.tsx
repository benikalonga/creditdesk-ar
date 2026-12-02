import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { dunningDecision } from '@creditdesk/shared';
import { Card, Empty, Field } from '../components/ui';
import { db } from '../db/local';
import { today, useCompany } from '../hooks/useCompany';
import { syncManager } from '../sync/manager';

const TEMPLATE: Record<number, string> = {
  1: 'Friendly reminder',
  2: 'Second notice',
  3: 'Final notice - account on hold',
  4: 'Pre-legal notice - referral to COLLECTIONS_AGENCY',
};

export function Dunning() {
  const { code, fmt, hasRole } = useCompany();
  const [asOf, setAsOf] = useState(today());
  const preview = useLiveQuery(async () => {
    const customers = await db.customers.where('companyCode').equals(code).toArray();
    const out = [];
    for (const c of customers) {
      const items = await db.invoices.where('customerCode').equals(c.code).filter((i) => i.openAmount > 0).toArray();
      const letters = await db.letters.where('customerCode').equals(c.code).reverse().sortBy('asOf');
      const promise = await db.promises.where('customerCode').equals(c.code).filter((p) => p.status === 'OPEN').first();
      const oldest = items.filter((i) => i.dueDate < asOf).map((i) => i.dueDate).sort()[0];
      const last = letters[0] && oldest && letters[0].asOf > oldest ? { level: letters[0].level, sentOn: letters[0].asOf } : null;
      const d = dunningDecision(items, asOf, last, promise ?? null);
      if (d) out.push({ customer: c.code, onHold: c.onHold, ...d });
    }
    return out;
  }, [code, asOf], []);
  const letters = useLiveQuery(() => db.letters.where('companyCode').equals(code).reverse().sortBy('letterNo'), [code], []);

  return (
    <>
      <Card title="Dunning run preview">
        <Field label="As of"><input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></Field>
        {preview.length === 0 && <Empty>No letters due.</Empty>}
        <table>
          <thead><tr><th>Customer</th><th>Level</th><th>Letter</th><th className="num">Overdue</th><th className="num">Max days</th><th>Hold</th></tr></thead>
          <tbody>
            {preview.map((p) => (
              <tr key={p.customer}>
                <td>{p.customer}</td><td>{p.level}</td><td>{TEMPLATE[p.level]}</td><td className="num">{fmt(p.overdue)}</td><td className="num">{p.maxDpd}</td>
                <td>{p.hold && !p.onHold ? <span className="tag tag-danger">will hold</span> : p.onHold ? 'already' : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {hasRole('CREDIT_MANAGER') ? (
          <button className="primary" disabled={!preview.length} onClick={() => void syncManager.enqueue('dunning', 'run', { companyCode: code, asOf })}>Run dunning on server</button>
        ) : (
          <p className="muted">A credit manager runs dunning. Letters are generated server-side so numbering stays gap-free.</p>
        )}
      </Card>
      <Card title="Letters issued">
        {letters.length === 0 && <Empty>None yet.</Empty>}
        <table>
          <thead><tr><th>No.</th><th>Date</th><th>Customer</th><th>Level</th><th className="num">Overdue</th></tr></thead>
          <tbody>
            {letters.map((l) => <tr key={l.id}><td>{l.letterNo}</td><td>{l.asOf}</td><td>{l.customerCode}</td><td>{l.level} · {TEMPLATE[l.level]}</td><td className="num">{fmt(l.overdue)}</td></tr>)}
          </tbody>
        </table>
        <p className="muted">Letters are addressed using CUSTOMER_CONTACT placeholders resolved by your CRM/mailing system at print time.</p>
      </Card>
    </>
  );
}
