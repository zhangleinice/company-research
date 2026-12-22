import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProxyCell, ProxyTable } from '@company-research/shared';
import { ProxyDisclosureTable } from '../src/pages/CompanyDetail/Management/CompensationAlignment/components/ProxyDisclosureTable.js';
import {
  visibleRows,
  millionColumns,
} from '../src/pages/CompanyDetail/Management/CompensationAlignment/components/proxy-presentation.js';

function cell(column: number, text: string, header = false): ProxyCell {
  return { column, header, colSpan: 1, rowSpan: 1, parts: [{ text }] };
}
function table(rows: ProxyCell[][]): ProxyTable {
  return {
    title: 'Summary Compensation Table',
    years: ['2025'],
    asOf: null,
    introduction: '',
    tableIndex: 0,
    rows,
    notes: [],
    warnings: [],
  };
}
const render = (table: ProxyTable) =>
  renderToStaticMarkup(createElement(ProxyDisclosureTable, { table }));

test('scope stays in collapsed notes even without numbered footnotes', () => {
  const input = table([[cell(0, '2025')]]);
  input.introduction = 'Unless otherwise indicated, includes directors.';
  const html = render(input);
  assert.ok(html.indexOf('</table>') < html.indexOf('<details>'));
  assert.match(html, /<details>.*Unless otherwise indicated.*<\/details>/);
  assert.equal(html.split(input.introduction).length, 2);
  input.introduction = input.title;
  assert.doesNotMatch(render(input), /<details/);
});

test('split titles translate only on matching spans, preserving original labels, footnotes and unknown columns', () => {
  const stock = { ...cell(1, 'Stock', true), colSpan: 2 };
  const awards = { ...cell(1, 'Awards', true), colSpan: 2 };
  awards.parts.push({ text: '(1)', sup: true });
  const input = table([
    [stock],
    [awards, cell(3, 'Custom Bonus Plan', true)],
    [
      cell(0, 'Ada Lee\nChief Executive Officer'),
      cell(1, '$'),
      cell(2, '2,000,000'),
    ],
  ]);
  input.notes.push({ label: '(1)', text: 'Original note', sourceBlock: 1 });
  const snapshot = structuredClone(input);
  const html = render(input);
  assert.match(html, /股票奖励<sup>\(1\)<\/sup>/);
  assert.match(html, /Stock Awards\(1\)/);
  assert.match(html, /Custom Bonus Plan/);
  assert.match(html, /<strong>Ada Lee<\/strong>/);
  assert.match(html, /<details><summary[^>]*>原表附注/);
  assert.match(html, /Original note/);
  assert.deepEqual(input, snapshot);
  awards.colSpan = 1;
  assert.doesNotMatch(render(input), /股票奖励/);
});
test('scale only a fully identified USD column and keep original values available', () => {
  const input = table([
    [cell(0, 'Name', true), cell(1, 'Salary (USD)', true)],
    [cell(0, 'A'), cell(1, '1,234,567')],
    [cell(0, 'B'), cell(1, '0')],
  ]);
  const html = render(input);
  for (const expected of ['百万美元', '1.234567', '1,234,567 USD', '0.00'])
    assert.ok(html.includes(expected), expected);
  for (const other of ['N/A', '—', '8%', '*', '1.25', '1,000(1)']) {
    input.rows[2][1] = cell(1, other);
    assert.equal(millionColumns(input).size, 0);
    assert.match(render(input), /1,234,567/);
  }
  input.rows[2][1] = cell(1, '100');
  input.rows[0][1] = cell(1, 'Salary ($)', true);
  assert.equal(millionColumns(input).size, 0);
  input.rows[0][1] = cell(1, 'Total (USD)', true);
  input.title = 'Beneficial Ownership';
  assert.equal(millionColumns(input).size, 0);
});
test('ownership classes, voting rights and rowspans survive layout cleanup', () => {
  const rows = [
    [cell(0, '  ')],
    [
      { ...cell(0, 'Total Voting Power(1) %', true), rowSpan: 2 },
      cell(1, 'Class A Common Stock', true),
    ],
    [cell(1, '')],
    [cell(0, '27.4'), cell(1, '389,051,160')],
    [cell(0, '*'), cell(1, '—')],
  ];
  assert.deepEqual(visibleRows(rows), rows.slice(1));
  const html = render({ ...table(rows), title: 'Beneficial Ownership' });
  for (const part of [
    '总投票权占比',
    'A 类普通股',
    '27.4',
    '389,051,160',
    '*',
    '—',
  ])
    assert.ok(html.includes(part), part);
  assert.match(html, /rowspan="2"/i);
  assert.doesNotMatch(html, /百万美元/);
});
