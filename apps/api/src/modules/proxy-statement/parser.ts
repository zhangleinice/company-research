import { load, type CheerioAPI } from 'cheerio';
import type { Element, AnyNode } from 'domhandler';
import type {
  ProxyCell,
  ProxySection,
  ProxyTable,
} from '@company-research/shared';
const clean = (s: string) =>
  s
    .replace(/[\u200b\u00ad]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const compact = (s: string) => clean(s).replace(/\s/g, '').toLowerCase();
const date =
  '(?:January|February|March|April|May|June|July|August|September|October|November|December)\\s+\\d{1,2},?\\s+\\d{4}';

function textParts(cell: Element) {
  const parts: ProxyCell['parts'] = [];
  function visit(node: AnyNode, sup = false) {
    if (node.type === 'text') {
      const text = node.data.replace(/\u200b/g, '').replace(/\s+/g, ' ');
      if (text) parts.push(sup ? { text, sup } : { text });
    } else if (node.type === 'tag') {
      if (
        node.name === 'br' ||
        (['p', 'div'].includes(node.name) && parts.length)
      )
        parts.push({ text: '\n' });
      for (const child of node.children)
        visit(
          child,
          sup ||
            node.name === 'sup' ||
            /vertical-align:\s*super/i.test(node.attribs.style ?? ''),
        );
    }
  }
  visit(cell);
  return parts;
}
function grid($: CheerioAPI, el: Element) {
  const occupied: number[] = [];
  const tr = $(el).find('tr').toArray();
  if ($(el).find('table').length) throw Error('存在嵌套表，需核对原表');
  const result = tr.map((row, i) => {
    let column = 0;
    return $(row)
      .children('td,th')
      .toArray()
      .map((cell) => {
        const colSpan = Number(cell.attribs.colspan ?? 1),
          rowSpan = Number(cell.attribs.rowspan ?? 1);
        while (occupied[column] > i) column++;
        if (
          !Number.isInteger(colSpan) ||
          colSpan < 1 ||
          column + colSpan > 512 ||
          !Number.isInteger(rowSpan) ||
          rowSpan < 1 ||
          i + rowSpan > tr.length
        )
          throw Error('单元格跨度异常');
        const start = column;
        for (; column < start + colSpan; column++) {
          if (occupied[column] > i) throw Error('单元格重叠');
          occupied[column] = i + rowSpan;
        }
        return {
          column: start,
          rowSpan,
          colSpan,
          header: cell.name === 'th' || !!$(cell).parents('thead').length,
          parts: textParts(cell),
        };
      });
  });
  return result;
}
type Block = { el: Element; text: string };
function notesAfter(
  $: CheerioAPI,
  blocks: Block[],
  index: number,
  warnings: string[],
) {
  const notes: ProxyTable['notes'] = [];
  let next = 1;
  let supporting = false;
  for (
    let sourceBlock = index + 1;
    sourceBlock < blocks.length;
    sourceBlock++
  ) {
    const b = blocks[sourceBlock];
    if (
      /^(?:security ownership|summary compensation table|stock ownership information)/i.test(
        b.text,
      )
    )
      break;
    if (
      /^(grants of plan|outstanding equity|delinquent section|option exercises|director compensation|security ownership of certain)/i.test(
        b.text,
      )
    )
      break;
    if (
      notes.length &&
      /^the following table (?:includes|shows|provides).*?(?:grant date fair value|award assumptions)/i.test(
        b.text,
      )
    ) {
      notes.push({ label: '', text: b.text, sourceBlock });
      supporting = true;
      continue;
    }
    if (
      supporting &&
      b.el.name === 'table' &&
      /^(assumptions|named executive.*contributions)/i.test(b.text)
    ) {
      try {
        notes.push({ label: '', text: '', rows: grid($, b.el), sourceBlock });
      } catch {
        warnings.push('附注中的补充表格请查阅原文');
      }
      continue;
    }
    if (supporting && /^the grant date fair values/i.test(b.text)) {
      notes.push({ label: '', text: b.text, sourceBlock });
      continue;
    }
    if (supporting && /^\([A-Z]\)/.test(b.text)) {
      notes.push({
        label: b.text.slice(0, 3),
        text: b.text.slice(3),
        sourceBlock,
      });
      continue;
    }

    // Another substantive table ends the note sequence. Ignore page furniture.
    if (
      b.el.name === 'table' &&
      $(b.el).find('tr').length > 1 &&
      !/^(?:\(\d+\)|\*|\d+\.)/.test(b.text) &&
      /beneficially owned|salary|grant date|percent of|shares outstanding|\d,\d{3}/i.test(
        b.text,
      )
    )
      break;
    const lines =
      b.el.name === 'table'
        ? $(b.el)
            .find('tr')
            .toArray()
            .map((tr) =>
              clean(
                $(tr)
                  .children()
                  .toArray()
                  .map((x) => $(x).text())
                  .join(' '),
              ),
            )
        : [b.text];
    for (const line of lines) {
      const m = /^(\((\d+)\)|\*|\d+\.)\s*(.+)/.exec(line);
      if (!m) continue;
      if (m[1] === '*') {
        if (!/less than|below|represents/i.test(m[3])) continue;
      } else {
        const num = Number(m[2] ?? m[1].slice(0, -1));
        if (num !== next) {
          if (num === 1 && next > 1) return notes;
          continue;
        }
        next++;
      }
      supporting = /table below|following table/i.test(m[3]);
      notes.push({ label: m[1], text: m[3], sourceBlock });
    }
  }
  return notes;
}

export function parseProxy(html: string, reportDate: string | null) {
  const $ = load(html);
  $('script,style,noscript,iframe,object,ix\\:header,[hidden]').remove();
  const body = clean($('body').text());
  const annual =
    /annual\s*(?:meeting\s*of\s*(?:stockholders|shareholders|shareowners|members)|(?:shareholders|stockholders|shareowners)[’']?\s*meeting)/i;
  const notice = body.slice(0, 20000);
  const special = notice.search(
    /special meeting of|special (?:shareholders|stockholders) meeting/i,
  );
  const annualStart = notice.search(annual);
  if (special >= 0 && (annualStart < 0 || special < annualStart))
    return 'special';
  if (annualStart < 0) return null;
  const meetingDate =
    reportDate &&
    [...notice.matchAll(new RegExp(date, 'gi'))].some(
      (m) =>
        Date.parse(m[0] + ' UTC') === Date.parse(reportDate) &&
        /annual (?:meeting|shareholders|stockholders)|date\s*(?:&|and)\s*time|meeting date/i.test(
          notice.slice(Math.max(0, m.index - 240), m.index),
        ),
    )
      ? reportDate
      : null;
  const blocks: Block[] = [];
  function walk(el: Element) {
    const elem = $(el);
    if (
      el.name === 'table' ||
      !elem.find('table,p,div,h1,h2,h3,h4,li').length
    ) {
      const text = clean(elem.text());
      if (text) blocks.push({ el, text });
    } else for (const child of elem.children().toArray()) walk(child);
  }
  walk($('body')[0]);
  const tables = $('table').toArray();
  const candidates = blocks.flatMap(({ el, text }, index) => {
    if (el.name !== 'table') return [];
    const h = compact(text);
    const before = blocks
      .slice(Math.max(0, index - 35), index)
      .map((b) => b.text)
      .join(' ')
      .slice(-3500);
    return [{ el, index, h, before }];
  });
  function find(pay: boolean): ProxySection {
    const possible = candidates.filter(({ h }) =>
      pay
        ? h.includes('salary') &&
          h.includes('year') &&
          h.includes('total') &&
          /principalposition|nameandposition|namedexecutive/.test(h)
        : h.includes('beneficial') &&
          /shares|stock/.test(h) &&
          /director|executiveofficer/.test(h),
    );
    const matches = possible.filter(({ h, before }) =>
      pay
        ? /summarycompensationtable/.test(compact(before)) &&
          /stockawards|bonus|incentiveplan/.test(h) &&
          /20\d\d/.test(h)
        : /asagroup|executiveofficersanddirectors|directorsandexecutiveofficers/.test(
            h,
          ) &&
          /percent|%/.test(h) &&
          /ownership|beneficiallyowned/.test(compact(before)),
    );
    if (matches.length !== 1)
      return {
        status: possible.length ? 'UNRECOGNIZED' : 'MISSING',
        reason: matches.length
          ? '存在多个候选，无法唯一定位'
          : '未定位到可靠的目标表格，请查阅原文',
        table: null,
      };
    try {
      const { el, index, before } = matches[0];
      const rows = grid($, el);
      const cellText = (cell: ProxyCell) =>
        clean(cell.parts.map((p) => p.text).join(''));
      const firstData = rows.findIndex(
        (row) =>
          row.some((cell) =>
            pay
              ? /^20\d\d$/.test(cellText(cell))
              : /\d[\d,]*%?$/.test(cellText(cell)) &&
                !cell.parts.some((p) => p.sup),
          ) &&
          row.some(
            (cell) =>
              /\d/.test(cellText(cell)) &&
              (!pay || !/^20\d\d$/.test(cellText(cell))),
          ),
      );
      if (firstData < 1) throw Error('无法确认数据行');
      for (const row of rows.slice(0, firstData))
        for (const cell of row) cell.header = true;
      const yearColumn = rows
        .slice(0, firstData)
        .flat()
        .find((cell) => /^year$/i.test(cellText(cell)));
      const yearCells = rows
        .slice(firstData)
        .flatMap((row) =>
          row
            .filter(
              (cell) =>
                !yearColumn ||
                (cell.column >= yearColumn.column &&
                  cell.column < yearColumn.column + yearColumn.colSpan),
            )
            .map(cellText),
        )
        .filter((t) => /^20\d\d$/.test(t));
      const years = pay ? [...new Set(yearCells)] : [];
      if (pay && !years.length) throw Error('无法确认薪酬年度');
      const start = pay
        ? before.toLowerCase().lastIndexOf('summary compensation table')
        : Math.max(
            ...[
              'stock ownership information',
              'security ownership',
              'the following table',
              'the table below',
            ].map((s) => before.toLowerCase().lastIndexOf(s)),
          );
      const intro =
        start >= 0
          ? before.slice(start)
          : blocks[index - 1]?.el.name === 'table'
            ? ''
            : (blocks[index - 1]?.text ?? '');
      const asOf = pay
        ? null
        : (new RegExp('as of\\s+(' + date + ')', 'i').exec(intro)?.[1] ?? null);
      const warnings: string[] = [];
      const notes = notesAfter($, blocks, index, warnings);
      if (!pay && !asOf) warnings.push('持股时点请查阅原文');
      const refs = rows
        .flat(1)
        .flatMap((c) =>
          c.parts
            .filter((p) => p.sup)
            .flatMap((p) => p.text.match(/\d+/g) ?? []),
        );
      if (
        !notes.length ||
        refs.some((n) => !notes.some((note) => note.label === '(' + n + ')'))
      )
        warnings.push('附注可能不完整，请核对 SEC 原文');
      const table: ProxyTable = {
        title: pay ? 'Summary Compensation Table' : 'Beneficial Ownership',
        introduction: intro,
        tableIndex: tables.indexOf(el),
        years,
        asOf,
        rows,
        notes,
        warnings,
      };
      return { status: 'READY', table, reason: null };
    } catch (e) {
      return {
        status: 'FAILED',
        table: null,
        reason: e instanceof Error ? e.message : '表格解析失败',
      };
    }
  }
  return { meetingDate, compensation: find(true), ownership: find(false) };
}
