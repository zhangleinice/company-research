import { normalizeCompanyFacts } from '../src/modules/financials/normalize-company-facts';
import { annualAnalysis } from '../src/modules/financials/annual-analysis';

function fixture() {
  const values: Record<string, number> = {
    Revenues: 100,
    GrossProfit: 60,
    CostOfRevenue: 40,
    OperatingIncomeLoss: 30,
    NetIncomeLoss: 12,
    SellingGeneralAndAdministrativeExpense: 15,
    SellingAndMarketingExpense: 10,
    GeneralAndAdministrativeExpense: 5,
    ResearchAndDevelopmentExpense: 11,
    OtherCostAndExpenseOperating: 4,
  };
  const data = Object.fromEntries(
    Object.entries(values).map(([key, val]) => [
      key,
      {
        units: {
          USD: Array.from({ length: 11 }, (_, i) => {
            const y = 2015 + i;
            return {
              start: y + '-01-01',
              end: y + '-12-31',
              fy: y,
              fp: 'FY',
              filed: y + 1 + '-02-10',
              form: '10-K',
              accn: 'annual' + y,
              val: key === 'NetIncomeLoss' ? val * 2 ** i : val,
            };
          }),
        },
      },
    ]),
  );
  const read = () => {
    const { annual } = normalizeCompanyFacts({ facts: { 'us-gaap': data } });
    const latest = annual[0];
    return { annual, latest, ...annualAnalysis(latest, [...annual].reverse()) };
  };
  return { data, read };
}
it('computes all six rates before trimming, keeps legacy amounts without inventing the 11th year', () => {
  const { annual, latest, growth, incomeStatement: s } = fixture().read();
  expect(annual).toHaveLength(10);
  for (const n of [3, 5, 10] as const) {
    expect(growth.netIncome[n].value).toBeCloseTo(100);
    expect(growth.revenue[n].value).toBe(0);
  }
  expect(s.costOfRevenue.percent).toBe(40);
  expect(s.sga.amount).toBe(15);
  expect(s.otherOperatingExpenses.amount).toBe(4);
  delete latest.sources.annualAnalysis;
  const old = annualAnalysis(latest, [...annual].reverse());
  expect(old.growth.netIncome[10].value).toBeNull();
  expect(old.growth.netIncome[5].value).toBeCloseTo(100);
  expect(old.incomeStatement.sga.amount).toBeNull();
  expect(old.incomeStatement.revenue.percent).toBe(100);
});
it('blocks skipped years, zero bases and intermediate losses without suppressing real negative YoY', () => {
  const { data, read } = fixture();
  data.NetIncomeLoss.units.USD[9].val = 0;
  expect(read().latest.netIncomeGrowth).toBeNull();
  expect(read().growth.netIncome[3].value).toBeNull();
  data.NetIncomeLoss.units.USD[9].val = -1;
  expect(read().latest.netIncomeGrowth).toBeNull();
  data.NetIncomeLoss.units.USD[9].val = 2;
  data.NetIncomeLoss.units.USD[10].val = -1;
  expect(read().latest.netIncomeGrowth).toBe(-150);
  for (const v of Object.values(data)) v.units.USD.splice(6, 1);
  expect(read().growth.revenue[5].value).toBeNull();
  expect(read().growth.revenue[3].value).toBe(0);
});
it('requires disjoint same-filing costs, rejects unknown residuals and nonpositive revenue', () => {
  const { data, read } = fixture();
  delete data.SellingGeneralAndAdministrativeExpense;
  expect(read().incomeStatement.sga.amount).toBe(15);
  data.GeneralAndAdministrativeExpense.units.USD[10].accn = 'other';
  expect(read().incomeStatement.sga.amount).toBeNull();
  delete data.ResearchAndDevelopmentExpense;
  delete data.OtherCostAndExpenseOperating;
  data.Revenues.units.USD[10].val = 0;
  const s = read().incomeStatement;
  expect(s.revenue.amount).toBe(0);
  expect(s.grossProfit.percent).toBeNull();
  expect(s.researchAndDevelopment.amount).toBeNull();
  expect(s.otherOperatingExpenses.amount).toBeNull();
});
it('requires a disclosed matching line and a reconciled total to explain a residual', () => {
  const { data, read } = fixture();
  data.OtherGeneralExpense = data.OtherCostAndExpenseOperating;
  delete data.OtherCostAndExpenseOperating;
  expect(read().incomeStatement.otherOperatingExpenses.amount).toBeNull();
  data.OperatingExpenses = {
    units: {
      USD: data.OtherGeneralExpense.units.USD.map((x) => ({ ...x, val: 30 })),
    },
  };
  expect(read().incomeStatement.otherOperatingExpenses.amount).toBe(4);
  data.OperatingExpenses.units.USD[10].val = 25;
  expect(read().incomeStatement.otherOperatingExpenses.amount).toBeNull();
});
