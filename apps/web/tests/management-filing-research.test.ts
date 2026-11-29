import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  QuarterlyRisks,
  MaterialEventsWindow,
} from '@company-research/shared';
import { QuarterlyRiskContent } from '../src/pages/CompanyDetail/Management/Risks/index.js';
import {
  Findings,
  Block,
  Status,
} from '../src/pages/CompanyDetail/Management/components/FilingResearch.js';
import { MaterialEvents } from '../src/pages/CompanyDetail/Management/MaterialEvents/index.js';
import { ManagementAnalysis } from '../src/pages/CompanyDetail/Management/index.js';
import {
  fetchAnnualResearch,
  fetchQuarterlyResearch,
  fetchMaterialEvents,
} from '../src/services/api.js';
const render = (element: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(element);
test('Management retains all four secondary tabs and defaults to the complete capital allocation composition', () => {
  const html = render(
    createElement(ManagementAnalysis, { detail: { annual: [] } }),
  );
  for (const s of [
    '资本配置',
    '经营分析',
    '风险分析',
    '重大事项',
    'data-analysis-module="dividends"',
    'data-analysis-module="financing"',
  ])
    assert.ok(html.includes(s), s);
});
test('risk disclosure and individual change statuses remain distinct and safe', () => {
  for (const [state, label] of [
    ['noMaterialChanges', '明确无重大变化'],
    ['referenceOnly', '仅引用年报'],
    ['notDisclosed', '确认未披露'],
  ] as const) {
    const html = render(
      createElement(QuarterlyRiskContent, {
        risks: { disclosure: state, statement: null, findings: [] },
      }),
    );
    assert.ok(html.includes(label));
    assert.ok(!html.includes('明确新增'));
  }
  const risks: QuarterlyRisks = {
    disclosure: 'disclosed',
    sectionChange: 'materialChanges',
    statement: null,
    findings: [
      {
        kind: 'expectation',
        text: '需求可能受到影响',
        change: 'unspecified',
        riskType: '市场风险',
        impact: null,
        evidence: [],
      },
    ],
  };
  const html = render(createElement(QuarterlyRiskContent, { risks }));
  assert.ok(html.includes('变化未明确'));
  assert.ok(!html.includes('明确新增'));
  assert.ok(html.includes('不表示风险已经发生'));
});
test('period and factual labels preserve mixed and YTD distinctions; invalid blocks do not pretend empty valid results', () => {
  const html = render(
    createElement(Findings, {
      items: [
        {
          kind: 'plan',
          text: '经营计划',
          period: {
            basis: 'mixed',
            label: '单季度及累计',
            startDate: null,
            endDate: null,
            components: [
              {
                basis: 'yearToDate',
                startDate: '2026-01-01',
                endDate: '2026-09-30',
                label: '累计',
                text: '九个月',
              },
            ],
          },
          evidence: [],
        },
      ],
    }),
  );
  for (const s of ['混合期间', 'YTD累计', '管理层计划', '九个月'])
    assert.ok(html.includes(s));
  const bad = render(
    createElement(Block, {
      title: 'Outlook',
      block: { status: 'INVALID', errors: ['引用失败'] },
      children: createElement('p', null, '不得泄漏草稿'),
    }),
  );
  assert.ok(bad.includes('引用失败'));
  assert.ok(!bad.includes('不得泄漏草稿'));
  assert.ok(
    render(createElement(Status, { status: 'NOT_GENERATED' })).includes(
      '尚未生成',
    ),
  );
});
test('empty event cache is not represented as no material events; evidence stays in data without rendering', () => {
  const window = {
    annualBaseline: null,
    coverage: 'INCOMPLETE',
    checkedAt: null,
    diagnostics: ['缓存不完整'],
    amendments: 'NOT_MERGED',
    filings: [],
    events: [],
  } as MaterialEventsWindow;
  const html = render(
    createElement(MaterialEvents, {
      data: { data: window, error: '', loading: false },
    }),
  );
  assert.ok(html.includes('未生成或失败不代表没有重大事项'));
  assert.ok(html.includes('覆盖不足'));
  const findings = [
    {
      kind: 'fact' as const,
      text: '保留经营分析内容',
      evidence: [
        { paragraphId: 'hidden-evidence-id', quote: 'hidden-evidence-quote' },
      ],
    },
  ];
  const before = structuredClone(findings);
  const content = render(createElement(Findings, { items: findings }));
  assert.ok(content.includes('保留经营分析内容'));
  for (const hidden of [
    'hidden-evidence-id',
    'hidden-evidence-quote',
    '原文证据',
    'Evidence',
  ])
    assert.ok(!content.includes(hidden));
  assert.deepEqual(findings, before);
});
test('all filing research clients use only GET cache endpoints', async () => {
  const original = globalThis.fetch;
  const requests: { url: string; method: string }[] = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init?.method ?? 'GET' });
    return new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    await fetchAnnualResearch('0001652044');
    await fetchQuarterlyResearch('0001652044');
    await fetchMaterialEvents('0001652044');
    assert.deepEqual(
      requests.map((r) => r.method),
      ['GET', 'GET', 'GET'],
    );
    assert.ok(requests[0].url.endsWith('/annual-research'));
    assert.ok(requests[1].url.endsWith('/quarterly-research'));
    assert.ok(requests[2].url.endsWith('/material-events'));
  } finally {
    globalThis.fetch = original;
  }
});

test('live cache reads coalesce StrictMode replay and cancel on final unsubscribe, with company/revision isolation', async () => {
  const { acquireRead } =
    await import('../src/pages/CompanyDetail/Management/hooks/read-request.js');
  const signals: AbortSignal[] = [];
  let calls = 0;
  const reader = async (_cik: string, signal: AbortSignal) => {
    signals.push(signal);
    calls++;
    return { ok: true };
  };
  const first = acquireRead(reader, '0000000001', 0);
  first.release();
  const replay = acquireRead(reader, '0000000001', 0);
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(signals[0].aborted, false);
  assert.deepEqual(await replay.promise, { ok: true });
  const secondCompany = acquireRead(reader, '0000000002', 0),
    revision = acquireRead(reader, '0000000001', 1);
  assert.equal(calls, 3);
  replay.release();
  secondCompany.release();
  revision.release();
  await Promise.resolve();
  assert.ok(signals.every((s) => s.aborted));
});
