import { load } from 'cheerio';
import type { Element } from 'domhandler';
import { qname } from '../revenue/parser/facts.cjs';
import { filingDateValid } from '../sec/filing-identity';
export interface DisclosedQuarterPeriod {
  startDate: string;
  endDate: string;
  basis: 'quarter' | 'yearToDate';
}
/** XBRL duration contexts provide period identity only, never financial calculations or EPS differences. */
export function quarterlyPeriods(
  html: string,
  reportDate: string,
  cik?: string,
): DisclosedQuarterPeriod[] {
  const $ = load(html, { xmlMode: true });
  const nodes = $('*')
    .toArray()
    .filter((n): n is Element => n.type === 'tag');
  const fiscalPeriods = new Set(
    nodes
      .filter(
        (n) =>
          n.attribs.name?.split(':').pop() === 'DocumentFiscalPeriodFocus' &&
          /^\{http:\/\/xbrl.sec.gov\/dei\/\d{4}\}/.test(
            qname(n, n.attribs.name) ?? '',
          ),
      )
      .map((n) => $(n).text().trim()),
  );
  if (
    fiscalPeriods.size !== 1 ||
    !['Q1', 'Q2', 'Q3'].includes([...fiscalPeriods][0])
  )
    throw Error('10-Q财季身份缺失或冲突');
  const fiscalQuarter = Number([...fiscalPeriods][0].slice(1));
  // Only consolidated statement duration contexts, not arbitrary contracts, segments or acquisition stubs.
  const anchorContexts = new Set(
    nodes
      .filter(
        (n) =>
          n.attribs.name &&
          /^\{http:\/\/fasb.org\/us-gaap\/\d{4}\}(OperatingIncomeLoss|NetIncomeLoss|ProfitLoss|RevenueFromContractWithCustomerExcludingAssessedTax|Revenues|SalesRevenueNet|NetCashProvidedByUsedInOperatingActivities)$/.test(
            qname(n, n.attribs.name) ?? '',
          ),
      )
      .map((n) => n.attribs.contextRef ?? n.attribs.contextref),
  );
  const result = new Map<string, DisclosedQuarterPeriod>();
  for (const node of nodes.filter((n) =>
    /^\{http:\/\/www.xbrl.org\/2003\/instance\}context$/.test(
      qname(n, n.name) ?? '',
    ),
  )) {
    const part = (name: string) =>
      $(node)
        .find('*')
        .toArray()
        .filter(
          (n) =>
            n.type === 'tag' &&
            qname(n, n.name) === '{http://www.xbrl.org/2003/instance}' + name,
        )
        .map((n) => $(n).text().trim());
    if (
      !anchorContexts.has(node.attribs.id) ||
      $(node)
        .find('*')
        .toArray()
        .some(
          (n) =>
            n.type === 'tag' && /(?:explicitMember|typedMember)$/.test(n.name),
        )
    )
      continue;
    const identifiers = part('identifier');
    if (
      cik &&
      (identifiers.length !== 1 || identifiers[0].padStart(10, '0') !== cik)
    )
      continue;
    const starts = part('startDate'),
      ends = part('endDate');
    if (
      starts.length !== 1 ||
      ends.length !== 1 ||
      !filingDateValid(starts[0]) ||
      ends[0] !== reportDate
    )
      continue;
    const days = (Date.parse(ends[0]) - Date.parse(starts[0])) / 86400000 + 1;
    for (const basis of ['quarter', 'yearToDate'] as const) {
      const count = basis === 'quarter' ? 1 : fiscalQuarter;
      if (days >= 91 * count - 20 && days <= 91 * count + 20)
        result.set(basis + starts[0], {
          startDate: starts[0],
          endDate: ends[0],
          basis,
        });
    }
  }
  if (!result.size) throw Error('缺少可核实的单季度／累计期间上下文');
  return [...result.values()];
}
