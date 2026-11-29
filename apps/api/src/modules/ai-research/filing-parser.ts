import {
  parseFilingSections,
  SECTION_PARSER_VERSION,
  type FilingIdentity,
} from './filing-sections';
export { parseFilingSections, SECTION_PARSER_VERSION } from './filing-sections';
export type {
  ParsedFiling,
  ParsedSection,
  FilingIdentity,
} from './filing-sections';

export const PARSER_VERSION = SECTION_PARSER_VERSION;
export type Item = 'Item 1' | 'Item 1A' | 'Item 7';
export interface Paragraph {
  id: string;
  text: string;
}
export type Sections = Record<Item, Paragraph[]>;

/** Legacy three-Item projection; missing unrelated Items do not discard valid sections. */
export function extractSections(
  html: string,
  identity?: FilingIdentity,
): Sections {
  const parsed = parseFilingSections(html, { filingType: '10-K', identity });
  const entries = (['Item 1', 'Item 1A', 'Item 7'] as const).map((item) => {
    const section = parsed.sections[item];
    return [
      item,
      section.status === 'FOUND'
        ? section.paragraphs.map(({ id, text }) => ({ id, text }))
        : [],
    ] as const;
  });
  if (entries.every(([, paragraphs]) => !paragraphs.length))
    throw new Error(
      '10-K 提取失败：未找到可验证的完整章节；' +
        parsed.diagnostics.map((d) => `${d.section}：${d.reason}`).join('；'),
    );
  return Object.fromEntries(entries) as Sections;
}

export interface FilingMetadata {
  accessionNumber: string;
  fiscalYear: number;
  filingDate: string;
  reportDate: string;
  sourceUrl: string;
}
export function latest10K(data: unknown, cik: string): FilingMetadata {
  const input = data as {
    cik?: unknown;
    filings?: { recent?: Record<string, unknown[]> };
  };
  if (String(input?.cik).padStart(10, '0') !== cik)
    throw new Error('Submissions CIK 不匹配');
  const r = input.filings?.recent;
  if (!r || !Array.isArray(r.form)) throw new Error('Submissions 申报列表无效');
  const candidates = r.form
    .flatMap((form, i) => {
      const accessionNumber = r.accessionNumber?.[i],
        document = r.primaryDocument?.[i];
      const reportDate = r.reportDate?.[i],
        filingDate = r.filingDate?.[i];
      if (
        form !== '10-K' ||
        typeof accessionNumber !== 'string' ||
        !/^\d{10}-\d{2}-\d{6}$/.test(accessionNumber) ||
        typeof document !== 'string' ||
        !/^[\w.-]+\.html?$/i.test(document) ||
        typeof reportDate !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(reportDate) ||
        typeof filingDate !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(filingDate)
      )
        return [];
      return [
        {
          accessionNumber,
          fiscalYear: Number(reportDate.slice(0, 4)),
          reportDate,
          filingDate,
          sourceUrl: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accessionNumber.replace(/-/g, '')}/${document}`,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.reportDate.localeCompare(a.reportDate) ||
        b.filingDate.localeCompare(a.filingDate),
    );
  if (!candidates[0])
    throw new Error('未找到最新完整 10-K（不接受 10-K/A、10-Q 或 8-K）');
  return candidates[0];
}
