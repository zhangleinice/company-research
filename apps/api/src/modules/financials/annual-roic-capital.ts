import type { BalanceSheetInputs } from '@company-research/shared';
import {
  BALANCE_TAGS,
  balanceReader,
  snapshotPick,
  type BalanceReader,
} from './balance-sheet-inputs';
import { isObject } from './annual-financials';
import type { DebtDisclosure } from './debt-disclosure';
import { normalizeFinancialHealth } from './financial-health';
import {
  companyFactReader,
  type NormalizedPeriod,
} from './normalize-company-facts';

// A comparative column may omit a previously reported borrowing total.
// Accept an entire original snapshot only when the overlapping facts agree.
function originalCapital(read: BalanceReader, old: BalanceSheetInputs) {
  const end = old.periodEnd;
  const at = balanceReader(read, end);
  const latest = snapshotPick(
    at,
    old.accessionNumber ?? undefined,
    old.filed ?? undefined,
  );
  const candidates = at('Assets').filter(
    (x) => x.fact.form === '10-K' && old.filed && x.fact.filed < old.filed,
  );
  const valid: BalanceSheetInputs[] = [];
  for (const { fact } of candidates) {
    const pick = snapshotPick(at, fact.accn, fact.filed);
    if (
      ![
        'Assets',
        'AssetsCurrent',
        'LiabilitiesCurrent',
        'CashAndCashEquivalentsAtCarryingValue',
      ].every(
        (tag) => latest(tag) && latest(tag)?.fact.val === pick(tag)?.fact.val,
      )
    )
      continue;
    if (
      [
        'Liabilities',
        'StockholdersEquity',
        'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest',
        ...Object.keys(old.debtComponents),
        'FinanceLeaseLiability',
        'FinanceLeaseLiabilityCurrent',
        'FinanceLeaseLiabilityNoncurrent',
      ].some(
        (tag) => latest(tag) && latest(tag)?.fact.val !== pick(tag)?.fact.val,
      )
    )
      continue;
    const c = normalizeFinancialHealth(read, end, fact.accn).sources
      .balanceSheetInputs as BalanceSheetInputs;
    if (
      c.financingDebt.value !== null &&
      c.cash.value === old.cash.value &&
      c.consolidatedEquity.value === old.consolidatedEquity.value &&
      c.currentFinancialInvestments.value ===
        old.currentFinancialInvestments.value
    )
      valid.push(c);
  }
  return new Set(valid.map((x) => x.financingDebt.value)).size === 1
    ? valid.sort((a, b) => b.filed!.localeCompare(a.filed!))[0]
    : undefined;
}

// Scope supplemental filings to annual ROIC. The original financial-health
// snapshot remains available to the DCF bridge and quarterly calculations.
export async function supplementAnnualCapital(
  raw: unknown,
  annual: NormalizedPeriod[],
  existing: readonly DebtDisclosure[],
  load: (ends: Set<string>) => Promise<DebtDisclosure[]>,
) {
  if (!isObject(raw) || !isObject(raw.facts) || !isObject(raw.facts['us-gaap']))
    return;
  const cik = String(raw.cik).padStart(10, '0');
  const read = companyFactReader(raw.facts['us-gaap']);
  const conflict = (c: BalanceSheetInputs) => {
    const at = balanceReader(read, c.periodEnd);
    const pick = snapshotPick(
      at,
      c.accessionNumber ?? undefined,
      c.filed ?? undefined,
    );
    const short = pick('ShortTermBorrowings', 'ShortTermDebt');
    const cp = pick('CommercialPaper'),
      other = pick('OtherShortTermBorrowings');
    if (
      short &&
      [cp, other].reduce((sum, x) => (x ? sum + x.fact.val : sum), 0) >
        short.fact.val
    )
      return true;
    if (
      pick('ShortTermBorrowings') &&
      pick('ShortTermDebt') &&
      short?.fact.val !== pick('ShortTermDebt')?.fact.val
    )
      return true;
    return BALANCE_TAGS.some((tag) => {
      if (!/Debt|Borrow|CommercialPaper|FinanceLease|DisposalGroup/.test(tag))
        return false;
      const xs = at(tag).filter(
        (x) => x.fact.accn === c.accessionNumber && x.fact.filed === c.filed,
      );
      return (
        xs.length > 0 &&
        (!pick(tag) ||
          xs.some(
            (x) =>
              x.fact.val < 0 ||
              (tag.includes('DisposalGroup') && x.fact.val !== 0),
          ))
      );
    });
  };
  const gaps = new Map<string, BalanceSheetInputs>();
  const consider = (sources: Record<string, unknown>) => {
    const c = sources.balanceSheetInputs as BalanceSheetInputs | undefined;
    if (
      c?.version === 2 &&
      c.financingDebt.value === null &&
      c.cash.value !== null &&
      c.consolidatedEquity.value !== null &&
      !conflict(c) &&
      !existing.some((d) => d.periodEnd === c.periodEnd)
    )
      gaps.set(c.periodEnd, c);
  };
  for (const row of annual) {
    consider(row.sources);
    const opening = row.sources.roicBeginningCapital;
    if (isObject(opening) && isObject(opening.sources))
      consider(opening.sources);
  }
  if (!gaps.size) return;
  const originals = new Map(
    [...gaps].map(([end, c]) => [end, originalCapital(read, c)]),
  );
  const missing = new Set(
    [...gaps.keys()].filter((end) => !originals.get(end)),
  );
  // Include the subsequent annual comparative, to expose reclassifications.
  const targets = new Set(missing);
  for (const row of annual) {
    const opening = row.sources.roicBeginningCapital;
    if (
      isObject(opening) &&
      typeof opening.periodEnd === 'string' &&
      missing.has(opening.periodEnd) &&
      !existing.some((d) => d.filing.reportDate === row.periodEnd)
    )
      targets.add(row.periodEnd);
  }
  const docs = (targets.size ? await load(targets) : []).filter(
    (d) => d.filing.cik === cik && d.filing.filingType === '10-K',
  );
  for (const [end, old] of gaps) {
    let c = originals.get(end);
    if (!c) {
      if (!docs.some((d) => d.periodEnd === end && d.financingDebt !== null))
        continue;
      const { sources } = normalizeFinancialHealth(read, end, undefined, docs);
      if (!sources.debtDocumentProof) continue;
      c = sources.balanceSheetInputs as BalanceSheetInputs;
    }
    const candidate = c;
    if (
      Object.entries(old.debtComponents).some(
        ([name, x]) =>
          x.value !== null &&
          candidate.debtComponents[name]?.value != null &&
          candidate.debtComponents[name].value !== x.value,
      )
    )
      continue;
    if (
      old.financeLeases.value !== null &&
      c.financeLeases.value !== old.financeLeases.value
    )
      continue;
    if (
      c.financingDebt.value === null ||
      !c.financeLeasesIncludedInDebt ||
      c.consolidatedEquity.value !== old.consolidatedEquity.value ||
      c.cash.value !== old.cash.value ||
      c.currentFinancialInvestments.value !==
        old.currentFinancialInvestments.value
    )
      continue;
    for (const row of annual) {
      if (row.periodEnd === end) row.sources.annualRoicCapital = c;
      const opening = row.sources.roicBeginningCapital;
      if (
        isObject(opening) &&
        opening.periodEnd === end &&
        isObject(opening.sources)
      )
        opening.sources.annualRoicCapital = c;
    }
  }
}
