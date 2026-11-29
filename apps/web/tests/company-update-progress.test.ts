import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  CompanyUpdateState,
  ResearchUpdateJob,
} from '@company-research/shared';
import { CompanyUpdateProgressView } from '../src/pages/CompanyDetail/components/CompanyUpdateProgressView.js';
test('incremental progress distinguishes reusable, pending and blocked research without generation controls', () => {
  const update: CompanyUpdateState = {
    status: 'GENERATING',
    updatedAt: null,
    error: null,
    progress: {
      mode: 'FULL',
      orchestrationVersion: 'filing-incremental-v1',
      stages: {
        financials: { status: 'SUCCESS' },
        filing: { status: 'SUCCESS' },
        business: { status: 'SUCCESS' },
        management: { status: 'RUNNING' },
      },
      research: [
        'REUSED',
        'SKIPPED',
        'SUCCESS',
        'PENDING',
        'RUNNING',
        'BLOCKED',
        'FAILED',
      ].map((status, i) => ({
        kind: 'quarterlyResearch',
        accessionNumber: String(i),
        reportDate: null,
        status: status as ResearchUpdateJob['status'],
        reason: null,
      })),
    },
  };
  const html = renderToStaticMarkup(
    createElement(CompanyUpdateProgressView, { update, updating: true }),
  );
  const text = html.replace(/<[^>]*>/g, '').replace(/\s+/g, '');
  assert.ok(text.includes('已完成3/7，待生成2，待处理2'));
  assert.ok(text.includes('检查申报及研究缓存'));
  assert.ok(text.includes('生成缺失研究'));
  assert.ok(!html.includes('<button'));
  update.status = 'PARTIAL';
  const partial = renderToStaticMarkup(
    createElement(CompanyUpdateProgressView, { update, updating: false }),
  );
  assert.ok(partial.includes('更新未全部完成，已有有效数据保留'));
  update.status = 'READY';
  assert.equal(
    renderToStaticMarkup(
      createElement(CompanyUpdateProgressView, { update, updating: false }),
    ),
    '',
  );
  update.status = 'FAILED';
  assert.ok(
    renderToStaticMarkup(
      createElement(CompanyUpdateProgressView, { update, updating: false }),
    ).includes('更新未全部完成'),
  );
  assert.equal(
    renderToStaticMarkup(
      createElement(CompanyUpdateProgressView, {
        update: null,
        updating: false,
      }),
    ),
    '',
  );
});
