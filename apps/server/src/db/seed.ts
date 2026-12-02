import { emit } from '../sync/engine';
import { pool, withTx } from './pool';

/** Placeholder company and customer codes only - no names, addresses or contact details. */
const COMPANY = { code: 'CO_001', name: 'ORG_NAME', currency: 'USD' };
const CUSTOMERS = [
  ['CUST_RETAIL_001', 500_000, 30, 'A'],
  ['CUST_RETAIL_002', 250_000, 30, 'B'],
  ['CUST_WHOLESALE_001', 2_000_000, 45, 'B'],
  ['CUST_PUBLIC_001', 1_000_000, 60, 'C'],
] as const;

async function main(): Promise<void> {
  await withTx(async (conn) => {
    await conn.query('INSERT IGNORE INTO companies (code, name, currency) VALUES (?, ?, ?)', [COMPANY.code, COMPANY.name, COMPANY.currency]);
    await emit(conn, [{ entity: 'company', id: COMPANY.code, scope: COMPANY.code, data: { id: COMPANY.code, ...COMPANY } }]);
    for (const [code, creditLimit, termsDays, riskClass] of CUSTOMERS) {
      await conn.query('INSERT IGNORE INTO customers (code, company_code, credit_limit, terms_days, risk_class) VALUES (?, ?, ?, ?, ?)', [code, COMPANY.code, creditLimit, termsDays, riskClass]);
      await emit(conn, [{ entity: 'customer', id: code, scope: COMPANY.code, data: { id: code, code, companyCode: COMPANY.code, creditLimit, termsDays, riskClass, onHold: false, holdReason: null, version: 1 } }]);
    }
  });
  console.log('Seed complete.');
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
