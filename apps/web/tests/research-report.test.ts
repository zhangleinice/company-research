import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ResearchReport } from '@company-research/shared';
import {
  fetchResearchReport,
  saveResearchReport,
} from '../src/services/api.js';
import { ReportMarkdown } from '../src/pages/CompanyDetail/ResearchReport/components/ReportMarkdown.js';
import {
  initialReportState,
  reportReducer,
} from '../src/pages/CompanyDetail/ResearchReport/hooks/useResearchReport.js';

const cik = '0000000001';
const saved: ResearchReport = {
  id: 'report-one',
  companyId: 'company-one',
  content: 'original',
  createdAt: '2026-11-28T00:00:00.000Z',
  updatedAt: '2026-11-28T01:00:00.000Z',
};
afterEach(() => mock.restoreAll());
test('Markdown supports headings, tables, lists, quotes and fenced code without raw HTML execution', () => {
  const html = renderToStaticMarkup(
    createElement(ReportMarkdown, {
      content:
        '# Thesis\n\nParagraph **bold**\n\n- one\n- two\n\n> quote\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconst a = 1;\n```\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[unsafe](javascript:alert%281%29)',
    }),
  );
  for (const element of [
    '<h1>',
    '<p>',
    '<ul>',
    '<blockquote>',
    '<table>',
    '<pre>',
    '<code',
  ])
    assert.ok(html.includes(element));
  assert.doesNotMatch(html, /<script|<img|onerror|href="javascript:/);
});
test('draft, cancel, failure and empty saves keep saved and unsaved content separate', () => {
  let state = reportReducer(initialReportState(cik), {
    cik,
    type: 'loaded',
    report: saved,
  });
  assert.equal(state.editing, false);
  state = reportReducer(state, { cik, type: 'edit' });
  state = reportReducer(state, { cik, type: 'change', content: 'unsaved' });
  state = reportReducer(state, { cik, type: 'saving' });
  const duringSave = reportReducer(state, {
    cik,
    type: 'change',
    content: 'late edit',
  });
  assert.equal(duringSave.draft, 'unsaved');
  state = reportReducer(state, { cik, type: 'failed', message: 'offline' });
  assert.equal(state.draft, 'unsaved');
  assert.equal(state.editing, true);
  assert.equal(state.saving, false);
  assert.equal(state.report?.content, 'original');
  state = reportReducer(state, { cik, type: 'cancel' });
  assert.equal(state.draft, 'original');
  assert.equal(state.editing, false);
  state = reportReducer(state, { cik, type: 'edit' });
  state = reportReducer(state, { cik, type: 'change', content: '' });
  state = reportReducer(state, {
    cik,
    type: 'saved',
    report: { ...saved, content: '' },
  });
  assert.equal(state.editing, false);
  assert.equal(state.report?.content, '');
  assert.ok(state.report?.updatedAt);
});
test('new reports have no template and another company’s late response cannot overwrite the editor', () => {
  const initial = initialReportState(cik);
  assert.equal(initial.draft, '');
  assert.equal(initial.report, null);
  const state = reportReducer(initial, { cik, type: 'loaded', report: null });
  assert.equal(state.loading, false);
  assert.equal(
    reportReducer(state, { cik: '0000000002', type: 'saved', report: saved }),
    state,
  );
  assert.equal(
    reportReducer(state, {
      cik: '0000000002',
      type: 'failed',
      message: 'late failure',
    }),
    state,
  );
});
test('GET and PUT use CIK-scoped report routes; empty Markdown is sent unchanged', async () => {
  const calls: Array<{ url: string; options?: RequestInit }> = [];
  mock.method(
    globalThis,
    'fetch',
    async (url: string, options?: RequestInit) => {
      calls.push({ url, options });
      return new Response(
        JSON.stringify({ cik, companyId: 'company-one', report: saved }),
      );
    },
  );
  await fetchResearchReport(cik);
  const controller = new AbortController();
  await saveResearchReport(cik, { content: '' }, controller.signal);
  assert.deepEqual(
    calls.map((x) => x.url),
    [
      `/api/companies/${cik}/research-report`,
      `/api/companies/${cik}/research-report`,
    ],
  );
  assert.equal(calls[1].options?.method, 'PUT');
  assert.equal(calls[1].options?.body, '{"content":""}');
  assert.equal(calls[1].options?.signal, controller.signal);
});
test('save request errors propagate without inventing a saved report', async () => {
  mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(JSON.stringify({ message: 'database unavailable' }), {
        status: 503,
      }),
  );
  await assert.rejects(
    saveResearchReport(cik, { content: 'keep my draft' }),
    /database unavailable/,
  );
});
