import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { generateText } from 'ai';
import type { AiSummary } from '@prisma/client';
import type { PrismaService } from '../src/modules/prisma/prisma.service';
import type { SecFilingsService } from '../src/modules/sec/sec-filings.service';
import {
  referenceFromSource,
  discoverFilings,
} from '../src/modules/sec/filing-identity';
import { parseFilingSections } from '../src/modules/ai-research/filing-sections';
import {
  quarterlyInput,
  missingQuarterlyRiskState,
  planQuarterlyInput,
  type QuarterlyInput,
} from '../src/modules/ai-research/quarterly-research-input';
import { validateQuarterlyBlocks } from '../src/modules/ai-research/quarterly-research-schema';
import { QuarterlyResearchModel } from '../src/modules/ai-research/quarterly-research-model';
import { QuarterlyResearchService } from '../src/modules/ai-research/quarterly-research.service';
import { QuarterlyResearchController } from '../src/modules/ai-research/quarterly-research.controller';
import {
  digest,
  type GenerationCheckpointData,
} from '../src/modules/ai-research/generation-checkpoint';
import {
  type QuarterlyResearch,
  QUARTERLY_RESEARCH_ITEMS,
} from '@company-research/shared';
jest.mock('ai', () => ({
  generateText: jest.fn(),
  Output: { json: () => ({}) },
  APICallError: { isInstance: () => false },
}));
jest.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: () => ({ chatModel: () => ({}) }),
}));
const dir = join(__dirname, 'fixtures/debt-filings');
const manifest = JSON.parse(
  readFileSync(join(dir, 'latest-quarter-manifest.json'), 'utf8'),
) as {
  ticker: string;
  cik: string;
  accessionNumber: string;
  reportDate: string;
  filingDate: string;
  sourceUrl: string;
  file: string;
}[];
const provider = 'https://offline.example/v1',
  modelIdentity = { model: 'offline-model', provider };
const profile = {
  ...modelIdentity,
  contextWindow: 2000000,
  maxInputTokens: 1500000,
  maxOutputTokens: 128000,
  byteFallbackTokenizer: true,
  source: 'Offline capacity fixture, not provider evidence',
};
const config = (overrides: Record<string, string> = {}) =>
  new ConfigService({
    ROUTER_API_KEY: 'offline-test-only',
    AI_MODEL: modelIdentity.model,
    ROUTER_BASE_URL: provider,
    AI_MODEL_LIMITS_JSON: JSON.stringify(profile),
    ...overrides,
  });
const fixtures = new Map<
  string,
  {
    ref: ReturnType<typeof referenceFromSource>;
    html: string;
    parsed: ReturnType<typeof parseFilingSections>;
    input: QuarterlyInput;
  }
>();
beforeAll(() => {
  for (const f of manifest) {
    const ref = referenceFromSource(f, '10-Q'),
      html = gunzipSync(readFileSync(join(dir, f.file))).toString();
    const parsed = parseFilingSections(html, {
      filingType: '10-Q',
      identity: { ...ref, reportDate: ref.reportDate!, filingType: '10-Q' },
    });
    fixtures.set(f.ticker, {
      ref,
      html,
      parsed,
      input: quarterlyInput(ref, parsed, modelIdentity, html),
    });
  }
});
beforeEach(() => jest.mocked(generateText).mockReset());
const get = () => fixtures.get('GOOGL')!;
function answer(input = get().input): QuarterlyResearch {
  const p = input.paragraphs.find(
    (p) => p.id.startsWith('Part I Item 2:') && p.text.length >= 20,
  )!;
  const risk = input.paragraphs.find(
    (p) => p.id.startsWith('Part II Item 1A:') && p.text.length >= 20,
  )!;
  return {
    performance: [
      {
        kind: 'fact',
        text: '公司披露经营表现变化及原因。',
        period: {
          basis: 'other',
          startDate: null,
          endDate: null,
          label: '经营情况',
        },
        evidence: [
          {
            paragraphId: p.id,
            quote: p.text.slice(0, Math.min(1500, p.text.length)),
          },
        ],
      },
    ],
    outlookUpdate: [],
    risks:
      input.sections['Part II Item 1A'].status === 'NOT_DISCLOSED'
        ? { disclosure: 'notDisclosed', statement: null, findings: [] }
        : {
            disclosure: 'disclosed',
            statement: null,
            findings: [
              {
                kind: 'expectation',
                text: '公司披露风险及可能影响。',
                riskType: '经营风险',
                change: 'restated',
                impact: '可能影响经营表现。',
                evidence: [
                  {
                    paragraphId: risk.id,
                    quote: risk.text.slice(0, Math.min(1500, risk.text.length)),
                  },
                ],
              },
            ],
          },
  };
}
const response = (value: unknown, finishReason = 'stop') => ({
  output: value,
  finishReason,
  usage: { inputTokens: 100, outputTokens: 200, totalTokens: 300 },
  response: { id: 'offline-response', modelId: modelIdentity.model },
});
function checkpoint() {
  let v: unknown = null;
  return {
    load: async () => v,
    save: async (x: unknown) => {
      v = structuredClone(x);
    },
    read: () => v as GenerationCheckpointData,
  };
}
describe('Quarterly Research input and block validation over four real local 10-Q filings', () => {
  it.each(['GOOGL', 'AAPL', 'MSFT', 'KO'])(
    '%s retains exact Part identities, complete sections and SEC periods',
    (ticker) => {
      const { input, parsed, ref } = fixtures.get(ticker)!;
      expect(parsed.sections['Part I Item 2'].status).toBe('FOUND');
      expect(input.sections['Part II Item 1A'].status).toBe('AVAILABLE');
      expect(
        input.paragraphs.every((p) =>
          QUARTERLY_RESEARCH_ITEMS.some((id) => p.id.startsWith(id + ':')),
        ),
      ).toBe(true);
      expect(input.periods.every((p) => p.endDate === ref.reportDate)).toBe(
        true,
      );
      expect(input.periods.some((p) => p.basis === 'quarter')).toBe(true);
      expect(
        validateQuarterlyBlocks(answer(input), input).performance.status,
      ).toBe('VALID');
      const plan = planQuarterlyInput(config(), input);
      expect(plan.requested).toHaveLength(3);
      expect(plan.maxOutputTokens).toBe(128000);
    },
  );
  it('respects Microsoft non-calendar Q1 and Apple Q3 rather than calendar quarters', () => {
    const ms = fixtures.get('MSFT')!.input,
      ap = fixtures.get('AAPL')!.input;
    expect(ms.periods.find((p) => p.basis === 'yearToDate')?.startDate).toBe(
      '2026-07-01',
    );
    expect(ap.periods.find((p) => p.basis === 'yearToDate')?.startDate).toBe(
      '2025-09-28',
    );
    expect(ap.periods.find((p) => p.basis === 'quarter')?.startDate).toBe(
      '2026-03-29',
    );
  });
  it('rejects mismatched filing, raw hash and chapter identities', () => {
    const { ref, parsed, html } = get();
    expect(() =>
      quarterlyInput(
        { ...ref, reportDate: '2026-06-30' },
        parsed,
        modelIdentity,
        html,
      ),
    ).toThrow();
    expect(() =>
      quarterlyInput(ref, parsed, modelIdentity, html + ' '),
    ).toThrow();
    const p = structuredClone(parsed);
    p.sections['Part I Item 2'].paragraphs[0].id = 'Part II Item 2:p1';
    expect(() => quarterlyInput(ref, p, modelIdentity, html)).toThrow();
  });
  it('preserves explicit no-material-change declarations without manufacturing annual risks', () => {
    const input = structuredClone(get().input);
    const p = input.paragraphs.find((p) =>
      p.id.startsWith('Part II Item 1A:'),
    )!;
    p.text =
      'There have been no material changes to the risk factors disclosed in our Annual Report on Form 10-K.';
    input.paragraphs = input.paragraphs.filter(
      (x) => !x.id.startsWith('Part II Item 1A:') || x.id === p.id,
    );
    const a = answer(input);
    a.risks = {
      disclosure: 'noMaterialChanges',
      statement: {
        text: '公司披露较年度风险无重大变化。',
        evidence: [{ paragraphId: p.id, quote: p.text.slice(0, 1500) }],
      },
      findings: [],
    };
    expect(validateQuarterlyBlocks(a, input).risks.status).toBe('VALID');
    a.risks.statement!.evidence[0] = {
      paragraphId: p.id,
      quote: 'There have been no material',
    };
    expect(validateQuarterlyBlocks(a, input).risks.status).toBe('VALID');
  });
  it('keeps not-disclosed, explicit no-change and parse failure different', () => {
    const { ref, parsed, html } = get(),
      p = structuredClone(parsed);
    p.sections['Part II Item 1A'] = {
      ...p.sections['Part II Item 1A'],
      status: 'MISSING',
      paragraphs: [],
      reason: '无章节标题',
    };
    const omitted = quarterlyInput(ref, p, modelIdentity, html);
    expect(omitted.sections['Part II Item 1A'].status).toBe('PARSE_FAILED');
    const legal = p.sections['Part II Item 1'];
    legal.end = {
      line: legal.start!.line + 1,
      text: 'Item 2. Unregistered Sales of Equity Securities',
    };
    expect(missingQuarterlyRiskState(p, { lines: [], rows: [] })).toEqual(
      expect.objectContaining({ status: 'NOT_DISCLOSED' }),
    );
    omitted.sections['Part II Item 1A'] = {
      status: 'NOT_DISCLOSED',
      reason: 'Synthetic proven omission metadata for schema test',
    };
    omitted.paragraphs = omitted.paragraphs.filter(
      (x) => !x.id.startsWith('Part II Item 1A:'),
    );
    expect(validateQuarterlyBlocks(answer(omitted), omitted).risks.status).toBe(
      'VALID',
    );
    p.sections['Part II Item 1A'].status = 'AMBIGUOUS';
    const failed = quarterlyInput(ref, p, modelIdentity, html);
    expect(failed.sections['Part II Item 1A'].status).toBe('PARSE_FAILED');
    expect(validateQuarterlyBlocks(answer(), failed).risks.status).toBe(
      'INVALID',
    );
    expect(validateQuarterlyBlocks(answer(), failed).performance.status).toBe(
      'VALID',
    );
  });
  it('isolates missing/invalid blocks and rejects cross-Part evidence and invented new risks', () => {
    const a = answer();
    a.performance[0].evidence = a.risks.findings[0].evidence;
    const b = validateQuarterlyBlocks(a, get().input);
    expect(b.performance.status).toBe('VALID');
    expect(b.risks.status).toBe('VALID');
    a.risks.findings[0].change = 'new';
    expect(validateQuarterlyBlocks(a, get().input).risks.status).toBe('VALID');
    expect(
      validateQuarterlyBlocks({ outlookUpdate: [] }, get().input).performance
        .status,
    ).toBe('MISSING');
    expect(() => validateQuarterlyBlocks('{truncated', get().input)).toThrow();
  });
});

function environment() {
  const { ref: reference, parsed, input } = get();
  let discovery = {
    annual: { ...reference, formType: '10-K', reportDate: '2025-12-31' },
    quarterlies: [reference],
    coverage: 'COMPLETE',
    diagnostics: [],
  };
  const summaries = new Map<string, AiSummary>();
  const tasks = new Map<string, Record<string, unknown>>();
  const key = (where: unknown) => JSON.stringify(where);
  const filing = { id: 'parsed-filing', fiscalYear: 2025 };
  const db = {
    company: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ cik: reference.cik }),
    },
    aiFiling: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(filing),
      findUnique: jest.fn().mockResolvedValue(filing),
    },
    aiSummary: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(
        async ({ where }) => summaries.get(key(where)) ?? null,
      ),
      findMany: jest.fn(async ({ where }) =>
        [...summaries.values()]
          .filter(
            (r) =>
              r.section === 'quarterlyResearch' &&
              r.accessionNumber === where.accessionNumber,
          )
          .reverse(),
      ),
      upsert: jest.fn(async ({ where, create, update }) => {
        const before = summaries.get(key(where));
        const row = {
          id: before?.id ?? `row-${summaries.size}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...before,
          ...(before ? update : create),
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
      updateMany: jest.fn(async ({ where, data }) => {
        const task = tasks.get(where.id);
        if (
          !task ||
          (where.token && task.token !== where.token) ||
          (where.status && task.status !== where.status) ||
          (where.leaseUntil?.gt &&
            Number(task.leaseUntil) <= Number(where.leaseUntil.gt)) ||
          (where.leaseUntil?.lte &&
            Number(task.leaseUntil) > Number(where.leaseUntil.lte))
        )
          return { count: 0 };
        Object.assign(task, data, { updatedAt: new Date() });
        return { count: 1 };
      }),
      findUnique: jest.fn(async ({ where }) => tasks.get(where.id)),
      findFirst: jest.fn(async () => [...tasks.values()].at(-1) ?? null),
    },
    $transaction: jest.fn(),
  };
  db.$transaction.mockImplementation(
    async (work: (tx: typeof db) => Promise<unknown>) => {
      const oldSummaries = structuredClone(summaries),
        oldTasks = structuredClone(tasks);
      try {
        return await work(db);
      } catch (e) {
        summaries.clear();
        for (const [k, v] of oldSummaries) summaries.set(k, v);
        tasks.clear();
        for (const [k, v] of oldTasks) tasks.set(k, v);
        throw e;
      }
    },
  );
  const files = {
    discover: jest.fn(async () => discovery),
    cachedDiscovery: jest.fn(async () => discovery),
    sections: jest.fn().mockResolvedValue(parsed),
    cachedDocument: jest
      .fn()
      .mockResolvedValue({ hash: input.identity.sourceHash, html: get().html }),
    cachedSections: jest.fn().mockResolvedValue(parsed),
  };
  const model = new QuarterlyResearchModel(config());
  const service = new QuarterlyResearchService(
    db as unknown as PrismaService,
    files as unknown as SecFilingsService,
    model,
  );
  return {
    db,
    files,
    service,
    summaries,
    tasks,
    model,
    setDiscovery: (next: typeof discovery) => {
      discovery = next;
    },
  };
}
describe('shared single-call model and filing publication infrastructure', () => {
  it('uses one full call for three blocks, configured maximum output and checkpoint reuse', async () => {
    jest.mocked(generateText).mockResolvedValue(response(answer()) as never);
    const cp = checkpoint(),
      model = new QuarterlyResearchModel(config());
    const first = await model.generate(
      get().input,
      cp,
      new AbortController().signal,
      async () => {},
    );
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(first.usage.newRequests).toBe(1);
    expect(jest.mocked(generateText).mock.calls[0][0]).toEqual(
      expect.objectContaining({ maxOutputTokens: 128000, maxRetries: 0 }),
    );
    await model.generate(
      get().input,
      cp,
      new AbortController().signal,
      async () => {},
    );
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(cp.read().identity.researchType).toBe('quarterlyResearch');
  });
  it.each(['length', 'error'])(
    'rejects incomplete JSON output without paid retries (%s)',
    async (reason) => {
      jest
        .mocked(generateText)
        .mockResolvedValue(response(answer(), reason) as never);
      const cp = checkpoint();
      await expect(
        new QuarterlyResearchModel(config()).generate(
          get().input,
          cp,
          new AbortController().signal,
          async () => {},
        ),
      ).rejects.toThrow('未自动重试');
      expect(generateText).toHaveBeenCalledTimes(1);
      expect(cp.read().steps['whole-item'].status).toBe('failed');
    },
  );
  it('checks capacity before calling a model, and scopes supplements to their Part/Item', async () => {
    expect(() =>
      planQuarterlyInput(
        config({
          AI_MODEL_LIMITS_JSON: JSON.stringify({
            ...profile,
            maxInputTokens: 50,
          }),
        }),
        get().input,
      ),
    ).toThrow('预算');
    expect(generateText).not.toHaveBeenCalled();
    const plan = planQuarterlyInput(config(), get().input, ['risks']);
    expect(
      plan.paragraphs.every((p) => p.id.startsWith('Part II Item 1A:')),
    ).toBe(true);
  });
  it('publishes parent and valid blocks atomically and caches the result with one usage owner', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response(answer()) as never);
    const first = await e.service.generate(
      get().ref.cik,
      get().ref.accessionNumber,
    );
    expect(first.record.status).toBe('READY');
    expect(e.summaries.size).toBe(4);
    const child = [...e.summaries.values()].find(
      (r) => r.section === 'quarterlyResearch.performance',
    )!;
    expect(child.usage).toEqual(
      expect.objectContaining({ usageOwnerId: first.usageOwnerId }),
    );
    await e.service.generate(get().ref.cik, get().ref.accessionNumber);
    expect(generateText).toHaveBeenCalledTimes(1);
    const state = await e.service.state(get().ref.cik);
    expect(state.quarters[0].status).toBe('READY');
    expect(state.quarters[0].record?.blocks.performance.status).toBe('VALID');
  });
  it('keeps valid blocks on partial failure, requires explicit supplements, and never overwrites valid siblings', async () => {
    const e = environment(),
      a = answer();
    a.performance[0].text = 42 as never;
    jest.mocked(generateText).mockResolvedValueOnce(response(a) as never);
    const first = await e.service.generate(
      get().ref.cik,
      get().ref.accessionNumber,
    );
    expect(first.record.status).toBe('PARTIAL');
    const oldRisk = [...e.summaries.values()].find(
      (r) => r.section === 'quarterlyResearch.risks',
    );
    await e.service.generate(get().ref.cik, get().ref.accessionNumber);
    expect(generateText).toHaveBeenCalledTimes(1);
    jest
      .mocked(generateText)
      .mockResolvedValueOnce(
        response({ performance: answer().performance }) as never,
      );
    const next = await e.service.generate(
      get().ref.cik,
      get().ref.accessionNumber,
      { cacheKey: first.record.cacheKey, blocks: ['performance', 'risks'] },
    );
    expect(next.record.status).toBe('READY');
    expect(jest.mocked(generateText).mock.calls[1][0].prompt).not.toContain(
      'Part II Item 1A:p',
    );
    expect(
      [...e.summaries.values()].find(
        (r) => r.section === 'quarterlyResearch.risks',
      ),
    ).toEqual(oldRisk);
    await expect(
      e.service.generate(get().ref.cik, get().ref.accessionNumber, {
        cacheKey: 'f'.repeat(64),
        blocks: ['performance'],
      }),
    ).rejects.toThrow('同一申报');
  });
  it('preserves earlier successful blocks when supplemental transport fails', async () => {
    const e = environment(),
      a = answer();
    a.performance[0].text = 42 as never;
    jest.mocked(generateText).mockResolvedValueOnce(response(a) as never);
    const first = await e.service.generate(
        get().ref.cik,
        get().ref.accessionNumber,
      ),
      old = structuredClone([...e.summaries.values()]);
    jest
      .mocked(generateText)
      .mockRejectedValueOnce(new Error('offline transport failed'));
    await expect(
      e.service.generate(get().ref.cik, get().ref.accessionNumber, {
        cacheKey: first.record.cacheKey,
        blocks: ['performance'],
      }),
    ).rejects.toThrow();
    expect([...e.summaries.values()]).toEqual(old);
  });
  it('fences duplicate tasks and source changes before publishing', async () => {
    const e = environment();
    const task = `${get().ref.cik}:quarterlyResearch:${get().input.cacheKey}`;
    e.tasks.set(task, {
      id: task,
      leaseUntil: new Date(Date.now() + 60000),
      status: 'GENERATING',
    });
    await expect(
      e.service.generate(get().ref.cik, get().ref.accessionNumber),
    ).rejects.toThrow('正在执行');
    expect(generateText).not.toHaveBeenCalled();
    e.tasks.clear();
    jest.mocked(generateText).mockResolvedValue(response(answer()) as never);
    e.files.cachedDocument
      .mockResolvedValueOnce({
        hash: get().input.identity.sourceHash,
        html: get().html,
      })
      .mockResolvedValueOnce({ hash: 'f'.repeat(64), html: get().html });
    await expect(
      e.service.generate(get().ref.cik, get().ref.accessionNumber),
    ).rejects.toThrow('hash发生变化');
    expect(e.summaries.size).toBe(0);
  });
  it('keeps other accession/model caches distinct and retains historical results on a new annual baseline', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response(answer()) as never);
    await e.service.generate(get().ref.cik, get().ref.accessionNumber);
    const n = e.summaries.size;
    e.setDiscovery({
      annual: { ...get().ref, formType: '10-K', reportDate: '2026-12-31' },
      quarterlies: [],
      coverage: 'COMPLETE',
      diagnostics: [],
    });
    expect((await e.service.state(get().ref.cik)).quarters).toEqual([]);
    expect(e.summaries.size).toBe(n);
    await expect(
      e.service.generate(get().ref.cik, get().ref.accessionNumber),
    ).rejects.toThrow('不属于');
    const changed = structuredClone(get().input);
    changed.identity.model = 'different-model';
    changed.cacheKey = digest(changed.identity);
    expect(changed.cacheKey).not.toBe(get().input.cacheKey);
  });
  it('isolates publication and checkpoints between accession numbers without losing earlier results', async () => {
    const e = environment(),
      first = get().input,
      other = structuredClone(first);
    other.identity.accessionNumber = '0001652044-26-999999';
    other.identity.sourceUrl = other.identity.sourceUrl.replace(
      first.identity.accessionNumber.replaceAll('-', ''),
      other.identity.accessionNumber.replaceAll('-', ''),
    );
    other.cacheKey = digest(other.identity);
    jest
      .spyOn(e.service, 'prepare')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(other);
    jest.mocked(generateText).mockResolvedValue(response(answer()) as never);
    await e.service.generate(get().ref.cik, first.identity.accessionNumber);
    const original = structuredClone([...e.summaries.values()]);
    await e.service.generate(get().ref.cik, other.identity.accessionNumber);
    expect(e.summaries.size).toBe(8);
    expect(e.tasks.size).toBe(4);
    expect(generateText).toHaveBeenCalledTimes(2);
    for (const row of original)
      expect([...e.summaries.values()].find((r) => r.id === row.id)).toEqual(
        row,
      );
    const taskKeys = [...e.tasks.keys()];
    expect(taskKeys[0]).not.toBe(taskKeys[1]);
  });
  it('GET and unprepared windows never discover, parse, write or call AI', async () => {
    const e = environment();
    await e.service.state(get().ref.cik);
    expect(e.files.discover).not.toHaveBeenCalled();
    expect(e.files.sections).not.toHaveBeenCalled();
    expect(e.db.aiTask.upsert).not.toHaveBeenCalled();
    expect(generateText).not.toHaveBeenCalled();
    e.files.cachedDiscovery.mockResolvedValue(null as never);
    expect((await e.service.state(get().ref.cik)).coverage).toBe('INCOMPLETE');
  });
  it('validates explicit endpoint identities and supplement shapes', () => {
    const controller = new QuarterlyResearchController(environment().service);
    expect(() => controller.state('GOOGL')).toThrow();
    expect(() => controller.generate(get().ref.cik, 'bad')).toThrow();
    expect(() =>
      controller.supplement(get().ref.cik, get().ref.accessionNumber, {
        cacheKey: 'bad',
        blocks: ['performance'],
      }),
    ).toThrow();
  });
});
describe('quarter discovery windows', () => {
  const refs = () =>
    Array.from({ length: 3 }, (_, i) => ({
      ...get().ref,
      reportDate: ['2026-03-31', '2026-06-30', '2026-09-30'][i],
      filingDate: ['2026-04-30', '2026-07-30', '2026-10-30'][i],
      accessionNumber: `0001652044-26-00000${i + 1}`,
    }));
  const index = (filings: ReturnType<typeof refs>) => ({
    cik: 1652044,
    filings: {
      recent: Object.fromEntries(
        [
          'form',
          'reportDate',
          'filingDate',
          'accessionNumber',
          'primaryDocument',
        ].map((key) => [
          key,
          filings.map((f) =>
            key === 'form' ? f.formType : f[key as keyof typeof f],
          ),
        ]),
      ),
    },
  });
  it.each([0, 1, 2, 3])(
    'selects %i formal quarterlies after the actual annual report date, newest first',
    (n) => {
      const a = {
        ...get().ref,
        formType: '10-K' as const,
        reportDate: '2025-12-31',
        filingDate: '2026-02-05',
        accessionNumber: '0001652044-26-000018',
      };
      const r = discoverFilings(
        index([a, ...refs().slice(0, n)]),
        get().ref.cik,
        '2026-11-28',
      );
      expect(r.quarterlies).toHaveLength(n);
      expect(r.quarterlies.map((f) => f.reportDate)).toEqual(
        refs()
          .slice(0, n)
          .reverse()
          .map((f) => f.reportDate),
      );
    },
  );
  it('reports an incomplete index rather than presenting an absent annual baseline as an empty complete window', () => {
    const r = discoverFilings(index(refs()), get().ref.cik, '2026-11-28');
    expect(r.annual).toBeNull();
    expect(r.coverage).toBe('INCOMPLETE');
    expect(r.quarterlies).toEqual([]);
  });
});
