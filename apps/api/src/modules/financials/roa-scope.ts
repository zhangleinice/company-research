import type { FinancialPeriod } from '@company-research/shared';
import { isObject } from './annual-financials';

const parent = 'us-gaap:NetIncomeLoss';
const consolidated = 'us-gaap:ProfitLoss';
export const nciIncomeTag = 'NetIncomeLossAttributableToNoncontrollingInterest';

type Period = Pick<
  FinancialPeriod,
  'periodStart' | 'periodEnd' | 'currency' | 'fiscalQuarter'
>;
type Fact = Record<string, unknown> & {
  val: number;
  filed: string;
  accn: string;
};

function entityFact(x: unknown): x is Fact {
  return (
    isObject(x) &&
    x.unit === 'USD' &&
    typeof x.val === 'number' &&
    Number.isFinite(x.val) &&
    typeof x.accn === 'string' &&
    !!x.accn &&
    typeof x.filed === 'string' &&
    Number.isFinite(Date.parse(x.filed)) &&
    (x.dimensions === undefined ||
      (isObject(x.dimensions) && !Object.keys(x.dimensions).length))
  );
}

/** Same selection for new facts and the actual inputs recorded in older caches. */
export function roaIncome(row: Period, income: unknown, candidates: unknown[]) {
  const duration =
    (Date.parse(row.periodEnd) - Date.parse(row.periodStart)) / 86400000 + 1;
  if (
    row.fiscalQuarter !== null ||
    row.currency !== 'USD' ||
    !(duration >= 330 && duration <= 400) ||
    !entityFact(income) ||
    income.start !== row.periodStart ||
    income.end !== row.periodEnd ||
    income.filed < row.periodEnd ||
    ![parent, consolidated].includes(String(income.concept)) ||
    !/^(10-K|20-F|40-F)(\/A)?$/.test(String(income.form)) ||
    (income.fp && income.fp !== 'FY')
  )
    return null;

  const sameFiling = candidates.filter(
    (x): x is Fact =>
      entityFact(x) &&
      x.start === income.start &&
      x.end === income.end &&
      x.accn === income.accn &&
      x.filed === income.filed &&
      x.form === income.form &&
      (!x.fp || x.fp === 'FY'),
  );
  const reports = sameFiling.filter((x) => x.concept === consolidated);
  if (reports.length) {
    if (reports.some((x) => x.val !== reports[0].val)) return null;
    return { priority: 'P1', value: reports[0].val, inputs: [reports[0]] };
  }
  const parents = sameFiling.filter((x) => x.concept === parent);
  if (
    income.concept !== parent ||
    !parents.length ||
    parents.some((x) => x.val !== income.val)
  )
    return null;
  const shares = sameFiling.filter(
    (x) => x.concept === 'us-gaap:' + nciIncomeTag,
  );
  if (shares.length) {
    const value = income.val + shares[0].val;
    if (!Number.isFinite(value) || shares.some((x) => x.val !== shares[0].val))
      return null;
    return { priority: 'P2', value, inputs: [parents[0], shares[0]] };
  }
  return { priority: 'P3', value: income.val, inputs: [parents[0]] };
}

/** Read-only classification. Never relabel an invalid saved input as a fallback. */
export function annualRoaScope(
  row: Period & Pick<FinancialPeriod, 'roa'>,
  sources: unknown,
): NonNullable<FinancialPeriod['roaScope']> {
  if (
    !Number.isFinite(row.roa) ||
    !isObject(sources) ||
    !isObject(sources.roa) ||
    sources.roa.method !== 'calculated' ||
    !Array.isArray(sources.roa.inputs) ||
    !isObject(sources.netIncome) ||
    sources.netIncome.method !== 'reported' ||
    !Array.isArray(sources.netIncome.items) ||
    sources.netIncome.items.length !== 1
  )
    return 'unconfirmed';
  const inputs = sources.roa.inputs;
  const profits = inputs.slice(0, -2);
  const selected = roaIncome(row, sources.netIncome.items[0], profits);
  if (
    !selected ||
    selected.inputs.length !== profits.length ||
    (sources.roa.priority !== undefined &&
      sources.roa.priority !== selected.priority) ||
    !selected.inputs.every((x, i) => x === profits[i])
  )
    return 'unconfirmed';
  const previous = new Date(Date.parse(row.periodStart) - 86400000)
    .toISOString()
    .slice(0, 10);
  const balance = (x: unknown, date: string) =>
    entityFact(x) &&
    x.concept === 'us-gaap:Assets' &&
    !x.start &&
    x.end === date &&
    x.val > 0 &&
    x.filed >= date &&
    x.filed <= selected.inputs[0].filed;
  if (
    !balance(inputs.at(-2), previous) ||
    !balance(inputs.at(-1), row.periodEnd)
  )
    return 'unconfirmed';
  return selected.priority === 'P3' ? 'parent_reference' : 'matched';
}
