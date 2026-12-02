import { Router } from 'express';
import { z } from 'zod';
import { ageing, dsoCountback } from '@creditdesk/shared';
import { pool } from '../db/pool';
import { ah } from '../http/context';

export const domainRouter = Router();
const q = z.object({ company: z.string().min(1), asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

/** Aged trial balance per customer as of a date (rebuilt from allocations, so it is historically correct). */
domainRouter.get(
  '/reports/aged-trial-balance',
  ah(async (req, res) => {
    const { company, asOf } = q.parse(req.query);
    const rows: Array<{ id: string; customer_code: string; issue_date: string; due_date: string; open_at: number }> = await pool.query(
      `SELECT i.id, i.customer_code, i.issue_date, i.due_date,
              CAST(i.amount - COALESCE((SELECT SUM(a.amount) FROM allocations a WHERE a.invoice_id = i.id AND a.allocated_on <= ?), 0) AS SIGNED) AS open_at
       FROM invoices i WHERE i.company_code = ? AND i.issue_date <= ?`,
      [asOf, company, asOf],
    );
    const by = new Map<string, typeof rows>();
    for (const r of rows) by.set(r.customer_code, [...(by.get(r.customer_code) ?? []), r]);
    const customers = [...by.entries()].map(([customer, items]) => ({
      customer,
      ...ageing(items.map((i) => ({ id: i.id, issueDate: i.issue_date, dueDate: i.due_date, openAmount: Number(i.open_at) })), asOf),
    }));
    res.json({ company, asOf, customers });
  }),
);

/** Countback DSO using the last 12 months of invoiced sales. */
domainRouter.get(
  '/reports/dso',
  ah(async (req, res) => {
    const { company, asOf } = q.parse(req.query);
    const [bal] = await pool.query('SELECT CAST(COALESCE(SUM(open_amount), 0) AS SIGNED) AS r FROM invoices WHERE company_code = ?', [company]);
    const months = await pool.query(
      `SELECT DATE_FORMAT(issue_date, '%Y-%m') AS m, CAST(SUM(amount) AS SIGNED) AS sales, DAY(LAST_DAY(issue_date)) AS days
       FROM invoices WHERE company_code = ? AND issue_date <= ? AND issue_date > DATE_SUB(?, INTERVAL 12 MONTH)
       GROUP BY m, days ORDER BY m DESC`,
      [company, asOf, asOf],
    );
    const dso = dsoCountback(Number(bal.r), months.map((m: { sales: number; days: number }) => ({ sales: Number(m.sales), days: Number(m.days) })));
    res.json({ company, asOf, receivable: Number(bal.r), dso, months });
  }),
);
