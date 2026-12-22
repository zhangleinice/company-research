import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { REPORT_SECTIONS } from '@company-research/shared';
import {
  fetchResearchReport,
  saveResearchReport,
} from '../src/services/api.js';
import { ReportCard } from '../src/pages/CompanyDetail/ResearchReport/index.js';
import {
  initialReportState,
  reportReducer,
} from '../src/pages/CompanyDetail/ResearchReport/hooks/useResearchReport.js';

const cik = '0000000001';
const saved = { content: 'original', updatedAt: '2026-11-28T01:00:00.000Z' };
const blank = { content: '', updatedAt: null };
afterEach(() => mock.restoreAll());
test('all five empty cards show a blank editor; saved plain text is escaped', () => {
  const empty = REPORT_SECTIONS.map((section) =>
    renderToStaticMarkup(
      createElement(ReportCard, { cik, section, initial: blank }),
    ),
  );
  assert.equal(empty.length, 5);
  for (const [i, label] of [
    '商业模式',
    '竞争优势',
    '财务分析',
    '管理层',
    '估值',
  ].entries()) {
    assert.ok(empty[i].includes(label));
    assert.match(empty[i], /<textarea/);
    assert.match(empty[i], /保.*存/);
    assert.doesNotMatch(empty[i], /取消|Markdown/);
  }
  const html = renderToStaticMarkup(
    createElement(ReportCard, {
      cik,
      section: 'valuation',
      initial: {
        ...saved,
        content: '# Hello\n\n**idea** <script>bad()</script>',
      },
    }),
  );
  assert.ok(html.includes('# Hello\n\n**idea** &lt;script&gt;'));
  assert.doesNotMatch(html, /<textarea|<script>/);
  assert.match(html, /编.*辑/);
});
test('separate editors preserve other drafts, failed saves allow retry and cancellation restores the saved entry', () => {
  let a = reportReducer(initialReportState(saved), { type: 'edit' });
  const b = reportReducer(initialReportState(blank), {
    type: 'change',
    content: 'second',
  });
  a = reportReducer(a, { type: 'change', content: 'first' });
  a = reportReducer(a, { type: 'saving' });
  assert.equal(reportReducer(a, { type: 'cancel' }), a);
  assert.equal(reportReducer(a, { type: 'change', content: 'late' }), a);
  a = reportReducer(a, { type: 'failed', message: 'offline' });
  assert.equal(a.draft, 'first');
  assert.equal(a.error, 'offline');
  assert.equal(a.saving, false);
  assert.equal(a.editing, true);
  assert.deepEqual(
    reportReducer(a, { type: 'cancel' }),
    initialReportState(saved),
  );
  const cleared = reportReducer(a, {
    type: 'saved',
    entry: { ...saved, content: '' },
  });
  assert.equal(cleared.editing, true);
  assert.equal(cleared.draft, '');
  assert.equal(b.draft, 'second');
  assert.equal(b.saved.content, '');
  assert.equal(
    reportReducer(b, { type: 'saved', entry: saved }).editing,
    false,
  );
});
test('GET and PUT use CIK-scoped report routes; empty text is sent unchanged', async () => {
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
  await saveResearchReport(
    cik,
    { section: 'management', content: '' },
    controller.signal,
  );
  assert.deepEqual(
    calls.map((x) => x.url),
    [
      `/api/companies/${cik}/research-report`,
      `/api/companies/${cik}/research-report`,
    ],
  );
  assert.equal(calls[1].options?.method, 'PUT');
  assert.equal(calls[1].options?.body, '{"section":"management","content":""}');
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
    saveResearchReport(cik, { section: 'valuation', content: 'keep my draft' }),
    /database unavailable/,
  );
});
