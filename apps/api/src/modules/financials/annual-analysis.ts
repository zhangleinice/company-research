import type {
  AnnualAnalysis,
  GrowthMetric,
  StatementMetric,
} from '@company-research/shared';
import { isObject } from './annual-financials';
import type {
  companyFactReader,
  NormalizedPeriod,
} from './normalize-company-facts';

type Row = NormalizedPeriod;
type Read = ReturnType<typeof companyFactReader>;
type Comparable = (a: Row, b: Row, key: GrowthMetric) => boolean;
const version = 'annual-analysis-v1';
const day = 86400000;
const core = [
  'revenue',
  'grossProfit',
  'operatingIncome',
  'netIncome',
] as const;
const expenses = [
  'costOfRevenue',
  'sga',
  'researchAndDevelopment',
  'otherOperatingExpenses',
] as const;
const finite = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n);

function direct(row: Row, key: (typeof core)[number]) {
  const s = row.sources[key];
  if (
    !isObject(s) ||
    s.method !== 'reported' ||
    !Array.isArray(s.items) ||
    s.items.length !== 1
  )
    return;
  const f: unknown = s.items[0];
  if (
    isObject(f) &&
    f.unit === 'USD' &&
    f.start === row.periodStart &&
    f.end === row.periodEnd &&
    f.val === row[key] &&
    typeof f.concept === 'string' &&
    typeof f.accn === 'string' &&
    typeof f.filed === 'string'
  )
    return f;
}

export const annualCagrPercent = (end: number, base: number, n: number) =>
  (Math.pow(end / base, 1 / n) - 1) * 100;

function growth(
  rows: Row[],
  compare: Comparable,
  legacy = false,
): AnnualAnalysis['growth'] {
  const series = (key: GrowthMetric) => {
    function rate(n: number) {
      const window = rows.slice(-n - 1);
      const baseEnd = window.length === n + 1 ? window[0].periodEnd : null;
      const missing = (reason: string) => ({ value: null, baseEnd, reason });
      if (!baseEnd)
        return missing(legacy ? '旧缓存缺少完整计算窗口' : '历史期间不足');
      for (const [i, r] of window.entries()) {
        const prev = window[i - 1];
        const length =
          (Date.parse(r.periodEnd) - Date.parse(r.periodStart)) / day + 1;
        if (
          r.fiscalQuarter !== null ||
          r.currency !== 'USD' ||
          !(length >= 330 && length <= 400) ||
          (prev &&
            (Date.parse(r.periodStart) - Date.parse(prev.periodEnd) !== day ||
              prev.fiscalYear === null ||
              prev.fiscalYear + 1 !== r.fiscalYear))
        )
          return missing('财年不连续或口径不一致');
        const amount = r[key];
        if (!finite(amount)) return missing('年度数据缺失');
        if (amount <= 0) return missing('不适用，期间内存在零值或负值');
        if (prev && !compare(r, prev, key)) return missing('历史口径不可比');
      }
      const value = annualCagrPercent(window[n][key]!, window[0][key]!, n);
      return finite(value)
        ? { value, baseEnd, reason: '' }
        : missing('计算结果无效');
    }
    return { 3: rate(3), 5: rate(5), 10: rate(10) };
  };
  return { revenue: series('revenue'), netIncome: series('netIncome') };
}

function expenseFacts(row: Row, read: Read) {
  const anchor = direct(row, 'revenue');
  type Fact = ReturnType<Read>[number];
  function lookup(...tags: string[]) {
    const hits = anchor
      ? tags.flatMap((tag) =>
          read(tag).filter(
            ({ fact: f }) =>
              f.start === row.periodStart &&
              f.end === row.periodEnd &&
              f.accn === anchor.accn &&
              f.form === anchor.form &&
              f.filed === anchor.filed,
          ),
        )
      : [];
    const conflict = new Set(hits.map((x) => x.fact.val)).size > 1;
    return { fact: conflict ? undefined : hits[0], conflict };
  }
  const absent = (reason = '该申报未单列可用标准事实') => ({
    amount: null,
    items: [],
    source: anchor ? reason : '营收申报范围未确认',
  });
  const from = (...items: Fact[]) => ({
    amount: items.reduce((s, x) => s + x.fact.val, 0),
    items: items.map((x) => ({ ...x.fact, unit: x.unit, concept: x.concept })),
    source:
      items.map((x) => x.concept).join(' + ') + ' · ' + items[0].fact.accn,
  });
  const one = ({ fact, conflict }: ReturnType<typeof lookup>) =>
    fact ? from(fact) : absent(conflict ? '同申报金额冲突' : undefined);
  const cost = one(lookup('CostOfRevenue', 'CostOfGoodsAndServicesSold'));
  const combined = lookup('SellingGeneralAndAdministrativeExpense');
  const selling = lookup('SellingAndMarketingExpense').fact;
  const admin = lookup('GeneralAndAdministrativeExpense').fact;
  const sga =
    !combined.fact && !combined.conflict && selling && admin
      ? from(selling, admin)
      : one(combined);
  const rd = one(lookup('ResearchAndDevelopmentExpense'));
  const disclosedOther = lookup('OtherCostAndExpenseOperating');
  let other = one(disclosedOther);
  const gross = row.grossProfit,
    op = row.operatingIncome;
  const costConflict =
    cost.amount !== null &&
    gross !== null &&
    row.revenue !== null &&
    row.revenue - cost.amount !== gross;
  // Standalone R&D may also be disclosed inside another expense. Require a
  // same-filing operating bridge before treating it as an additive line.
  const matchesOperating = lookup('OperatingIncomeLoss').fact?.fact.val === op;
  const matchesGross =
    lookup('GrossProfit').fact?.fact.val === gross ||
    (cost.amount !== null &&
      row.revenue !== null &&
      row.revenue - cost.amount === gross);
  const bridge =
    matchesGross &&
    matchesOperating &&
    !costConflict &&
    gross !== null &&
    op !== null &&
    sga.amount !== null
      ? gross - op - sga.amount
      : null;
  // A residual alone is never evidence. Only recognise an identifiable,
  // separately reported operating charge with both subtotals reconciled.
  if (
    !disclosedOther.fact &&
    !disclosedOther.conflict &&
    bridge !== null &&
    rd.amount !== null
  ) {
    const total = lookup('OperatingExpenses').fact;
    const charge = lookup('OtherGeneralExpense').fact;
    const residual = bridge - rd.amount;
    if (
      total &&
      charge &&
      residual !== 0 &&
      total.fact.val === gross! - op! &&
      charge.fact.val === residual
    ) {
      other = {
        ...from(charge),
        source:
          '营业费用 − SG&A − R&D，与单列其他费用勾稽 · ' + charge.fact.accn,
      };
    }
  }
  const separate =
    bridge !== null &&
    rd.amount !== null &&
    (other.amount === null
      ? bridge === rd.amount
      : bridge === rd.amount + other.amount);
  return {
    costOfRevenue: costConflict ? absent('与毛利润不符') : cost,
    sga,
    researchAndDevelopment:
      rd.amount !== null && !separate ? absent('研发费用独立范围未核准') : rd,
    otherOperatingExpenses:
      other.amount !== null && !(separate || bridge === other.amount)
        ? absent('其他营业费用范围未核准')
        : other,
  };
}

export function attachAnnualAnalysis(
  annual: Row[],
  read: Read,
  compare: Comparable,
) {
  for (const [i, row] of annual.entries()) {
    row.sources.annualAnalysis = {
      version,
      periodEnd: row.periodEnd,
      periodStart: row.periodStart,
      inputs: core.map((k) => row[k]),
      expenses: expenseFacts(row, read),
      growth: growth(annual.slice(Math.max(0, i - 10), i + 1), compare),
    };
  }
}

// Detail-only adapter. No raw-file reads or writes on a cache hit.
export function annualAnalysis(row: Row, history: Row[]): AnnualAnalysis {
  const stored = row.sources.annualAnalysis;
  const cache =
    isObject(stored) &&
    stored.version === version &&
    stored.periodEnd === row.periodEnd &&
    stored.periodStart === row.periodStart &&
    Array.isArray(stored.inputs) &&
    core.every(
      (k, i) => Array.isArray(stored.inputs) && stored.inputs[i] === row[k],
    )
      ? stored
      : null;
  const incomeStatement = {} as AnnualAnalysis['incomeStatement'];
  function add(key: StatementMetric, amount: number | null, source: string) {
    const pct =
      amount !== null && row.revenue !== null && row.revenue > 0
        ? (amount / row.revenue) * 100
        : null;
    incomeStatement[key] = {
      amount,
      percent: finite(pct) ? pct : null,
      source,
    };
  }
  for (const key of core) {
    const f = direct(row, key);
    add(
      key,
      row[key],
      f
        ? f.concept + ' · ' + f.accn
        : row[key] === null
          ? '年度数据缺失'
          : '年度归一化数据',
    );
  }
  for (const key of expenses) {
    const field = isObject(cache?.expenses) ? cache.expenses[key] : null;
    if (isObject(field) && typeof field.source === 'string')
      add(key, finite(field.amount) ? field.amount : null, field.source);
    else add(key, null, '旧缓存尚未补充费用明细');
  }
  const rates = cache?.growth;
  return {
    incomeStatement,
    growth:
      isObject(rates) && isObject(rates.revenue) && isObject(rates.netIncome)
        ? (rates as AnnualAnalysis['growth'])
        : growth(
            history,
            (a, b, k) => {
              const left = direct(a, k),
                right = direct(b, k);
              return !!left && !!right && left.concept === right.concept;
            },
            true,
          ),
  };
}
