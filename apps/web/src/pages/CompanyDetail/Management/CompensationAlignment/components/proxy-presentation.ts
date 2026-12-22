import type { ProxyCell, ProxyTable } from '@company-research/shared';

const headings = new Map(
  Object.entries({
    name: '姓名',
    'name and principal position': '姓名及主要职务',
    'named executive and principal position': '高管姓名及主要职务',
    'principal position': '主要职务',
    year: '年度',
    'fiscal year': '财年',
    salary: '薪金',
    bonus: '奖金',
    'stock awards': '股票奖励',
    'option awards': '期权奖励',
    'non-equity incentive plan compensation': '非股权激励计划薪酬',
    'change in pension value and nonqualified deferred compensation earnings':
      '养老金价值变动及非合格递延薪酬收益',
    'all other compensation': '其他薪酬',
    total: '合计',
    'total compensation': '薪酬总额',
    'name of beneficial owner': '实益持有人姓名或名称',
    'beneficial ownership': '实益持股',
    'shares beneficially owned': '实益持股数',
    'shares of common stock beneficially owned': '实益持有的普通股数',
    'aggregate number of shares beneficially owned': '实益持股总数',
    'voting shares beneficially owned': '实益持有的有表决权股份',
    'additional underlying shares or stock units': '额外标的股份或股票单位',
    'class a common stock': 'A 类普通股',
    'class b common stock': 'B 类普通股',
    'class c common stock': 'C 类普通股',
    'common stock': '普通股',
    'percent of common stock': '普通股持股比例',
    'percent of common stock outstanding': '占流通在外普通股比例',
    'percent of outstanding shares': '占流通在外股份比例',
    'percent of class': '占该类股份比例',
    'total voting power %': '总投票权占比',
    'total voting power': '总投票权',
    shares: '股数',
    'additional information': '补充说明',
    'executive officers and directors': '高管及董事',
  }),
);

export function cellText(cell: ProxyCell) {
  return cell.parts
    .map((p) => p.text)
    .join('')
    .trim();
}

// Only remove a completely empty row if doing so cannot change any rowspan.
// Empty columns remain in the grid with zero padding to preserve source coordinates.
export function visibleRows(rows: ProxyTable['rows']) {
  let occupiedUntil = 0;
  return rows.filter((row, i) => {
    for (const c of row)
      if (c.rowSpan > 1) occupiedUntil = Math.max(occupiedUntil, i + c.rowSpan);
    return i < occupiedUntil || row.some(cellText);
  });
}

function headingKey(cell: ProxyCell) {
  return cell.parts
    .filter((p) => !p.sup)
    .map((p) => p.text)
    .join('')
    .replace(/\(\d+\)|\((?:US\$|USD|\$)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
type Label = { zh: string; original: string };
// Consecutive fragments must cover exactly the same columns and form a known phrase.
export function headerLabels(rows: ProxyTable['rows']) {
  const labels = new Map<ProxyCell, Label>();
  for (const [i, row] of rows.entries()) {
    for (const cell of row) {
      if (!cell.header || labels.has(cell) || !headingKey(cell)) continue;
      const group = [cell];
      let key = headingKey(cell);
      while (!headings.has(key) && group.at(-1)?.rowSpan === 1) {
        const next = rows[i + group.length]?.find(
          (c) =>
            c.header &&
            c.column === cell.column &&
            c.colSpan === cell.colSpan &&
            c.rowSpan === 1,
        );
        if (!next || !headingKey(next)) break;
        key += ' ' + headingKey(next);
        group.push(next);
      }
      const zh = headings.get(key);
      if (!zh) continue;
      const original = group.map(cellText).join(' ');
      for (const item of group)
        labels.set(item, { zh: item === group.at(-1) ? zh : '', original });
    }
  }
  return labels;
}

const dollarAmount = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/;
const moneyHeadings = new Set([
  'salary',
  'bonus',
  'stock awards',
  'option awards',
  'non-equity incentive plan compensation',
  'all other compensation',
  'total',
  'total compensation',
]);

// A bare "$" does not establish USD. Reject mixed units, footnotes in numbers
// and split currency/amount columns rather than guessing a scale.
export function millionColumns(table: ProxyTable) {
  const result = new Set<number>();
  if (
    table.title !== 'Summary Compensation Table' ||
    /thousands?|millions?|billions?/i.test(table.introduction)
  )
    return result;
  const cells = table.rows.flat();
  for (const h of cells) {
    if (
      !h.header ||
      h.colSpan !== 1 ||
      !moneyHeadings.has(headingKey(h)) ||
      !/\((?:USD|US\$)\)/i.test(cellText(h))
    )
      continue;
    const column = cells.filter(
      (c) =>
        c.column <= h.column && c.column + c.colSpan > h.column && cellText(c),
    );
    const values = column.filter((c) => !c.header);
    if (
      column.some((c) => c !== h && (c.header || c.colSpan !== 1)) ||
      !values.length
    )
      continue;
    if (
      values.every(
        (c) =>
          !c.parts.some((p) => p.sup) &&
          dollarAmount.test(cellText(c)) &&
          Number.isSafeInteger(Number(cellText(c).replaceAll(',', ''))),
      )
    )
      result.add(h.column);
  }
  return result;
}
