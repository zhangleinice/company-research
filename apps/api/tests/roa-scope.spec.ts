import { annualRoaScope } from '../src/modules/financials/roa-scope';

const row = {
  roa: 12,
  currency: 'USD',
  fiscalQuarter: null,
  periodStart: '2024-10-01',
  periodEnd: '2025-09-30',
};
const filing = {
  form: '10-K',
  accn: '0000000001-25-000001',
  filed: '2025-11-01',
  unit: 'USD',
};
const profit = {
  ...filing,
  concept: 'us-gaap:ProfitLoss',
  start: row.periodStart,
  end: row.periodEnd,
  val: 12,
};
const assets = { ...filing, concept: 'us-gaap:Assets', val: 100 };
const opening = { ...assets, end: '2024-09-30' };
const closing = { ...assets, end: row.periodEnd };
const sources = (inputs: unknown[]) => ({
  roa: { method: 'calculated', inputs },
  netIncome: {
    method: 'reported',
    items: [{ ...profit, concept: 'us-gaap:NetIncomeLoss', val: 11 }],
  },
});

it('matches consolidated profit and both instant balances without replacing the stored return', () => {
  expect(annualRoaScope(row, sources([profit, opening, closing]))).toBe(
    'matched',
  );
  expect(
    annualRoaScope(
      { ...row, roa: 0 },
      sources([{ ...profit, val: 0 }, opening, closing]),
    ),
  ).toBe('matched');
  expect(row.roa).toBe(12);
});
it('rejects conflicting earnings, stale or incomplete sources, or mismatched periods', () => {
  for (const input of [
    [{ ...profit, concept: 'us-gaap:NetIncomeLoss' }, opening, closing],
    [{ ...profit, accn: 'other' }, opening, closing],
    [{ ...profit, start: '2025-07-01' }, opening, closing],
    [profit, { ...opening, end: row.periodStart }, closing],
    [profit, opening, { ...closing, unit: 'EUR' }],
    [profit, opening, { ...closing, val: 0 }],
    [profit, closing],
  ])
    expect(annualRoaScope(row, sources(input))).toBe('unconfirmed');
  expect(annualRoaScope(row, {})).toBe('unconfirmed');
  expect(
    annualRoaScope(
      { ...row, fiscalQuarter: 4 },
      sources([profit, opening, closing]),
    ),
  ).toBe('unconfirmed');
});

it('recognizes old parent-only caches as references and rejects mismatched saved P2 inputs', () => {
  const parent = { ...profit, concept: 'us-gaap:NetIncomeLoss', val: 11 };
  const nci = {
    ...profit,
    concept: 'us-gaap:NetIncomeLossAttributableToNoncontrollingInterest',
    val: 1,
  };
  expect(
    annualRoaScope({ ...row, roa: 11 }, sources([parent, opening, closing])),
  ).toBe('parent_reference');
  expect(annualRoaScope(row, sources([parent, nci, opening, closing]))).toBe(
    'matched',
  );
  expect(
    annualRoaScope(
      row,
      sources([parent, { ...nci, accn: 'other' }, opening, closing]),
    ),
  ).toBe('unconfirmed');
  expect(
    annualRoaScope(
      row,
      sources([
        parent,
        { ...nci, dimensions: { Segment: 'A' } },
        opening,
        closing,
      ]),
    ),
  ).toBe('unconfirmed');
  expect(
    annualRoaScope(row, {
      ...sources([parent, opening, closing]),
      roa: { ...sources([parent, opening, closing]).roa, priority: 'P2' },
    }),
  ).toBe('unconfirmed');
});
