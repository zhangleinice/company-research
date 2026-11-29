import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { qname } from '../revenue/parser/facts.cjs';
import {
  filingTableLocations,
  type SectionParagraph,
} from '../ai-research/filing-sections';
import {
  filingDateValid,
  validateFilingReference,
  type SecFilingReference,
} from './filing-identity';
export const CURRENT_REPORT_PARSER_VERSION = 'items-v3-8k-v2';
export const sha = (text: string) =>
  createHash('sha256').update(text).digest('hex');
const normalize = (s: string) =>
  s
    .replace(/\|/g, ' ')
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();
export const PRIORITY_ITEMS = [
  '1.01',
  '1.02',
  '1.03',
  '1.05',
  '2.01',
  '2.03',
  '2.04',
  '2.05',
  '2.06',
  '3.01',
  '3.02',
  '3.03',
  '4.01',
  '4.02',
  '5.01',
  '5.02',
  '8.01',
] as const;
export function selectCurrentReport(
  items: string[] | null,
):
  | 'RELEVANT'
  | 'BODY_REVIEW'
  | 'UNKNOWN'
  | 'SKIPPED_EARNINGS'
  | 'EXHIBITS_ONLY' {
  if (!items?.length) return 'UNKNOWN';
  if (items.some((i) => (PRIORITY_ITEMS as readonly string[]).includes(i)))
    return 'RELEVANT';
  const core = items.filter((i) => i !== '9.01');
  if (core.length === 1 && core[0] === '2.02') return 'SKIPPED_EARNINGS';
  if (!core.length) return 'EXHIBITS_ONLY';
  return 'BODY_REVIEW';
}
/** Decode an explicitly declared SEC Inline date transformation; never infer a date. */
function currentReportDate(text: string, format?: string) {
  if (filingDateValid(text)) return text;
  if (
    !format ||
    !/^\{http:\/\/www\.xbrl\.org\/inlineXBRL\/transformation\/\d{4}-\d{2}-\d{2}\}(?:date-monthname-day-year-en|datemonthdayyearen)$/.test(
      format,
    )
  )
    return text;
  const m = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(normalize(text));
  const months = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ];
  if (!m) return text;
  const month = months.findIndex(
    (name) =>
      name === m[1].toLowerCase() || name.slice(0, 3) === m[1].toLowerCase(),
  );
  const result = `${m[3]}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return month >= 0 && filingDateValid(result) ? result : text;
}
export function validateCurrentReportHeader(
  html: string,
  f: SecFilingReference,
) {
  validateFilingReference(f);
  if (f.formType !== '8-K') throw Error('仅支持正式8-K；8-K/A不自动合并');
  const $ = load(html, { xmlMode: true }),
    nodes = $('*').toArray();
  const fact = (name: string) => [
    ...new Set(
      nodes
        .filter(
          (n) =>
            n.type === 'tag' &&
            n.attribs.name?.split(':').pop() === name &&
            /^\{http:\/\/xbrl.sec.gov\/dei\/\d{4}\}/.test(
              qname(n, n.attribs.name) ?? '',
            ),
        )
        .map((n) =>
          name === 'DocumentPeriodEndDate' && n.type === 'tag'
            ? currentReportDate(
                $(n).text().trim(),
                qname(n, n.attribs.format) ?? undefined,
              )
            : $(n).text().trim(),
        ),
    ),
  ];
  const form = fact('DocumentType'),
    cik = fact('EntityCentralIndexKey'),
    period = fact('DocumentPeriodEndDate');
  const visible = filingTableLocations(html)
    .lines.map((l) => l.text)
    .join(' ');
  if (
    !/\bFORM\s+8[-‑–]K\b/i.test(visible) ||
    /\bFORM\s+8-K\/A\b/i.test(visible)
  )
    throw Error('正文不是正式8-K或实际为修订申报');
  if (
    form.length > 1 ||
    cik.length > 1 ||
    period.length > 1 ||
    (form.length && form[0] !== '8-K') ||
    (cik.length && cik[0].padStart(10, '0') !== f.cik) ||
    (period.length &&
      (!filingDateValid(period[0]) ||
        (f.reportDate !== null && period[0] !== f.reportDate)))
  )
    throw Error('8-K Inline XBRL身份与申报清单冲突');
  return {
    inlineVerified: form[0] === '8-K' && cik[0]?.padStart(10, '0') === f.cik,
    reportedPeriod: period[0] ?? null,
  };
}
export function validateCurrentReportIndex(
  html: string,
  f: SecFilingReference,
) {
  const $ = load(html),
    text = normalize($('body').text());
  if (
    !text.includes(f.accessionNumber) &&
    !text.includes(f.accessionNumber.replaceAll('-', ''))
  )
    throw Error('申报索引accession身份不符');
  const cik =
    text
      .match(/\bCIK\s*:\s*(\d{1,10})/gi)
      ?.some((v) => v.replace(/\D/g, '').padStart(10, '0') === f.cik) ||
    $('a[href]')
      .toArray()
      .some((a) => {
        try {
          return (
            new URL($(a).attr('href')!, 'https://www.sec.gov').searchParams
              .get('CIK')
              ?.padStart(10, '0') === f.cik
          );
        } catch {
          return false;
        }
      });
  const matching = $('a[href]')
    .toArray()
    .some((a) => {
      try {
        return (
          new URL($(a).attr('href')!, f.sourceUrl).href === f.sourceUrl &&
          $(a)
            .closest('tr')
            .find('td')
            .toArray()
            .some((td) => normalize($(td).text()) === '8-K')
        );
      } catch {
        return false;
      }
    });
  if (!cik || !matching) throw Error('申报索引未证明CIK、主文档及正式8-K类型');
}
export interface CurrentSection {
  item: string;
  status: 'FOUND' | 'AMBIGUOUS' | 'EMPTY';
  paragraphs: SectionParagraph[];
  startLine: number;
  endLine: number;
}
export interface AttachmentReference {
  exhibit: string;
  filename: string | null;
  url: string | null;
  items: string[];
  required: boolean;
  incorporated?: boolean;
  reason: string | null;
}
export interface ParsedCurrentReport {
  parserVersion: typeof CURRENT_REPORT_PARSER_VERSION;
  sourceHash: string;
  sections: CurrentSection[];
  references: AttachmentReference[];
  diagnostics: string[];
  status: 'PARSED' | 'PARSE_FAILED';
}
export function parseCurrentReport(html: string): ParsedCurrentReport {
  const lines = filingTableLocations(html).lines,
    diagnostics: string[] = [];
  const repeated = new Set<number>();
  const titles: Record<string, RegExp> = {
    '1.01': /^Entry into (?:a )?Material Definitive Agreement/i,
    '1.02': /^Termination of (?:a )?Material Definitive Agreement/i,
    '1.03': /^Bankruptcy or Receivership/i,
    '1.05': /^Material Cybersecurity Incidents/i,
    '2.01': /^Completion of Acquisition or Disposition of Assets/i,
    '2.02': /^Results of Operations and Financial Condition/i,
    '2.03':
      /^Creation of a Direct Financial Obligation(?: or an Obligation under an Off-Balance Sheet Arrangement of a Registrant)?/i,
    '2.04':
      /^Triggering Events That Accelerate or Increase a Direct Financial Obligation(?: or an Obligation under an Off-Balance Sheet Arrangement)?/i,
    '2.05': /^Costs Associated with Exit or Disposal Activities/i,
    '2.06': /^Material Impairments/i,
    '3.01':
      /^Notice of Delisting or Failure to Satisfy a Continued Listing Rule or Standard;? Transfer of Listing/i,
    '4.01': /^Changes in Registrant.s Certifying Accountant/i,
    '4.02':
      /^Non-Reliance on Previously Issued Financial Statements or a Related Audit Report or Completed Interim Review/i,
    '5.01': /^Changes in Control of Registrant/i,
    '5.02':
      /^Departure of Directors or Certain Officers;? Election of Directors;? Appointment of Certain Officers;? Compensatory Arrangements of Certain Officers/i,
    '3.02': /^Unregistered Sales of Equity Securities/i,
    '3.03': /^Material Modifications to Rights of Security Holders/i,
    '7.01': /^Regulation FD Disclosure/i,
    '8.01': /^Other Events/i,
    '9.01': /^Financial Statements and Exhibits/i,
  };
  const headings: {
    item: string;
    line: number;
    content: number;
    inline: string;
  }[] = [];
  const signature = lines.findIndex(
    (l) => !l.navigation && /^SIGNATURES?\s*$/i.test(normalize(l.text)),
  );
  for (let i = 0; i < (signature < 0 ? lines.length : signature); i++) {
    const l = lines[i];
    if (l.navigation) continue;
    const m =
      /^Item\s*([1-9]\.\d{2})(?:\([a-z0-9]+\))?(?:[. :–—-]+|$)(.*)$/i.exec(
        normalize(l.text),
      );
    if (!m) continue;
    // Plain TOCs have page numbers or empty bodies; self-links remain legitimate headings.
    const next = lines
      .slice(i + 1)
      .findIndex((l) => /^Item\s*[1-9]\.\d{2}/i.test(normalize(l.text)));
    const between = lines
      .slice(i + 1, next < 0 ? Math.min(lines.length, i + 8) : i + 1 + next)
      .filter((l) => !l.navigation)
      .map((l) => normalize(l.text));
    if (between.length && between.every((t) => /^\d+$/.test(t))) continue;
    let content = i + 1,
      title = m[2];
    if (
      !title &&
      lines[i + 1] &&
      titles[m[1]]?.test(normalize(lines[i + 1].text))
    ) {
      title = normalize(lines[i + 1].text);
      content = i + 2;
    }
    if (!title) title = '[untitled Item heading]';
    if (/^\d+$/.test(title)) continue;
    const previous = headings.at(-1);
    if (previous?.item === m[1]) {
      repeated.add(i);
      if (content === i + 2) repeated.add(i + 1);
      continue;
    }
    const prefix = titles[m[1]]?.exec(title);
    const inline =
      prefix && content === i + 1
        ? title.slice(prefix[0].length).replace(/^[\s.:–—-]+/, '')
        : '';
    headings.push({ item: m[1], line: i, content, inline });
  }
  const sections: CurrentSection[] = [];
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i],
      end = headings[i + 1]?.line ?? (signature < 0 ? lines.length : signature);
    const paragraphs = lines
      .slice(h.content, end)
      .filter(
        (l) =>
          !l.navigation &&
          !repeated.has(l.sourceLine) &&
          !/^\d+$/.test(l.text) &&
          !/^EXHIBIT INDEX$/i.test(l.text),
      )
      .map((l, n) => ({
        id: `8-K Item ${h.item}:p${n + 1}`,
        text: l.text,
        sourceLine: l.sourceLine,
      }));
    if (h.inline)
      paragraphs.unshift({
        id: `8-K Item ${h.item}:inline`,
        text: h.inline,
        sourceLine: h.line,
      });
    const duplicate = headings.filter((x) => x.item === h.item).length > 1;
    const status = duplicate
      ? 'AMBIGUOUS'
      : paragraphs.some((p) => /[A-Za-z]/.test(p.text))
        ? 'FOUND'
        : 'EMPTY';
    if (status !== 'FOUND') diagnostics.push(`Item ${h.item}: ${status}`);
    sections.push({
      item: h.item,
      status,
      paragraphs,
      startLine: h.line,
      endLine: end,
    });
  }
  if (!sections.some((s) => s.item !== '9.01' && s.status === 'FOUND'))
    diagnostics.push('仅封面／附件索引或没有可核实Item正文');
  return {
    parserVersion: CURRENT_REPORT_PARSER_VERSION,
    sourceHash: sha(html),
    sections,
    references: attachmentReferences(html, sections),
    diagnostics,
    status: sections.some((s) => s.item !== '9.01' && s.status === 'FOUND')
      ? 'PARSED'
      : 'PARSE_FAILED',
  };
}
function attachmentReferences(
  html: string,
  sections: CurrentSection[],
): AttachmentReference[] {
  const $ = load(html),
    selected = sections.filter((s) => s.item !== '9.01' && s.item !== '2.02'),
    refs = new Map<string, AttachmentReference>();
  for (const s of selected) {
    const text = s.paragraphs.map((p) => p.text).join(' ');
    const numbers = [
      ...text.matchAll(
        /\bExhibits?\s+((?:\d{1,3}\.\d{1,3})(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)\d{1,3}\.\d{1,3})*)/gi,
      ),
    ].flatMap((m) => m[1].match(/\d{1,3}\.\d{1,3}/g) ?? []);
    for (const range of text.matchAll(
      /\bExhibits?\s+(\d{1,3})\.(\d{1,3})\s*[-–—]\s*(\d{1,3})\.(\d{1,3})/gi,
    )) {
      const from = Number(range[2]),
        to = Number(range[4]);
      if (range[1] !== range[3] || to < from || to - from > 30) {
        refs.set('range:' + range[0], {
          exhibit: range[0],
          filename: null,
          url: null,
          required: true,
          items: [s.item],
          reason: '附件编号区间无法可靠展开',
        });
      } else for (let n = from; n <= to; n++) numbers.push(`${range[1]}.${n}`);
    }
    for (const number of numbers) {
      const old = refs.get(number);
      refs.set(number, {
        exhibit: number,
        filename: null,
        url: null,
        required: true,
        items: [...new Set([...(old?.items ?? []), s.item])],
        reason: '明确引用附件尚未定位链接',
      });
    }
  }
  for (const a of $('a[href]').toArray()) {
    if (/^#/.test($(a).attr('href') ?? '')) continue;
    const anchor = $(a),
      text = normalize(anchor.text()),
      parent = normalize(anchor.closest('p,div').text());
    const number =
      anchor
        .closest('tr')
        .children('td,th')
        .toArray()
        .map((cell) => normalize($(cell).text()))
        .find((cell) => /^\d{1,3}\.\d{1,3}$/.test(cell)) ??
      /^(?:Exhibit\s+)?(\d{1,3}\.\d{1,3})$/i.exec(text)?.[1];
    const items = selected
      .filter(
        (s) =>
          parent.length >= 12 &&
          s.paragraphs.some((p) => normalize(p.text) === parent),
      )
      .map((s) => s.item);
    if (
      !number &&
      (!items.length ||
        !/exhibit|attached|agreement|press release|presentation/i.test(parent))
    )
      continue;
    const incorporatedRow = normalize(anchor.closest('tr').text());
    const aliases = /incorporated by reference/i.test(incorporatedRow)
      ? [...refs.keys()].filter((key) =>
          new RegExp(
            'Exhibit\\s+' + key.replace('.', '\\.') + '(?![0-9])',
            'i',
          ).test(incorporatedRow),
        )
      : [];
    const exhibit =
      (number && refs.has(number)
        ? number
        : aliases.length === 1
          ? aliases[0]
          : number) ?? (items.length ? 'linked:' + text : '');
    if (!exhibit || (!refs.has(exhibit) && !items.length)) continue;
    const old = refs.get(exhibit);
    refs.set(exhibit, {
      exhibit,
      filename: null,
      url: anchor.attr('href') ?? null,
      items: [...new Set([...(old?.items ?? []), ...items])],
      required: true,
      reason: null,
      incorporated: /incorporated by reference/i.test(
        normalize(anchor.closest('tr').text()),
      ),
    });
  }
  // Ambiguous attachment references are coverage gaps, never silently completed by the exhibit index.
  for (const s of selected) {
    const t = s.paragraphs.map((p) => p.text).join(' ');
    if (
      /attached (?:hereto|as)|exhibit.*incorporated|incorporated.*exhibit/i.test(
        t,
      ) &&
      ![...refs.values()].some((r) => r.items.includes(s.item))
    )
      refs.set('unresolved:' + s.item, {
        exhibit: 'unresolved',
        filename: null,
        url: null,
        items: [s.item],
        required: true,
        reason: '正文提及必要附件，但无法可靠定位具体引用',
      });
  }
  return [...refs.values()];
}
