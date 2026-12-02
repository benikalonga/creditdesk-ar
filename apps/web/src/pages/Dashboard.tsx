import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { AGEING_BUCKETS, ageing } from '@creditdesk/shared';
import { Card, Empty, Stat } from '../components/ui';
import { db } from '../db/local';
import { today, useCompany } from '../hooks/useCompany';

const LABEL = { CURRENT: 'Current', D1_30: '1-30', D31_60: '31-60', D61_90: '61-90', D90_PLUS: '90+' } as const;

export function Dashboard() {
  const { code, fmt, company } = useCompany();
  const data = useLiveQuery(async () => {
    const invoices = await db.invoices.where('companyCode').equals(code).toArray();
    const customers = await db.customers.where('companyCode').equals(code).toArray();
    const receipts = await db.receipts.where('companyCode').equals(code).toArray();
    const asOf = today();
    const total = ageing(invoices, asOf);
    const rows = customers
      .map((c) => ({ c, a: ageing(invoices.filter((i) => i.customerCode === c.code), asOf), cash: receipts.filter((r) => r.customerCode === c.code).reduce((s, r) => s + r.unapplied, 0) }))
      .filter((r) => r.a.total > 0 || r.cash > 0)
      .sort((x, y) => y.a.total - x.a.total);
    return { total, rows, holds: customers.filter((c) => c.onHold).length, unapplied: receipts.reduce((s, r) => s + r.unapplied, 0) };
  }, [code]);

  const t = data?.total;
  const overdue = t ? t.total - t.CURRENT : 0;
  return (
    <>
      <Card title={`${company?.name ?? code} · receivables`}>
        <div className="grid">
          <Stat label="Total open" value={fmt(t?.total ?? 0)} />
          <Stat label="Overdue" value={fmt(overdue)} tone={overdue ? 'warn' : 'ok'} />
          <Stat label="90+ days" value={fmt(t?.D90_PLUS ?? 0)} tone={t?.D90_PLUS ? 'danger' : undefined} />
          <Stat label="Unapplied cash" value={fmt(data?.unapplied ?? 0)} />
          <Stat label="Accounts on hold" value={data?.holds ?? 0} tone={data?.holds ? 'danger' : undefined} />
        </div>
      </Card>
      <Card title="Aged trial balance (offline)">
        {!data?.rows.length && <Empty>No open items.</Empty>}
        <table>
          <thead>
            <tr><th>Customer</th>{AGEING_BUCKETS.map((b) => <th key={b} className="num">{LABEL[b]}</th>)}<th className="num">Total</th><th className="num">On account</th></tr>
          </thead>
          <tbody>
            {data?.rows.map(({ c, a, cash }) => (
              <tr key={c.code}>
                <td><Link to={`/customers/${c.code}`}>{c.code}</Link> {c.onHold && <span className="tag tag-danger">hold</span>}</td>
                {AGEING_BUCKETS.map((b) => <td key={b} className="num">{a[b] ? fmt(a[b]) : '-'}</td>)}
                <td className="num">{fmt(a.total)}</td>
                <td className="num">{cash ? fmt(-cash) : '-'}</td>
              </tr>
            ))}
          </tbody>
          {t && (
            <tfoot><tr><td>Total</td>{AGEING_BUCKETS.map((b) => <td key={b} className="num">{fmt(t[b])}</td>)}<td className="num">{fmt(t.total)}</td><td /></tr></tfoot>
          )}
        </table>
      </Card>
    </>
  );
}
