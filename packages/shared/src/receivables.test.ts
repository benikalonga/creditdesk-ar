import { describe, expect, it } from 'vitest';
import { addDays, ageing, allocateOldestFirst, creditCheck, dsoCountback, dunningDecision, type OpenItem } from './receivables';

const items: OpenItem[] = [
  { id: 'A', issueDate: '2026-01-01', dueDate: '2026-01-31', openAmount: 10_000 },
  { id: 'B', issueDate: '2026-02-01', dueDate: '2026-03-03', openAmount: 20_000 },
  { id: 'C', issueDate: '2026-03-20', dueDate: '2026-04-19', openAmount: 5_000 },
];

describe('ageing', () => {
  it('buckets by days past due as of a date', () => {
    const a = ageing(items, '2026-04-10');
    expect(a).toEqual({ CURRENT: 5_000, D1_30: 0, D31_60: 20_000, D61_90: 10_000, D90_PLUS: 0, total: 35_000 });
  });
  it('ignores invoices issued after the as-of date', () => {
    expect(ageing(items, '2026-02-15').total).toBe(30_000);
  });
});

describe('allocateOldestFirst', () => {
  it('fills oldest due first and leaves unapplied cash', () => {
    expect(allocateOldestFirst(items, 25_000)).toEqual({ allocations: [{ itemId: 'A', amount: 10_000 }, { itemId: 'B', amount: 15_000 }], unapplied: 0 });
    expect(allocateOldestFirst(items, 40_000).unapplied).toBe(5_000);
  });
});

describe('creditCheck', () => {
  it('flags hold, limit and severe arrears', () => {
    const c = creditCheck({ creditLimit: 50_000, onHold: false }, items, 0, 10_000, '2026-04-10');
    expect(c.ok).toBe(false);
    expect(c.reasons).toEqual(['SEVERELY_OVERDUE']);
    expect(c.exposure).toBe(45_000);
    expect(creditCheck({ creditLimit: 40_000, onHold: true }, items.slice(2), 1_000, 50_000, '2026-04-10').reasons).toEqual(['ON_HOLD', 'OVER_LIMIT']);
    expect(creditCheck({ creditLimit: 40_000, onHold: false }, items.slice(2), 0, 1_000, '2026-04-10').ok).toBe(true);
  });
});

describe('dunningDecision', () => {
  it('escalates to the highest level reached', () => {
    expect(dunningDecision(items, '2026-04-10', null, null)).toEqual({ level: 3, hold: true, overdue: 30_000, maxDpd: 69 });
  });
  it('does not repeat or downgrade and respects the gap', () => {
    expect(dunningDecision(items, '2026-04-10', { level: 3, sentOn: '2026-04-01' }, null)).toBeNull();
    expect(dunningDecision(items, '2026-05-01', { level: 3, sentOn: '2026-04-28' }, null)).toBeNull();
    expect(dunningDecision(items, '2026-05-01', { level: 3, sentOn: '2026-04-10' }, null)?.level).toBe(4);
  });
  it('stays quiet under a covering promise to pay', () => {
    expect(dunningDecision(items, '2026-04-10', null, { amount: 30_000, promisedDate: '2026-04-20' })).toBeNull();
    expect(dunningDecision(items, '2026-04-10', null, { amount: 30_000, promisedDate: '2026-04-05' })?.level).toBe(3);
  });
});

describe('dsoCountback', () => {
  it('counts back through monthly sales', () => {
    expect(dsoCountback(150, [{ days: 30, sales: 100 }, { days: 31, sales: 100 }])).toBe(45.5);
    expect(dsoCountback(0, [{ days: 30, sales: 100 }])).toBe(0);
  });
  it('adds days', () => expect(addDays('2026-01-31', 30)).toBe('2026-03-02'));
});
