import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { qname } from '../revenue/parser/facts.cjs';

export const SECTION_PARSER_VERSION = 'items-v3';
export type FilingForm = '10-K' | '10-Q';
export interface FilingIdentity {
  cik: string;
  accessionNumber: string;
  reportDate: string;
  sourceUrl: string;
  filingType: FilingForm;
}
export interface SectionParagraph {
  id: string;
  text: string;
  sourceLine: number;
}
export interface SectionBoundary {
  line: number;
  text: string;
}
export interface ParsedSection {
  id: string;
  status: 'FOUND' | 'MISSING' | 'AMBIGUOUS' | 'UNBOUNDED' | 'EMPTY';
  reason: string | null;
  start: SectionBoundary | null;
  end: SectionBoundary | null;
  paragraphs: SectionParagraph[];
  characterCount: number;
  inputHash: string;
  repeatedHeaders: number;
}
export interface ParsedFiling {
  parserVersion: typeof SECTION_PARSER_VERSION;
  filingType: FilingForm;
  identity: FilingIdentity | null;
  identityVerified: boolean;
  inputHash: string;
  sections: Record<string, ParsedSection>;
  diagnostics: Array<{
    section: string;
    status: ParsedSection['status'];
    reason: string;
  }>;
}
interface Line {
  tableIndex?: number;
  rowIndex?: number;
  text: string;
  navigation: boolean;
  pageBreak: boolean;
}
interface Heading {
  line: number;
  contentLine: number;
  item: string;
  part: string | null;
  key: string;
  title: string;
  known: boolean;
  navigation: boolean;
}
const annualTitles: Record<string, RegExp> = {
  '1': /^(?:business|description of business)$/i,
  '1A': /^risk factors$/i,
  '1B': /^unresolved staff comments$/i,
  '1C': /^cybersecurity$/i,
  '2': /^properties$/i,
  '3': /^legal proceedings$/i,
  '4': /^mine safety disclosures$/i,
  '5': /^market for registrant[’']s common equity,? related stockholder matters,? and issuer purchases of equity securities$/i,
  '6': /^\[?reserved\]?$/i,
  '7': /^management(?:[’']s)? discussion(?: and analysis)?(?: of financial condition and results of operations)?$/i,
  '7A': /^(?:quantitative and qualitative disclosures (?:about|of) market risk|market risk)$/i,
  '8': /^financial statements(?: and supplement(?:ary|al) data)?$/i,
  '9': /^changes in and disagreements with accountants on accounting and financial disclosure$/i,
  '9A': /^controls and procedures$/i,
  '9B': /^other information$/i,
  '9C': /^disclosure regarding foreign jurisdictions that prevent inspections$/i,
  '10': /^directors,? executive officers,? and corporate governance$/i,
  '11': /^executive compensation$/i,
  '12': /^security ownership of certain beneficial owners and management and related stockholder matters$/i,
  '13': /^certain relationships and related transactions,? and director independence$/i,
  '14': /^principal accountant fees and services$/i,
  '15': /^exhibits?(?:,? and)? financial statement schedules$/i,
  '16': /^form 10-k summary$/i,
};
const quarterlyTitles: Record<string, Record<string, RegExp>> = {
  I: {
    '1': /^financial statements(?: \(unaudited\))?$/i,
    '2': annualTitles['7'],
    '3': annualTitles['7A'],
    '4': annualTitles['9A'],
  },
  II: {
    '1': annualTitles['3'],
    '1A': annualTitles['1A'],
    '2': /^unregistered sales of equity securities and use of proceeds$/i,
    '3': /^defaults upon senior securities$/i,
    '4': annualTitles['4'],
    '5': annualTitles['9B'],
    '6': /^exhibits$/i,
  },
};
const annualTargets = ['1', '1A', '1C', '3', '7', '7A', '8'].map(
  (x) => `Item ${x}`,
);
const quarterlyTargets = [
  'Part I Item 1',
  'Part I Item 2',
  'Part I Item 3',
  'Part I Item 4',
  'Part II Item 1',
  'Part II Item 1A',
];
const normalize = (text: string) =>
  text
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const titleText = (text: string) =>
  normalize(text).replace(/^[|\s]+|[|\s.:]+$/g, '');
const partOf = (text: string): string | null => {
  const match =
    /^part\s*(IV|III|II|I|1|2)(?:\b|[.:])(?:\s*[,.:—–-]?\s*(?:financial information|other information))?\s*[|.:]?$/i.exec(
      text,
    );
  return match
    ? ({ '1': 'I', '2': 'II' }[match[1]] ?? match[1].toUpperCase())
    : null;
};

/** Preserve visible text, row/cell separators and ordering; mark navigation without changing text. */
export interface FilingTableRow {
  tableIndex: number;
  rowIndex: number;
  cells: string[];
  nested: boolean;
  rowSpan: boolean;
}
export interface FilingTableLocations {
  lines: (Line & { sourceLine: number })[];
  rows: FilingTableRow[];
}
/** Additional DOM provenance only; the normal items-v3 text/IDs are unchanged. */
export function filingTableLocations(html: string): FilingTableLocations {
  const rows: FilingTableRow[] = [];
  return {
    lines: documentLines(html, rows).map((line, i) => ({
      ...line,
      sourceLine: i,
    })),
    rows,
  };
}
function documentLines(html: string, captureRows?: FilingTableRow[]): Line[] {
  const $ = load(html);
  $('script,style,noscript,ix\\:header,[hidden],[aria-hidden="true"]').remove();
  $('[style]')
    .filter((_, el) =>
      /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(
        $(el).attr('style') ?? '',
      ),
    )
    .remove();
  const navStart = '\uE000NAV+\uE001',
    navEnd = '\uE000NAV-\uE001',
    page = '\uE000PAGE\uE001';
  if ([navStart, navEnd, page].some((s) => html.includes(s)))
    throw Error('财报包含保留的解析标记');
  $('a[href^="#"]').each((_, el) => {
    const target = $(el).attr('href')?.slice(1);
    // A heading's self-link is not a table-of-contents jump.
    if (
      target &&
      ($(el).attr('id') === target ||
        $(el)
          .parents('[id]')
          .toArray()
          .some((p) => $(p).attr('id') === target))
    )
      return;
    $(el).prepend(navStart).append(navEnd);
  });
  $('[style]').each((_, el) => {
    const style = $(el).attr('style') ?? '';
    if (/(?:page-)?break-before\s*:\s*(?:always|page)/i.test(style))
      $(el).before(`\n${page}\n`);
    if (/(?:page-)?break-after\s*:\s*(?:always|page)/i.test(style))
      $(el).after(`\n${page}\n`);
  });
  const tableMarker = /\uE000(T|R)([+-])(\d+)\uE001/g;
  if (captureRows) {
    if (/\uE000[TR][+-]/.test(html)) throw Error('财报包含保留表格定位标记');
    const tables = $('table').toArray();
    const rows = $('tr').toArray();
    rows.forEach((row, rowIndex) => {
      const table = $(row).closest('table').get(0);
      captureRows.push({
        rowIndex,
        tableIndex: table ? tables.findIndex((t) => t === table) : -1,
        cells: $(row)
          .children('td,th')
          .toArray()
          .map((cell) => normalize($(cell).text()))
          .filter(Boolean),
        nested: $(row).find('table').length > 0,
        rowSpan: $(row)
          .children('td,th')
          .toArray()
          .some((cell) => Number($(cell).attr('rowspan') || 1) !== 1),
      });
    });
    tables.forEach((table, index) =>
      $(table)
        .prepend(`\uE000T+${index}\uE001`)
        .append(`\uE000T-${index}\uE001`),
    );
    rows.forEach((row, index) =>
      $(row).prepend(`\uE000R+${index}\uE001`).append(`\uE000R-${index}\uE001`),
    );
  }
  const tableStack: number[] = [],
    rowStack: number[] = [];
  $('td,th').each((_, el) => {
    $(el).append(' | ');
  });
  $('p,div,tr,h1,h2,h3,h4,h5,h6,br,li').each((_, el) => {
    $(el).append('\n');
  });
  let navigation = 0,
    pageBreak = false;
  const lines: Line[] = [];
  for (const raw of $('body')
    .text()
    .replace(/\u00a0/g, ' ')
    .split(/\n+/)) {
    let tableIndex: number | undefined, rowIndex: number | undefined;
    if (captureRows) {
      let cursor = 0;
      const origins: { table?: number; row?: number }[] = [];
      for (const match of raw.matchAll(tableMarker)) {
        if (
          normalize(
            raw
              .slice(cursor, match.index)
              .split(navStart)
              .join('')
              .split(navEnd)
              .join('')
              .split(page)
              .join(''),
          )
        )
          origins.push({ table: tableStack.at(-1), row: rowStack.at(-1) });
        const stack = match[1] === 'T' ? tableStack : rowStack;
        if (match[2] === '+') stack.push(Number(match[3]));
        else if (stack.pop() !== Number(match[3]))
          throw Error('表格定位边界不一致');
        cursor = match.index! + match[0].length;
      }
      if (
        normalize(
          raw
            .slice(cursor)
            .split(navStart)
            .join('')
            .split(navEnd)
            .join('')
            .split(page)
            .join(''),
        )
      )
        origins.push({ table: tableStack.at(-1), row: rowStack.at(-1) });
      if (
        origins.length &&
        origins.every(
          (o) => o.table === origins[0].table && o.row === origins[0].row,
        )
      ) {
        tableIndex = origins[0].table;
        rowIndex = origins[0].row;
      }
    }
    const hasNavigation = navigation > 0 || raw.includes(navStart);
    navigation += raw.split(navStart).length - raw.split(navEnd).length;
    pageBreak ||= raw.includes(page);
    const text = normalize(
      (captureRows ? raw.replace(tableMarker, '') : raw)
        .split(navStart)
        .join('')
        .split(navEnd)
        .join('')
        .split(page)
        .join(''),
    );
    if (!text) continue;
    lines.push({
      text,
      navigation: hasNavigation,
      pageBreak,
      ...(captureRows && tableIndex !== undefined ? { tableIndex } : {}),
      ...(captureRows && rowIndex !== undefined ? { rowIndex } : {}),
    });
    pageBreak = false;
  }
  return lines;
}

export function validateFilingIdentity(
  html: string,
  identity: FilingIdentity,
  form: FilingForm,
) {
  const { cik, accessionNumber, sourceUrl, reportDate } = identity;
  const prefix = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accessionNumber.replaceAll('-', '')}/`;
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    throw Error('申报来源URL无效');
  }
  if (
    !/^\d{10}$/.test(cik) ||
    /^0+$/.test(cik) ||
    !/^\d{10}-\d{2}-\d{6}$/.test(accessionNumber) ||
    identity.filingType !== form ||
    !/^\d{4}-\d{2}-\d{2}$/.test(reportDate) ||
    !Number.isFinite(Date.parse(reportDate)) ||
    new Date(reportDate).toISOString().slice(0, 10) !== reportDate ||
    !sourceUrl.startsWith(prefix) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^[\w.-]+\.html?$/i.test(
      url.pathname.slice(prefix.length - url.origin.length),
    )
  )
    throw Error('申报输入身份不匹配');
  const $ = load(html, { xmlMode: true });
  const values = (name: string) =>
    $('*')
      .toArray()
      .filter(
        (n) =>
          n.type === 'tag' &&
          n.attribs.name?.split(':').pop() === name &&
          /^\{http:\/\/xbrl.sec.gov\/dei\/\d{4}\}/.test(
            qname(n, n.attribs.name) ?? '',
          ),
      )
      .map((n) => normalize($(n).text()));
  const types = values('DocumentType'),
    ciks = values('EntityCentralIndexKey'),
    dates = values('DocumentPeriodEndDate');
  if (
    !types.length ||
    !ciks.length ||
    !dates.length ||
    types.some((x) => x !== form) ||
    ciks.some((x) => !/^\d{1,10}$/.test(x) || x.padStart(10, '0') !== cik) ||
    dates.some(
      (x) =>
        !Number.isFinite(Date.parse(x + ' UTC')) ||
        new Date(x + ' UTC').toISOString().slice(0, 10) !== reportDate,
    )
  )
    throw Error('申报正文DEI公司、文件类型或报告期不匹配');
}

/** A section is usable only with an independently recognized end; EOF is never invented as an end. */
export function parseFilingSections(
  html: string,
  options: {
    filingType: FilingForm;
    identity?: FilingIdentity;
    expectedInputHash?: string;
  },
): ParsedFiling {
  if (options.filingType !== '10-K' && options.filingType !== '10-Q')
    throw Error('不支持的申报类型');
  const inputHash = createHash('sha256').update(html).digest('hex');
  if (options.expectedInputHash && options.expectedInputHash !== inputHash)
    throw Error('申报输入哈希不匹配');
  if (options.identity)
    validateFilingIdentity(html, options.identity, options.filingType);
  const lines = documentLines(html),
    headings: Heading[] = [],
    parts: Array<{ line: number; part: string }> = [],
    ends: number[] = [];
  let part: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const detectedPart =
      partOf(line.text) ??
      (line.text.toUpperCase() === 'PART' && lines[i + 1]
        ? partOf(`PART ${lines[i + 1].text}`)
        : null);
    if (detectedPart && !line.navigation) {
      part = detectedPart;
      parts.push({ line: i, part });
    }
    if (/^signatures?\s*$/i.test(line.text) && !line.navigation) ends.push(i);
    const match = /^item\s*(\d{1,2}[a-c]?)\s*[.：:\-–]?\s*(.*)$/i.exec(
      line.text,
    );
    const split =
      /^item$/i.test(line.text) &&
      /^(\d{1,2}[a-c]?)[.：:]?$/i.exec(lines[i + 1]?.text ?? '');
    if ((!match && !split) || line.text.length > 240) continue;
    const item = (match?.[1] ?? (split as RegExpExecArray)[1]).toUpperCase();
    const rule =
      options.filingType === '10-K'
        ? annualTitles[item]
        : part
          ? quarterlyTitles[part]?.[item]
          : undefined;
    let title = match?.[2] ?? '',
      last = i + (split ? 1 : 0),
      navigation = line.navigation;
    let known = !!rule?.test(titleText(title));
    // Split headings may span several blocks; a new structural heading cannot become a title.
    while (!known && last < i + 4 && last + 1 < lines.length) {
      const next = lines[last + 1];
      if (
        /^(?:item\s*\d|part\s*[iv12])/i.test(next.text) ||
        title.length + next.text.length > 230
      )
        break;
      title = normalize(`${title} ${next.text}`);
      navigation ||= next.navigation;
      last++;
      known = !!rule?.test(titleText(title));
    }
    const key =
      options.filingType === '10-K'
        ? `Item ${item}`
        : `Part ${part ?? '?'} Item ${item}`;
    headings.push({
      line: i,
      contentLine: known ? last + 1 : i + 1,
      item,
      part,
      key,
      title: titleText(title),
      known,
      navigation,
    });
  }
  // A titled TOC range contains page references only. A real short disclosure (e.g. None) remains valid.
  const usable = headings.filter((h, index) => {
    if (!h.known || h.navigation) return false;
    const next = headings.slice(index + 1).find((n) => n.key !== h.key);
    const body = lines
      .slice(h.contentLine, next?.line ?? lines.length)
      .map((l) => l.text)
      .join(' ');
    return /[a-z]/i.test(body.replace(/\bpart\s+[iv]+\b/gi, ''));
  });
  const targets =
    options.filingType === '10-K' ? annualTargets : quarterlyTargets;
  const sections: Record<string, ParsedSection> = {};
  for (const key of targets) {
    const starts = usable.filter((h) => h.key === key);
    const result: ParsedSection = {
      id: key,
      status: 'MISSING',
      reason: '未定位到可验证的正文标题',
      start: null,
      end: null,
      paragraphs: [],
      characterCount: 0,
      inputHash,
      repeatedHeaders: 0,
    };
    sections[key] = result;
    if (!starts.length) continue;
    const start = starts[0];
    result.start = { line: start.line, text: lines[start.line].text };
    const other = usable.find((h) => h.line > start.line && h.key !== key);
    const partEnd = parts.find(
      (p) =>
        p.line > start.line && start.part !== null && p.part !== start.part,
    )?.line;
    const signature = ends.find((line) => line > start.line);
    const endLine = Math.min(
      other?.line ?? Infinity,
      partEnd ?? Infinity,
      signature ?? Infinity,
    );
    const rank = (h: Heading) => {
      const number = Number.parseInt(h.item, 10);
      const suffix = /[A-C]$/.exec(h.item)?.[0];
      return (
        (options.filingType === '10-Q' && h.part === 'II' ? 1000 : 0) +
        number * 10 +
        (suffix ? suffix.charCodeAt(0) - 64 : 0)
      );
    };
    const previous = usable
      .filter((h) => h.line < start.line && h.key !== key)
      .at(-1);
    if (
      (other && rank(other) < rank(start)) ||
      (previous && rank(previous) > rank(start))
    ) {
      result.status = 'AMBIGUOUS';
      result.reason = '正文Item顺序回退，不能核准章节边界';
      continue;
    }
    const ambiguous = starts
      .slice(1)
      .some(
        (h) =>
          h.line >= endLine ||
          (h.line > start.contentLine &&
            !lines
              .slice(start.contentLine, h.line + 1)
              .some((l) => l.pageBreak)),
      );
    if (ambiguous) {
      result.status = 'AMBIGUOUS';
      result.reason = '存在多个独立正文候选，无法可靠区分重复章节';
      continue;
    }
    if (!Number.isFinite(endLine)) {
      result.status = 'UNBOUNDED';
      result.reason = '未找到可信的后续Item、Part或签名边界';
      continue;
    }
    result.end = { line: endLine, text: lines[endLine].text };
    const unknown = headings.find(
      (h) =>
        h.line >= start.contentLine &&
        h.line < endLine &&
        !h.navigation &&
        !h.known &&
        h.key !== key &&
        !usable.some(
          (n) => n.item === h.item && n.line > h.line && n.line <= h.line + 2,
        ),
    );
    if (unknown) {
      result.status = 'UNBOUNDED';
      result.reason = `遇到无法核准的不同Item边界：${lines[unknown.line].text}`;
      continue;
    }
    result.paragraphs = lines.slice(start.contentLine, endLine).map((l, n) => ({
      id: `${key}:p${n + 1}`,
      text: l.text,
      sourceLine: start.contentLine + n,
    }));
    result.characterCount = result.paragraphs
      .map((p) => p.text)
      .join('\n').length;
    result.repeatedHeaders = headings.filter(
      (h) => h.line >= start.contentLine && h.line < endLine && h.key === key,
    ).length;
    result.status = result.characterCount ? 'FOUND' : 'EMPTY';
    result.reason = result.status === 'FOUND' ? null : '章节正文为空';
  }
  return {
    parserVersion: SECTION_PARSER_VERSION,
    filingType: options.filingType,
    identity: options.identity ?? null,
    identityVerified: !!options.identity,
    inputHash,
    sections,
    diagnostics: Object.values(sections)
      .filter((s) => s.status !== 'FOUND')
      .map((s) => ({ section: s.id, status: s.status, reason: s.reason! })),
  };
}
