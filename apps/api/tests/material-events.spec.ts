import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import type { AiSummary } from '@prisma/client';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { SecClient } from '../src/modules/sec/sec.client';
import { SecFilingsService } from '../src/modules/sec/sec-filings.service';
import { CurrentReportsService } from '../src/modules/sec/current-reports.service';
import {
  parseCurrentReport,
  selectCurrentReport,
  validateCurrentReportHeader,
  validateCurrentReportIndex,
} from '../src/modules/sec/current-report-parser';
import { referenceFromSource } from '../src/modules/sec/filing-identity';
import {
  materialEventsInput,
  planMaterialEvents,
} from '../src/modules/ai-research/material-events-input';
import { validateMaterialBatch } from '../src/modules/ai-research/material-events-schema';
import { MaterialEventsService } from '../src/modules/ai-research/material-events.service';
import { MaterialEventsModel } from '../src/modules/ai-research/material-events-model';
import { MaterialEventsController } from '../src/modules/ai-research/material-events.controller';
jest.mock('ai', () => ({
  generateText: jest.fn(),
  Output: { json: () => ({}) },
  APICallError: { isInstance: () => false },
}));
jest.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: () => ({ chatModel: () => ({}) }),
}));
const dir = join(__dirname, 'fixtures/material-events'),
  fixture = (name: string) => readFileSync(join(dir, name), 'utf8'),
  html = fixture('multi-item.html');
const ref = {
  ...referenceFromSource(
    {
      accessionNumber: '0000123456-26-000001',
      reportDate: '2026-11-01',
      filingDate: '2026-11-02',
      sourceUrl:
        'https://www.sec.gov/Archives/edgar/data/123456/000012345626000001/report.htm',
    },
    '8-K',
  ),
  items: ['1.01', '2.03', '9.01'],
};
const provider = 'https://offline.example/v1',
  identity = { model: 'offline-model', provider },
  profile = {
    ...identity,
    contextWindow: 2000000,
    maxInputTokens: 1500000,
    maxOutputTokens: 128000,
    byteFallbackTokenizer: true,
    source: 'Offline fixture, no provider claim',
  };
const config = (extra: Record<string, string> = {}) =>
  new ConfigService({
    ROUTER_API_KEY: 'offline-test-not-real',
    ROUTER_BASE_URL: provider,
    AI_MODEL: identity.model,
    AI_MODEL_LIMITS_JSON: JSON.stringify(profile),
    ...extra,
  });
function environment(root: string) {
  const filingRows = new Map(),
    summaries = new Map<string, AiSummary>(),
    tasks = new Map<string, Record<string, unknown>>();
  const key = (w: unknown) => JSON.stringify(w);
  const client = {
    getText: jest.fn(async (url: string) => {
      if (url === ref.sourceUrl) return html;
      if (url.endsWith('/agreement.htm')) return fixture('agreement.htm');
      throw Error('Unprovided fixture ' + url);
    }),
    getJson: jest.fn(),
  };
  const db = {
    company: { findUniqueOrThrow: jest.fn(async () => ({ cik: ref.cik })) },
    aiFiling: {
      findUnique: jest.fn(
        async ({ where }) => filingRows.get(key(where)) ?? null,
      ),
      findUniqueOrThrow: jest.fn(async ({ where }) => {
        const r = filingRows.get(key(where));
        if (!r) throw Error('missing parsed');
        return r;
      }),
      upsert: jest.fn(async ({ where, create, update }) => {
        const v = filingRows.has(key(where)) ? update : create;
        const row = {
          id: 'filing-' + filingRows.size,
          ...JSON.parse(JSON.stringify(v)),
        };
        filingRows.set(key(where), row);
        return row;
      }),
    },
    aiSummary: {
      findFirst: jest.fn(
        async ({ where }) =>
          [...summaries.values()].find((r) =>
            Object.entries(where).every(
              ([k, v]) => r[k as keyof AiSummary] === v,
            ),
          ) ?? null,
      ),
      findUnique: jest.fn(
        async ({ where }) => summaries.get(key(where)) ?? null,
      ),
      findMany: jest.fn(async () => [...summaries.values()]),
      upsert: jest.fn(async ({ where, create, update }) => {
        const old = summaries.get(key(where));
        const row = {
          id: old?.id ?? 'summary-' + summaries.size,
          createdAt: old?.createdAt ?? new Date(),
          updatedAt: new Date(),
          ...old,
          ...(old ? update : create),
        } as AiSummary;
        summaries.set(key(where), structuredClone(row));
        return row;
      }),
    },
    aiTask: {
      upsert: jest.fn(async ({ where, create }) => {
        if (!tasks.has(where.id))
          tasks.set(where.id, { ...create, progress: {} });
        return tasks.get(where.id);
      }),
      findUnique: jest.fn(async ({ where }) => tasks.get(where.id) ?? null),
      updateMany: jest.fn(async ({ where, data }) => {
        const t = tasks.get(where.id);
        if (
          !t ||
          (where.token && t.token !== where.token) ||
          (where.status && t.status !== where.status) ||
          (where.leaseUntil?.gt &&
            Number(t.leaseUntil) <= Number(where.leaseUntil.gt)) ||
          (where.leaseUntil?.lte &&
            Number(t.leaseUntil) > Number(where.leaseUntil.lte))
        )
          return { count: 0 };
        Object.assign(t, data, { updatedAt: new Date() });
        return { count: 1 };
      }),
    },
    $transaction: jest.fn(),
  };
  db.$transaction.mockImplementation(
    async (work: (tx: typeof db) => Promise<unknown>) => {
      const a = structuredClone(summaries),
        b = structuredClone(tasks);
      try {
        return await work(db);
      } catch (e) {
        summaries.clear();
        tasks.clear();
        for (const [k, v] of a) summaries.set(k, v);
        for (const [k, v] of b) tasks.set(k, v);
        throw e;
      }
    },
  );
  const files = new SecFilingsService(
    client as unknown as SecClient,
    db as unknown as PrismaService,
    new ConfigService({ SEC_FILINGS_DIR: root }),
  );
  let discovery = {
    annual: { ...ref, formType: '10-K', reportDate: '2025-12-31' },
    events: [ref],
    filings: [ref],
    coverage: 'COMPLETE',
    checkedAt: '2026-11-28',
    diagnostics: [],
  };
  jest
    .spyOn(files, 'discover')
    .mockImplementation(async () => discovery as never);
  jest
    .spyOn(files, 'cachedDiscovery')
    .mockImplementation(async () => discovery as never);
  const reports = new CurrentReportsService(
      files,
      db as unknown as PrismaService,
    ),
    model = new MaterialEventsModel(config());
  const prepareLegacy = reports.prepare.bind(reports);
  jest
    .spyOn(reports, 'prepare')
    .mockImplementation((f) => prepareLegacy(f, 'legacy-v1'));
  const service = new MaterialEventsService(
    db as unknown as PrismaService,
    files,
    reports,
    model,
  );
  return {
    files,
    client,
    db,
    reports,
    model,
    service,
    filingRows,
    summaries,
    tasks,
    setDiscovery: (v: typeof discovery) => {
      discovery = v;
    },
  };
}
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'material-events-'));
  jest.mocked(generateText).mockReset();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const response = (value: unknown, finishReason = 'stop') => ({
  output: value,
  finishReason,
  usage: { inputTokens: 100, outputTokens: 200, totalTokens: 300 },
  response: { id: 'offline', modelId: identity.model },
});
function answer(input: ReturnType<typeof materialEventsInput>) {
  const signed = input.paragraphs.find((p) =>
      p.text.includes('Example entered into'),
    )!,
    debt = input.paragraphs.find((p) => p.text.includes('Example issued'))!;
  const event = (
    p: typeof signed,
    type: string,
    status: string,
    amount: string,
    title: string,
  ) => ({
    eventType: type,
    title,
    summary: title,
    nature: 'fact',
    eventDate: {
      value: '2026-11-01',
      precision: 'day',
      description: '原文明确事件发生日期',
      evidence: [{ paragraphId: p.id, quote: p.text }],
    },
    parties: ['Example'],
    financialTerms: [
      {
        amount,
        currency: 'USD',
        description:
          type === 'financing' ? '票息5.25%，2031年到期' : '现金收购对价',
        evidence: [{ paragraphId: p.id, quote: p.text }],
      },
    ],
    purpose: null,
    status,
    conditions: type === 'acquisition' ? ['交割须满足惯常条件'] : [],
    evidence: [{ paragraphId: p.id, quote: p.text }],
  });
  return {
    events: [
      event(
        signed,
        'acquisition',
        'signed',
        'US$30 million',
        '公司签署收购协议，尚未完成交割。',
      ),
      event(
        debt,
        'financing',
        'completed',
        'US$20 million',
        '公司发行票据融资。',
      ),
    ],
    noEventsReason: null,
    noEventsEvidence: [],
  };
}
describe('8-K discovery, identity, body and referenced exhibits', () => {
  it.each([
    [['1.01'], 'RELEVANT'],
    [['2.02', '9.01'], 'SKIPPED_EARNINGS'],
    [['9.01'], 'EXHIBITS_ONLY'],
    [['7.01'], 'BODY_REVIEW'],
    [null, 'UNKNOWN'],
    [[], 'UNKNOWN'],
    [['5.07'], 'BODY_REVIEW'],
  ])('classifies %j without guessing materiality', (items, expected) =>
    expect(selectCurrentReport(items as string[] | null)).toBe(expected),
  );
  it('parses multiple Items, excludes TOC/signatures, keeps table meaning and extracts only referenced attachments', async () => {
    const e = environment(root),
      source = await e.reports.prepare(ref);
    expect(source.parsed.sections.map((s) => s.item)).toEqual([
      '1.01',
      '2.03',
      '9.01',
    ]);
    expect(source.coverage.status).toBe('COMPLETE');
    expect(source.paragraphs.some((p) => p.id.startsWith('Exhibit 10.1'))).toBe(
      true,
    );
    expect(
      source.paragraphs.some(
        (p) => p.text.includes('Cash consideration') && p.text.includes('|'),
      ),
    ).toBe(true);
    expect(
      source.paragraphs.some((p) => p.text.includes('Signed on November 2')),
    ).toBe(false);
    expect(e.client.getText.mock.calls.map((c) => c[0])).toEqual([
      ref.sourceUrl,
      new URL('agreement.htm', ref.sourceUrl).href,
    ]);
    const before = e.client.getText.mock.calls.length;
    expect(await e.reports.cached(ref)).toEqual(source);
    expect(e.client.getText).toHaveBeenCalledTimes(before);
    expect(
      await e.reports.cached({
        ...ref,
        accessionNumber: '0000123456-26-000002',
        sourceUrl: ref.sourceUrl.replace('26000001', '26000002'),
      }),
    ).toBeNull();
  });
  it('handles split titles, inline prose and repeated bare headings without truncating continuation', () => {
    const x =
      '<html><body><p>Item 1.01</p><p>Entry into a Material Definitive Agreement</p><p>Original disclosure.</p><p>Item 1.01</p><p>Continuation of actual contract terms.</p><p>Item 8.01. Other Events. The company announced another event.</p><p>SIGNATURES</p></body></html>';
    const parsed = parseCurrentReport(x);
    expect(
      parsed.sections[0].paragraphs.map((p) => p.text).join(' '),
    ).toContain('Continuation of actual contract terms.');
    expect(parsed.sections[1].paragraphs[0].text).toBe(
      'The company announced another event.',
    );
    expect(
      parseCurrentReport('<body>FORM 8-K <p>SIGNATURES</p></body>').status,
    ).toBe('PARSE_FAILED');
  });
  it('parses the real GOOGL 2026-11-24 8-K date transformation, exhibit ranges and interest-bearing titles', () => {
    const body = fixture('googl-20261124-8k.htm');
    const realRef = {
      ...ref,
      cik: '0001652044',
      accessionNumber: '0001193125-26-475973',
      reportDate: '2026-11-24',
      filingDate: '2026-11-24',
      primaryDocument: 'd91615d8k.htm',
      sourceUrl:
        'https://www.sec.gov/Archives/edgar/data/1652044/000119312526475973/d91615d8k.htm',
    };
    expect(validateCurrentReportHeader(body, realRef).reportedPeriod).toBe(
      '2026-11-24',
    );
    expect(() =>
      validateCurrentReportHeader(
        body.replaceAll('November 24, 2026', 'November 31, 2026'),
        realRef,
      ),
    ).toThrow('冲突');
    expect(() =>
      validateCurrentReportHeader(
        body.replace(
          'http://www.xbrl.org/inlineXBRL/transformation/2020-02-12',
          'https://untrusted.example',
        ),
        realRef,
      ),
    ).toThrow('冲突');
    const parsed = parseCurrentReport(body);
    expect(parsed.sections.map((s) => s.item)).toEqual(['8.01', '9.01']);
    expect(parsed.sections[0].paragraphs).toHaveLength(4);
    expect(parsed.references.map((r) => r.exhibit)).toEqual([
      '4.1',
      '4.2',
      '4.3',
      '4.4',
      '4.5',
    ]);
    expect(parsed.references[0].incorporated).toBe(true);
    expect(parsed.references.slice(1).map((r) => r.url)).toEqual([
      'd91615dex42.htm',
      'd91615dex43.htm',
      'd91615dex44.htm',
      'd91615dex45.htm',
    ]);
  });
  it.each([true, false])(
    'fetches explicitly incorporated same-company SEC HTML only, rejecting unrelated references (%s)',
    async (sameCompany) => {
      const e = environment(root);
      const url = `http://www.sec.gov/Archives/edgar/data/${sameCompany ? '123456' : '123457'}/000012345625000001/agreement.htm`;
      const body = html
        .replace('href="agreement.htm"', `href="${url}"`)
        .replace(
          'Acquisition Agreement</a>',
          'Acquisition Agreement incorporated by reference</a>',
        );
      e.client.getText.mockImplementation(async (u) =>
        u === ref.sourceUrl ? body : fixture('agreement.htm'),
      );
      const source = await e.reports.prepare(ref);
      expect(source.coverage.status).toBe(
        sameCompany ? 'COMPLETE' : 'INCOMPLETE',
      );
      expect(source.attachments[0].incorporated).toBe(true);
      if (sameCompany) {
        expect(source.attachments[0].url).toBe(url.replace('http:', 'https:'));
        expect(await e.reports.cached(ref)).toEqual(source);
        expect(e.client.getText).toHaveBeenCalledTimes(2);
      } else expect(e.client.getText).toHaveBeenCalledTimes(1);
    },
  );
  it('checks Inline identities and rejects amendments and company mismatches', () => {
    expect(() => validateCurrentReportHeader(html, ref)).not.toThrow();
    expect(() =>
      validateCurrentReportHeader(
        html.replace('0000123456', '0000000001'),
        ref,
      ),
    ).toThrow('冲突');
    expect(() =>
      validateCurrentReportHeader(html.replace('FORM 8-K', 'FORM 8-K/A'), ref),
    ).toThrow();
  });
  it('verifies non-Inline filing identity against the same-accession SEC index without fabricating report date or fiscal year', async () => {
    const e = environment(root),
      f = {
        ...ref,
        primaryDocument: 'legacy.html',
        sourceUrl: new URL('legacy.html', ref.sourceUrl).href,
        reportDate: null,
        items: ['8.01'],
      };
    e.client.getText.mockImplementation(async (url) =>
      url === f.sourceUrl
        ? fixture('legacy.html')
        : url.endsWith('-index.html')
          ? fixture('index.html')
          : Promise.reject(Error('not provided')),
    );
    const s = await e.reports.prepare(f);
    expect(s.identityMethod).toBe('SEC_FILING_INDEX');
    expect(s.filing.reportDate).toBeNull();
    expect(await e.reports.cached(f)).toEqual(s);
    const row = [...e.filingRows.values()][0];
    expect(row.reportDate).toBe('');
    expect(row.sections.yearBasis).toBe(
      'FILING_CALENDAR_INDEX_NOT_FISCAL_YEAR',
    );
    expect(() =>
      validateCurrentReportIndex(
        fixture('index.html').replace('0000123456', '0000000001'),
        f,
      ),
    ).toThrow();
  });
  it('keeps every explicitly listed exhibit reference, without downloading the full exhibit index', () => {
    const parsed = parseCurrentReport(
      html.replace('as Exhibit 10.1.', 'as Exhibits 10.1 and 10.2.'),
    );
    expect(parsed.references.map((r) => r.exhibit)).toEqual(['10.1', '10.2']);
    expect(parsed.references[1].url).toBeNull();
  });
  it.each(['missing', 'external', 'pdf'])(
    'retains missing necessary exhibit coverage (%s) and never fetches unrelated files',
    async (kind) => {
      const e = environment(root),
        body =
          kind === 'external'
            ? html.replace(
                'href="agreement.htm"',
                'href="https://example.com/agreement.htm"',
              )
            : kind === 'pdf'
              ? html.replace('href="agreement.htm"', 'href="agreement.pdf"')
              : html;
      e.client.getText.mockImplementation(async (url) => {
        if (url === ref.sourceUrl) return body;
        throw Error('unavailable fixture');
      });
      const source = await e.reports.prepare(ref);
      expect(source.coverage.status).toBe('INCOMPLETE');
      expect(source.attachments[0].status).not.toBe('AVAILABLE');
      expect(source.coverage.reasons.length).toBeGreaterThan(0);
      expect(
        e.client.getText.mock.calls.every((c) =>
          String(c[0]).startsWith(
            'https://www.sec.gov/Archives/edgar/data/123456/000012345626000001/',
          ),
        ),
      ).toBe(true);
    },
  );
});
describe('Material Events per-event validation and production execution with mocked AI', () => {
  it('makes one call for multiple events, publishes individual successes and caches without repeated requests', async () => {
    const e = environment(root),
      input = await e.service.prepare(ref.cik, ref.accessionNumber),
      a = answer(input);
    a.events[1].status = 'other';
    jest.mocked(generateText).mockResolvedValue(response(a) as never);
    const result = await e.service.generate(ref.cik, ref.accessionNumber);
    expect(result.record.status).toBe('READY');
    expect(e.summaries.size).toBe(3);
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(jest.mocked(generateText).mock.calls[0][0]).toEqual(
      expect.objectContaining({ maxOutputTokens: 128000, maxRetries: 0 }),
    );
    await e.service.generate(ref.cik, ref.accessionNumber);
    expect(generateText).toHaveBeenCalledTimes(1);
    const state = await e.service.state(ref.cik);
    expect(state.events).toHaveLength(2);
    expect(state.events[0].filing.filingDate).toBe('2026-11-02');
    expect(state.events[0].event.eventDate.value).toBe('2026-11-01');
  });
  it('uses configured output capacity and rejects oversized inputs without truncation', async () => {
    const e = environment(root),
      input = await e.service.prepare(ref.cik, ref.accessionNumber);
    expect(planMaterialEvents(config(), input).maxOutputTokens).toBe(128000);
    expect(() =>
      planMaterialEvents(
        config({
          AI_MODEL_LIMITS_JSON: JSON.stringify({
            ...profile,
            maxInputTokens: 1,
          }),
        }),
        input,
      ),
    ).toThrow('预算');
    expect(generateText).not.toHaveBeenCalled();
  });
  it('fences duplicate active tasks before invoking the model', async () => {
    const e = environment(root),
      input = await e.service.prepare(ref.cik, ref.accessionNumber);
    e.tasks.set(`${ref.cik}:materialEvents:${input.cacheKey}`, {
      status: 'GENERATING',
      leaseUntil: new Date(Date.now() + 60000),
      token: 'another-worker',
    });
    await expect(
      e.service.generate(ref.cik, ref.accessionNumber),
    ).rejects.toThrow('正在执行');
    expect(generateText).not.toHaveBeenCalled();
  });
  it('publishes valid events with incomplete exhibit coverage and distinguishes evidenced no-events results', async () => {
    const e = environment(root);
    e.client.getText.mockImplementation(async (url) => {
      if (url === ref.sourceUrl) return html;
      throw Error('missing referenced exhibit');
    });
    const input = await e.service.prepare(ref.cik, ref.accessionNumber),
      a = answer(input);
    a.events[1].status = 'other';
    jest.mocked(generateText).mockResolvedValueOnce(response(a) as never);
    expect(
      (await e.service.generate(ref.cik, ref.accessionNumber)).record.status,
    ).toBe('PARTIAL');
    const state = await e.service.state(ref.cik);
    expect(state.filings[0].status).toBe('COVERAGE_INCOMPLETE');
    expect(state.events).toHaveLength(2);
    expect(() =>
      validateMaterialBatch(
        { events: [], noEventsReason: '没有研究事项', noEventsEvidence: [] },
        input,
      ),
    ).not.toThrow();
    const batch = validateMaterialBatch(
      {
        events: [],
        noEventsReason: '当前已输入范围没有其他研究事项',
        noEventsEvidence: a.events[0].evidence,
      },
      input,
    );
    expect(batch.outcome).toBe('noResearchEvents');
  });
  it('defaults production preparation to primary-only without fetching referenced contracts', async () => {
    const e = environment(root);
    jest.mocked(e.reports.prepare).mockRestore();
    const source = await e.reports.prepare(ref);
    expect(source.attachments.every((a) => a.status === 'NOT_SELECTED')).toBe(
      true,
    );
    expect(source.coverage.status).toBe('COMPLETE');
    expect(e.client.getText).toHaveBeenCalledTimes(1);
    expect(source.paragraphs.every((p) => p.item !== null)).toBe(true);
  });
  it('allocates initial event IDs in the program without trusting a model-provided ID', async () => {
    const e = environment(root),
      input = await e.service.prepare(ref.cik, ref.accessionNumber),
      a = answer(input);
    const events = a.events.map((event, n) => ({
      ...event,
      status: n === 1 ? 'other' : event.status,
      eventId: 'untrusted-model-id',
    }));
    const result = validateMaterialBatch({ ...a, events }, input);
    expect(result.events[0].eventId).toBe(input.cacheKey + ':1');
    expect(result.events[0].status).toBe('VALID');
    expect(result.events[0].draft).toEqual(events[0]);
  });
  it('retains individual valid events after failure, repairs only explicitly selected failures, and preserves their earlier sibling rows', async () => {
    const e = environment(root),
      input = await e.service.prepare(ref.cik, ref.accessionNumber),
      a = answer(input);
    a.events[0].title = 123 as never;
    a.events[1].status = 'other';
    jest.mocked(generateText).mockResolvedValueOnce(response(a) as never);
    const first = await e.service.generate(ref.cik, ref.accessionNumber);
    expect(first.record.status).toBe('PARTIAL');
    expect(e.summaries.size).toBe(2);
    const successful = structuredClone(
      [...e.summaries.values()].find((r) => r.section !== 'materialEvents'),
    )!;
    await e.service.generate(ref.cik, ref.accessionNumber);
    expect(generateText).toHaveBeenCalledTimes(1);
    const pending = first.record.blocks.events.data!.events[0],
      repair = { ...answer(input).events[0], eventId: pending.eventId };
    jest.mocked(generateText).mockResolvedValueOnce(
      response({
        events: [repair],
        noEventsReason: null,
        noEventsEvidence: [],
      }) as never,
    );
    const next = await e.service.generate(ref.cik, ref.accessionNumber, {
      cacheKey: first.record.cacheKey,
      eventIds: [pending.eventId],
    });
    expect(next.record.status).toBe('READY');
    expect(
      [...e.summaries.values()].find((r) => r.id === successful.id),
    ).toEqual(successful);
    expect(e.summaries.size).toBe(3);
  });
  it('rejects truncated or invalid-root JSON and keeps old events if a supplement fails', async () => {
    const e = environment(root),
      input = await e.service.prepare(ref.cik, ref.accessionNumber),
      a = answer(input);
    a.events[0].title = 123 as never;
    a.events[1].status = 'other';
    jest.mocked(generateText).mockResolvedValueOnce(response(a) as never);
    const first = await e.service.generate(ref.cik, ref.accessionNumber),
      before = structuredClone([...e.summaries.values()]);
    jest
      .mocked(generateText)
      .mockResolvedValueOnce(response({ events: [] }, 'length') as never);
    await expect(
      e.service.generate(ref.cik, ref.accessionNumber, {
        cacheKey: first.record.cacheKey,
        eventIds: [first.record.blocks.events.data!.events[0].eventId],
      }),
    ).rejects.toThrow('未自动重试');
    expect([...e.summaries.values()]).toEqual(before);
    expect(() => validateMaterialBatch('{bad', input)).toThrow();
  });
  it('does not call AI for ordinary earnings, preserves unknown Item metadata and supports Item7.01 body review', async () => {
    const e = environment(root);
    e.setDiscovery({
      annual: { ...ref, formType: '10-K', reportDate: '2025-12-31' },
      events: [{ ...ref, items: ['2.02', '9.01'] }],
      filings: [{ ...ref, items: ['2.02', '9.01'] }],
      coverage: 'COMPLETE',
      checkedAt: '2026-11-28',
      diagnostics: [],
    });
    await expect(
      e.service.generate(ref.cik, ref.accessionNumber),
    ).rejects.toThrow('普通');
    expect(e.client.getText).not.toHaveBeenCalled();
    expect(generateText).not.toHaveBeenCalled();
    e.setDiscovery({
      annual: { ...ref, formType: '10-K', reportDate: '2025-12-31' },
      events: [{ ...ref, items: null as never }],
      filings: [{ ...ref, items: null as never }],
      coverage: 'COMPLETE',
      checkedAt: '2026-11-28',
      diagnostics: [],
    });
    expect((await e.service.state(ref.cik)).filings[0].selection).toBe(
      'UNKNOWN',
    );
    expect(
      (await e.service.prepare(ref.cik, ref.accessionNumber)).paragraphs.length,
    ).toBeGreaterThan(0);
    const p = parseCurrentReport(
      html
        .replaceAll('Item 1.01', 'Item 7.01')
        .replaceAll(
          'Entry into a Material Definitive Agreement',
          'Regulation FD Disclosure',
        ),
    );
    expect(p.sections.some((s) => s.item === '7.01')).toBe(true);
    expect(selectCurrentReport(['7.01', '9.01'])).toBe('BODY_REVIEW');
  });
  it('GET never discovers, downloads or invokes AI; annual baseline changes exclude old filings without deleting cached events', async () => {
    const e = environment(root);
    await e.service.state(ref.cik);
    expect(e.files.discover).not.toHaveBeenCalled();
    expect(e.client.getText).not.toHaveBeenCalled();
    expect(generateText).not.toHaveBeenCalled();
    const input = await e.service.prepare(ref.cik, ref.accessionNumber),
      a = answer(input);
    a.events[1].status = 'other';
    jest.mocked(generateText).mockResolvedValueOnce(response(a) as never);
    await e.service.generate(ref.cik, ref.accessionNumber);
    const before = structuredClone([...e.summaries.values()]);
    e.setDiscovery({
      annual: { ...ref, formType: '10-K', reportDate: '2026-12-31' },
      events: [ref],
      filings: [ref],
      coverage: 'COMPLETE',
      checkedAt: '2027-02-01',
      diagnostics: [],
    });
    expect((await e.service.state(ref.cik)).filings).toHaveLength(0);
    expect([...e.summaries.values()]).toEqual(before);
    const controller = new MaterialEventsController(e.service);
    expect(() => controller.state('GOOGL')).toThrow();
    expect(() =>
      controller.repair(ref.cik, ref.accessionNumber, {
        cacheKey: 'bad',
        eventIds: [],
      }),
    ).toThrow();
  });
});
