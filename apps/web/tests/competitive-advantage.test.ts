import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  EnterpriseQuality,
  FinancialPeriod,
} from '@company-research/shared';
import { CompetitiveAdvantage } from '../src/pages/CompanyDetail/CompetitiveAdvantage/index.js';
import {
  annualView,
  statistics,
} from '../src/pages/CompanyDetail/CompetitiveAdvantage/Profitability/annual-view.js';

const period = (year: number, overrides: Partial<FinancialPeriod> = {}) =>
  ({
    fiscalYear: year,
    fiscalQuarter: null,
    periodStart: year + '-01-01',
    periodEnd: year + '-12-31',
    currency: 'USD',
    fcf: 1000000,
    fcfMargin: 12.5,
    grossMargin: 42,
    netMargin: 18,
    roe: 10,
    roa: 9,
    ...overrides,
  }) as FinancialPeriod;
const detail = {
  ticker: 'TEST',
  cik: '0000000001',
  annual: Array.from({ length: 11 }, (_, i) => period(2015 + i)),
};
const result = {
  fiscalYear: 2025,
  periodStart: '2025-01-01',
  periodEnd: '2025-12-31',
  currency: 'USD',
  status: 'READY',
  roic: 0.125,
  missingReasons: [],
  incomeInputs: { cik: detail.cik },
};
const quality = (results: unknown[]) =>
  ({
    ticker: detail.ticker,
    cik: detail.cik,
    annualRoic: { results, missingReasons: [] },
  }) as unknown as EnterpriseQuality;

test('matches annual ROIC by company and exact period, converts decimal once and masks unsupported ROA', () => {
  const data = {
    ...detail,
    annual: [...detail.annual, period(2026, { fiscalQuarter: 4 })],
  };
  const rows = annualView(
    data,
    quality([{ ...result, periodStart: '2025-01-02' }, result]),
  );
  assert.equal(rows.length, 10);
  assert.equal(rows[9].fiscalYear, 2016);
  assert.equal(rows[0].roic, 12.5);
  assert.equal(rows[0].fcfMargin, 12.5);
  assert.equal(rows[0].roa, null);
  assert.equal(detail.annual[10].roa, 9);
  assert.equal(
    annualView(
      { ...detail, annual: [period(2025, { roaScope: 'matched' })] },
      null,
    )[0].roa,
    9,
  );
  for (const results of [
    [result, result],
    [{ ...result, currency: 'EUR' }],
    [{ ...result, status: 'INVALID_INPUT' }],
    [{ ...result, periodStart: '2025-01-02' }],
    [{ ...result, incomeInputs: { cik: 'other' } }],
  ]) {
    assert.equal(annualView(detail, quality(results))[0].roic, null);
  }
  assert.equal(
    annualView({ ...detail, cik: 'other' }, quality([result]))[0].roic,
    null,
  );
  assert.equal(
    annualView(detail, quality([{ ...result, roic: 0.2 }]))[0].roic,
    20,
  );
});
test('averages only valid samples including zero, preserves latest gap and actual history', () => {
  const rows = annualView(
    {
      ...detail,
      annual: [0, -3, 6, null].map((fcf, i) => period(2020 + i, { fcf })),
    },
    null,
  );
  assert.equal(rows[0].fcf, null);
  assert.deepEqual(statistics(rows, 'fcf'), {
    mean: 1,
    count: 3,
    periods: 'FY2020、FY2021、FY2022',
  });
  assert.equal(statistics(rows, 'roic').mean, null);
  assert.equal(rows[0].roaReason, '利润与总资产范围待核实');
});
test('four annual plots, negative and zero FCF, missing years, no fabricated ROIC or interactive research tools', () => {
  const annual = [
    period(2020, { fcf: -2500000 }),
    period(2021, { fcf: null, fcfMargin: null }),
    period(2022, { fcf: 0 }),
    period(2025),
  ];
  const render = (data: EnterpriseQuality | null) =>
    renderToStaticMarkup(
      createElement(CompetitiveAdvantage, {
        detail: { ...detail, annual },
        quality: { data, error: '', loading: false },
      }),
    );
  const html = render(quality([]));
  assert.equal((html.match(/class="analysis-chart"/g) ?? []).length, 4);
  for (const title of [
    '盈利能力',
    '利润来源',
    '行业竞争结构',
    '竞争优势持续时间',
    'ROIC 暂无可用数据',
    'FY2025',
    '有效样本',
    '历史平均',
    '-2.5 百万美元',
  ])
    assert.ok(html.includes(title), title);
  assert.doesNotMatch(
    html,
    /历史明细|ant-collapse|textarea|ant-segmented|NaN|Infinity/,
  );
  const svg: string[] = html.match(/<svg viewBox="0 0 [^]*?<\/svg>/g) ?? [];
  assert.equal((svg[0].match(/<rect /g) ?? []).length, 2);
  assert.doesNotMatch(svg[1], /stroke-width="2"/);
  assert.equal((svg[1].match(/<circle /g) ?? []).length, 3);
  assert.match(render(quality([result])), /ROIC: 12.50%/);
});

test('unmatched currencies and legacy scope flags cannot contribute to a mean', () => {
  const annual = [
    period(2025, { currency: 'EUR', roaScope: 'matched' }),
    period(2024, { roaScope: 'unconfirmed' }),
  ];
  const rows = annualView({ ...detail, annual }, null);
  assert.equal(statistics(rows, 'roa').count, 0);
  assert.equal(statistics(rows, 'fcfMargin').count, 1);
  assert.equal(rows[0].fcf, null);
  const html = renderToStaticMarkup(
    createElement(CompetitiveAdvantage, {
      detail: { ...detail, annual: [] },
      quality: { data: null, error: '', loading: false },
    }),
  );
  assert.match(html, /ROIC 暂无可用数据/);
  assert.match(html, /竞争优势持续时间/);
});

test('ROA references carry the note on each applicable point, latest value and mixed mean only', () => {
  const reference = period(2024, { roaScope: 'parent_reference', roa: -2 });
  const matched = period(2025, { roaScope: 'matched', roa: 8 });
  const missing = period(2023, { roaScope: 'unconfirmed', roa: 100 });
  const render = (annual: FinancialPeriod[]) =>
    renderToStaticMarkup(
      createElement(CompetitiveAdvantage, {
        detail: { ...detail, annual },
        quality: { data: null, error: '', loading: false },
      }),
    );
  const view = annualView(
    { ...detail, annual: [reference, matched, missing] },
    null,
  );
  assert.deepEqual(statistics(view, 'roa'), {
    count: 2,
    mean: 3,
    periods: 'FY2024、FY2025',
  });
  const html = render([reference, matched, missing]);
  assert.match(
    html,
    /ROA: -2.00% · 采用归母净利润计算，可能与严格合并口径存在差异。/,
  );
  assert.match(html, /ROA: 8.00%<\/title>/);
  assert.match(html, /3.00 历史平均值包含参考口径。/);
  assert.doesNotMatch(html, /8.00 采用归母/);
  assert.match(render([reference]), /-2.00 采用归母净利润计算/);
  assert.doesNotMatch(
    render([matched, missing]),
    /历史平均值包含参考口径|采用归母净利润计算/,
  );
});
