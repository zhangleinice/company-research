import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AiResearchModule } from '../src/modules/ai-research/ai-research.module';
import { AiResearchService } from '../src/modules/ai-research/ai-research.service';
import type { SecService } from '../src/modules/sec/sec.service';
import { SecClient } from '../src/modules/sec/sec.client';
import type { SummaryModel } from '../src/modules/ai-research/summary-model';
import { generateText } from 'ai';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { ANNUAL_RESEARCH_ITEMS } from '@company-research/shared';
import { AnnualResearchModel } from '../src/modules/ai-research/annual-research-model';
import {
  annualInput,
  planAnnualInput,
  ANNUAL_SYSTEM_PROMPT,
} from '../src/modules/ai-research/annual-research-input';
import {
  validateAnnualBlocks,
  annualResearchSchema,
} from '../src/modules/ai-research/annual-research-schema';
import { emptyCapitalInformation } from '../src/modules/ai-research/capital-information';
import { TOPICS } from '../src/modules/ai-research/summary-schema';
import {
  parseFilingSections,
  type ParsedFiling,
} from '../src/modules/ai-research/filing-sections';
import { referenceFromSource } from '../src/modules/sec/filing-identity';
import { AnnualResearchService } from '../src/modules/ai-research/annual-research.service';
import { AnnualResearchController } from '../src/modules/ai-research/annual-research.controller';
import type { SecFilingsService } from '../src/modules/sec/sec-filings.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { AiSummary } from '@prisma/client';
import type { GenerationCheckpointData } from '../src/modules/ai-research/generation-checkpoint';
jest.mock('ai', () => ({
  generateText: jest.fn(),
  Output: { json: () => ({}) },
  APICallError: { isInstance: () => false },
}));
jest.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: () => ({ chatModel: () => ({}) }),
}));
const provider = 'https://mock-router.example/v1';
const limits = {
  model: 'mock-model',
  provider,
  contextWindow: 2000000,
  maxInputTokens: 1500000,
  maxOutputTokens: 200000,
  byteFallbackTokenizer: true,
  source: 'Offline test limits only, not provider capacity evidence',
};
const config = (extra: Record<string, string> = {}) =>
  new ConfigService({
    ROUTER_API_KEY: 'mock-key-not-real',
    ROUTER_BASE_URL: provider,
    AI_MODEL: 'mock-model',
    AI_MODEL_LIMITS_JSON: JSON.stringify(limits),
    ...extra,
  });
const metadata = {
  accessionNumber: '0001652044-26-000018',
  reportDate: '2025-12-31',
  filingDate: '2026-02-05',
  sourceUrl:
    'https://www.sec.gov/Archives/edgar/data/1652044/000165204426000018/goog-20251231.htm',
};
const reference = referenceFromSource(metadata, '10-K');
const text =
  'Disclosed services and customers. We issued debt and acquired Example. Actual operating results changed because of customer demand. Management expects future growth subject to risks.';
const sourceHash = createHash('sha256')
  .update('offline synthetic source')
  .digest('hex');
function parsed(): ParsedFiling {
  return {
    parserVersion: 'items-v3',
    filingType: '10-K',
    identity: { ...metadata, cik: reference.cik, filingType: '10-K' },
    identityVerified: true,
    inputHash: sourceHash,
    sections: Object.fromEntries(
      ANNUAL_RESEARCH_ITEMS.map((id) => [
        id,
        {
          id,
          status: 'FOUND',
          reason: null,
          start: { line: 1, text: id },
          end: { line: 4, text: 'Next heading' },
          paragraphs: [{ id: id + ':p1', text, sourceLine: 2 }],
          characterCount: text.length,
          inputHash: sourceHash,
          repeatedHeaders: 0,
        },
      ]),
    ),
    diagnostics: [],
  };
}
const input = () =>
  annualInput(reference, parsed(), { model: limits.model, provider });
const evidence = (item: string) => [
  { paragraphId: item + ':p1', quote: 'Disclosed services and customers.' },
];
function answer() {
  const capital = emptyCapitalInformation();
  return {
    businessModel: {
      groups: TOPICS.business.map((topic) => ({ topic, findings: [] })),
    },
    capitalAllocation: {
      reinvestment: capital.reinvestment,
      acquisitions: capital.acquisitions,
      debtFinancing: capital.debtAndFinancing,
    },
    operatingAnalysis: {
      performance: [
        {
          kind: 'fact',
          text: '公司披露了经营变化原因。',
          evidence: evidence('Item 7'),
        },
      ],
      outlook: [
        {
          kind: 'expectation',
          text: '管理层披露了未来经营预期。',
          evidence: evidence('Item 7'),
        },
      ],
    },
    risks: {
      groups: [
        {
          topic: '重大风险',
          findings: [
            {
              kind: '公司披露的事实',
              riskType: '经营风险',
              text: '公司披露了具体经营风险。',
              impact: null,
              evidence: evidence('Item 1A'),
            },
          ],
        },
      ],
    },
  };
}
const response = (value: unknown = answer(), finishReason = 'stop') => ({
  output: value,
  finishReason,
  usage: { inputTokens: 101, outputTokens: 202 },
  response: {
    modelId: 'mock-model',
    id: 'mock-response',
    headers: { 'x-request-id': 'mock-request' },
  },
});
function checkpoint() {
  let value: unknown = {};
  return {
    load: async () => value,
    save: async (v: unknown) => {
      value = structuredClone(v);
    },
    read: () => value as GenerationCheckpointData,
  };
}
beforeEach(() => {
  jest.mocked(generateText).mockReset();
});

describe('Annual Research input, contract and independent validation', () => {
  it('merges each allowed Item once and keeps section/paragraph identities without sending excluded Items', () => {
    const p = parsed();
    p.sections['Item 7'].paragraphs.push({
      ...p.sections['Item 7'].paragraphs[0],
    });
    const i = annualInput(reference, p, { model: limits.model, provider });
    expect(i.paragraphs).toHaveLength(3);
    const plan = planAnnualInput(config(), i);
    expect(plan.paragraphs.map((p) => p.id)).toEqual(
      ANNUAL_RESEARCH_ITEMS.map((i) => i + ':p1'),
    );
    expect(plan.maxOutputTokens).toBe(200000);
    expect(plan.prompt).toContain(metadata.accessionNumber);
    expect(ANNUAL_SYSTEM_PROMPT).toContain('不代表整份年报全部风险');
    expect(ANNUAL_SYSTEM_PROMPT).not.toContain('最多40条');
  });
  it.each(ANNUAL_RESEARCH_ITEMS)(
    'rejects missing/ambiguous necessary input %s rather than treating it as complete',
    (item) => {
      const p = parsed();
      p.sections[item].status = 'AMBIGUOUS';
      expect(() =>
        annualInput(reference, p, { model: limits.model, provider }),
      ).toThrow('边界未核准');
    },
  );
  it('rejects conflicting paragraph identities and filing identities', () => {
    const p = parsed();
    p.sections['Item 1'].paragraphs.push({
      id: 'Item 1:p1',
      text: 'conflict',
      sourceLine: 1,
    });
    expect(() =>
      annualInput(reference, p, { model: limits.model, provider }),
    ).toThrow('冲突');
    expect(() =>
      annualInput(
        { ...reference, accessionNumber: '0001652044-26-000019' },
        parsed(),
        { model: limits.model, provider },
      ),
    ).toThrow('身份');
  });
  it('accepts the unified nested output and allows disclosed-empty arrays', () => {
    expect(annualResearchSchema.safeParse(answer()).success).toBe(true);
    expect(
      Object.values(validateAnnualBlocks(answer(), input().paragraphs)).every(
        (b) => b.status === 'VALID',
      ),
    ).toBe(true);
  });
  it('isolates schema failures and out-of-scope Evidence without invalidating good siblings', () => {
    const a = answer();
    a.operatingAnalysis.performance[0].text = 42 as never;
    (
      a.capitalAllocation.acquisitions as unknown as { events: unknown }
    ).events = 'bad';
    const result = validateAnnualBlocks(a, input().paragraphs);
    expect(result.performance.status).toBe('INVALID');
    expect(result.acquisitions.status).toBe('INVALID');
    expect(result.businessModel.status).toBe('VALID');
    expect(result.outlook.status).toBe('VALID');
    expect(result.risks.status).toBe('VALID');
  });
  it('does not impose summary count quotas and labels omitted blocks missing', () => {
    const a = answer();
    a.operatingAnalysis.performance = Array.from(
      { length: 80 },
      () => a.operatingAnalysis.performance[0],
    );
    a.risks.groups[0].findings = Array.from(
      { length: 80 },
      () => a.risks.groups[0].findings[0],
    );
    expect(validateAnnualBlocks(a, input().paragraphs).performance.status).toBe(
      'VALID',
    );
    expect(validateAnnualBlocks(a, input().paragraphs).risks.status).toBe(
      'VALID',
    );
    const r = validateAnnualBlocks(
      { operatingAnalysis: a.operatingAnalysis },
      input().paragraphs,
    );
    expect(r.businessModel.status).toBe('MISSING');
    expect(r.performance.status).toBe('VALID');
    expect(() =>
      validateAnnualBlocks('{truncated', input().paragraphs),
    ).toThrow();
  });
  it('changes cache identity for source, parser, prompt/schema/validation and model/provider changes', () => {
    const original = input();
    const p = parsed();
    p.inputHash = 'f'.repeat(64);
    for (const s of Object.values(p.sections)) s.inputHash = p.inputHash;
    expect(
      annualInput(reference, p, { model: limits.model, provider }).cacheKey,
    ).not.toBe(original.cacheKey);
    expect(
      annualInput(reference, parsed(), { model: 'other', provider }).cacheKey,
    ).not.toBe(original.cacheKey);
    expect(
      annualInput(reference, parsed(), {
        model: limits.model,
        provider: provider + '/other',
      }).cacheKey,
    ).not.toBe(original.cacheKey);
    expect(original.identity).toEqual(
      expect.objectContaining({
        parserVersion: 'items-v3',
        promptVersion: 'annual-research-v2-basic',
        schemaVersion: 'annual-research-schema-v1',
        sourceHash,
      }),
    );
  });
  it.each(['GOOGL', 'AAPL', 'MSFT', 'KO'])(
    'builds full allowed-section input from existing local 10-K fixture: %s',
    (ticker) => {
      const dir = join(__dirname, 'fixtures/debt-filings');
      const manifest = JSON.parse(
        readFileSync(join(dir, 'manifest.json'), 'utf8'),
      ) as {
        ticker: string;
        accessionNumber: string;
        sourceUrl: string;
        reportDate: string;
        filingDate: string;
        file: string;
      }[];
      const m = manifest.find((m) => m.ticker === ticker)!;
      const f = referenceFromSource(m, '10-K');
      const html = gunzipSync(readFileSync(join(dir, m.file))).toString();
      const parsed = parseFilingSections(html, {
        filingType: '10-K',
        identity: { ...m, cik: f.cik, filingType: '10-K' },
      });
      const i = annualInput(f, parsed, { model: limits.model, provider });
      const plan = planAnnualInput(config(), i);
      expect(
        plan.paragraphs.every((p) => /^(Item 1|Item 1A|Item 7):/.test(p.id)),
      ).toBe(true);
      expect(i.paragraphs.length).toBe(
        ANNUAL_RESEARCH_ITEMS.reduce(
          (n, id) => n + parsed.sections[id].paragraphs.length,
          0,
        ),
      );
      expect(plan.prompt).not.toContain('Item 8:p');
    },
  );
});

describe('one-call transport, budget, checkpoints and failure protection', () => {
  it('uses the verified maximum output capacity with one request and one usage ledger, and reuses checkpoint without a paid retry', async () => {
    jest.mocked(generateText).mockResolvedValue(response() as never);
    const cp = checkpoint();
    const model = new AnnualResearchModel(
      config({
        AI_MAX_OUTPUT_TOKENS: '32000',
        AI_MAX_OUTPUT_TOKENS_ITEM_7: '8000',
      }),
    );
    const first = await model.generate(
      input(),
      cp,
      new AbortController().signal,
      async () => {},
    );
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(jest.mocked(generateText).mock.calls[0][0]).toEqual(
      expect.objectContaining({ maxOutputTokens: 200000, maxRetries: 0 }),
    );
    expect(first.usage.newRequests).toBe(1);
    expect(first.usage.knownInputTokens).toBe(101);
    const second = await model.generate(
      input(),
      cp,
      new AbortController().signal,
      async () => {},
    );
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(second.usage.newRequests).toBe(0);
    expect(second.usage.historicalKnownOutputTokens).toBe(202);
  });
  it.each(['length', 'error', 'content-filter'])(
    'does not checkpoint/publish incomplete unified output: %s',
    (reason) => {
      jest
        .mocked(generateText)
        .mockResolvedValue(response(answer(), reason) as never);
      const cp = checkpoint();
      const model = new AnnualResearchModel(config());
      return expect(
        model.generate(
          input(),
          cp,
          new AbortController().signal,
          async () => {},
        ),
      )
        .rejects.toThrow('未自动重试')
        .then(() => {
          expect(cp.read().steps['whole-item'].status).toBe('failed');
          expect(cp.read().attempts[0].inputTokens).toBe(101);
          expect(generateText).toHaveBeenCalledTimes(1);
        });
    },
  );
  it('records a JSON decoding failure with usage when supplied by the SDK', async () => {
    const error = Object.assign(new Error('JSON decoding failed'), {
      usage: { inputTokens: 80, outputTokens: 90 },
      response: { modelId: limits.model, id: 'failed-response' },
    });
    jest.mocked(generateText).mockRejectedValue(error);
    const cp = checkpoint();
    await expect(
      new AnnualResearchModel(config()).generate(
        input(),
        cp,
        new AbortController().signal,
        async () => {},
      ),
    ).rejects.toThrow('JSON decoding failed');
    expect(cp.read().attempts[0]).toEqual(
      expect.objectContaining({
        status: 'failed',
        inputTokens: 80,
        outputTokens: 90,
      }),
    );
  });
  it('retains unknown billing status on timeout/network failure with no automatic retry', async () => {
    jest
      .mocked(generateText)
      .mockRejectedValue(new Error('connection lost mock-key-not-real'));
    const cp = checkpoint();
    await expect(
      new AnnualResearchModel(config()).generate(
        input(),
        cp,
        new AbortController().signal,
        async () => {},
      ),
    ).rejects.toThrow('[REDACTED]');
    expect(cp.read().attempts[0].status).toBe('unknown');
    expect(generateText).toHaveBeenCalledTimes(1);
  });
  it('fails before an AI request when limits are unknown or insufficient; never truncates input', async () => {
    for (const profile of [
      '{}',
      JSON.stringify({ ...limits, model: 'different' }),
      JSON.stringify({ ...limits, maxInputTokens: 100 }),
      JSON.stringify({ ...limits, contextWindow: 1000 }),
    ]) {
      await expect(
        new AnnualResearchModel(
          config({ AI_MODEL_LIMITS_JSON: profile }),
        ).generate(
          input(),
          checkpoint(),
          new AbortController().signal,
          async () => {},
        ),
      ).rejects.toThrow();
    }
    expect(generateText).not.toHaveBeenCalled();
  });
  it('uses explicit supplemental block scopes and invalidates checkpoint when the source identity changes', async () => {
    jest
      .mocked(generateText)
      .mockResolvedValue(
        response({ operatingAnalysis: { outlook: [] } }) as never,
      );
    const cp = checkpoint();
    const model = new AnnualResearchModel(config());
    await model.generate(
      input(),
      cp,
      new AbortController().signal,
      async () => {},
      ['outlook'],
    );
    const options = jest.mocked(generateText).mock.calls[0][0];
    expect(options.prompt).toContain('Item 7:p1');
    expect(options.prompt).not.toContain('Item 1:p1');
    const changed = input();
    changed.identity.sourceHash = 'f'.repeat(64);
    changed.cacheKey = 'b'.repeat(64);
    await model.generate(
      changed,
      cp,
      new AbortController().signal,
      async () => {},
      ['outlook'],
    );
    expect(generateText).toHaveBeenCalledTimes(2);
  });
});

function environment() {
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
      findMany: jest.fn(async () =>
        [...summaries.values()]
          .filter((r) => r.section === 'annualResearch')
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
    discover: jest.fn().mockResolvedValue({ annual: reference }),
    cachedDiscovery: jest.fn().mockResolvedValue({ annual: reference }),
    archivedDocument: jest.fn().mockResolvedValue(null),
    sections: jest.fn().mockResolvedValue(parsed()),
    cachedDocument: jest.fn().mockResolvedValue({ hash: sourceHash }),
    cachedSections: jest.fn().mockResolvedValue(parsed()),
  };
  const model = new AnnualResearchModel(config());
  const service = new AnnualResearchService(
    db as unknown as PrismaService,
    files as unknown as SecFilingsService,
    model,
  );
  return { db, files, service, summaries, tasks, model };
}
describe('Annual Research publication, cache isolation and legacy read adapters', () => {
  it('does not replay an unknown paid outcome automatically, even after a policy key changes', async () => {
    const e = environment();
    jest
      .mocked(generateText)
      .mockRejectedValueOnce(new Error('upstream outcome unknown'));
    await expect(
      e.service.generate(reference.cik, undefined, undefined, true),
    ).rejects.toThrow();
    const calls = jest.mocked(generateText).mock.calls.length;
    const changed = { ...input(), cacheKey: 'new-policy-key' };
    jest.spyOn(e.service, 'prepare').mockResolvedValue(changed);
    await expect(
      e.service.generate(reference.cik, undefined, undefined, true),
    ).rejects.toThrow('待核查');
    expect(generateText).toHaveBeenCalledTimes(calls);
    expect(e.summaries.size).toBe(0);
  });
  it('uses an accession-wide lease across different generation identities', async () => {
    const e = environment(),
      first = input();
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest
      .spyOn(e.service, 'prepare')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ ...first, cacheKey: 'another-version' });
    jest.mocked(generateText).mockImplementationOnce(async () => {
      entered();
      await wait;
      return response() as never;
    });
    const pending = e.service.generate(reference.cik);
    await started;
    try {
      await expect(e.service.generate(reference.cik)).rejects.toThrow(
        '正在执行',
      );
      expect(generateText).toHaveBeenCalledTimes(1);
    } finally {
      release();
    }
    expect((await pending).record.status).toBe('READY');
  });

  it('publishes seven independent blocks and one usage owner, preserving all old rows', async () => {
    const e = environment();
    const old = { section: 'business', id: 'legacy' } as AiSummary;
    e.summaries.set('legacy', old);
    jest.mocked(generateText).mockResolvedValue(response() as never);
    const result = await e.service.generate(reference.cik);
    expect(result.record.status).toBe('READY');
    expect(e.summaries.size).toBe(9);
    expect(e.summaries.get('legacy')).toEqual(old);
    const children = [...e.summaries.values()].filter((r) =>
      r.section.startsWith('annualResearch.'),
    );
    expect(children).toHaveLength(7);
    for (const child of children)
      expect(child.usage).toEqual(
        expect.objectContaining({ usageOwnerId: result.usageOwnerId }),
      );
    expect((await e.service.generate(reference.cik)).cached).toBe(true);
    expect(generateText).toHaveBeenCalledTimes(1);
    const passiveCalls = e.files.discover.mock.calls.length;
    const business = await e.service.adapt(reference.cik, 'business', null);
    expect(
      (business?.summaryJson as unknown as { groups: unknown[] }).groups,
    ).toHaveLength(3);
    const management = await e.service.adapt(reference.cik, 'management', null);
    expect(
      (
        management?.summaryJson as unknown as {
          capitalAllocation: { source: { accessionNumber: string } };
        }
      ).capitalAllocation.source.accessionNumber,
    ).toBe(reference.accessionNumber);
    expect(e.files.discover).toHaveBeenCalledTimes(passiveCalls);
    expect(generateText).toHaveBeenCalledTimes(1);
  });
  it('publishes good blocks despite sibling failure and requires explicit same-identity supplementation', async () => {
    const e = environment();
    const a = answer();
    a.operatingAnalysis.outlook[0].text = 42 as never;
    jest.mocked(generateText).mockResolvedValue(response(a) as never);
    const first = await e.service.generate(reference.cik);
    expect(first.record.status).toBe('PARTIAL');
    expect(first.record.blocks.outlook.status).toBe('INVALID');
    expect(first.record.blocks.performance.status).toBe('VALID');
    expect(
      [...e.summaries.values()].filter((r) =>
        r.section.startsWith('annualResearch.'),
      ),
    ).toHaveLength(6);
    await e.service.generate(reference.cik);
    expect(generateText).toHaveBeenCalledTimes(1);
    await expect(
      e.service.generate(reference.cik, {
        cacheKey: 'f'.repeat(64),
        blocks: ['outlook'],
      }),
    ).rejects.toThrow('同一申报');
    jest.mocked(generateText).mockResolvedValue(
      response({
        operatingAnalysis: { outlook: [] },
        businessModel: { groups: 'do not overwrite validated siblings' },
      }) as never,
    );
    const fixed = await e.service.generate(reference.cik, {
      cacheKey: first.record.cacheKey,
      blocks: ['outlook', 'businessModel'],
    });
    expect(fixed.record.status).toBe('READY');
    expect(fixed.record.blocks.businessModel).toEqual(
      first.record.blocks.businessModel,
    );
    const businessChild = [...e.summaries.values()].find(
      (r) => r.section === 'annualResearch.businessModel',
    )!;
    businessChild.updatedAt = new Date('2026-02-06T00:00:00Z');
    expect(
      (await e.service.adapt(reference.cik, 'business', null))?.updatedAt,
    ).toEqual(businessChild.updatedAt);
    expect(generateText).toHaveBeenCalledTimes(2);
    const parent = [...e.summaries.values()].find(
      (r) => r.section === 'annualResearch',
    )!;
    expect(parent.usage).toEqual(
      expect.objectContaining({
        newRequests: 1,
        historicalKnownInputTokens: 101,
        knownInputTokens: 101,
      }),
    );
  });
  it('keeps good blocks after a failed supplement and never publishes a truncated whole response', async () => {
    const e = environment();
    jest
      .mocked(generateText)
      .mockResolvedValue(
        response({ businessModel: answer().businessModel }) as never,
      );
    const first = await e.service.generate(reference.cik);
    jest
      .mocked(generateText)
      .mockResolvedValue(response(answer(), 'length') as never);
    await expect(
      e.service.generate(reference.cik, {
        cacheKey: first.record.cacheKey,
        blocks: ['outlook'],
      }),
    ).rejects.toThrow('OUTPUT_TRUNCATED');
    expect(
      (await e.service.read(reference.cik))?.record.blocks.businessModel.status,
    ).toBe('VALID');
    expect(
      [...e.summaries.values()].find((r) => r.section === 'annualResearch')
        ?.summaryJson,
    ).toEqual(first.record);
  });
  it('blocks duplicate tasks and stale workers and does not publish if the source changes during generation', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response() as never);
    e.db.aiTask.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(e.service.generate(reference.cik)).rejects.toThrow('正在执行');
    expect(generateText).not.toHaveBeenCalled();
    e.files.cachedDocument.mockResolvedValue({ hash: 'changed' });
    await expect(e.service.generate(reference.cik)).rejects.toThrow(
      'hash发生变化',
    );
    expect(e.summaries.size).toBe(0);
  });
  it('fences publication when a lease is lost after generation', async () => {
    const e = environment();
    jest.mocked(generateText).mockImplementationOnce(async () => {
      const task = [...e.tasks.values()][0];
      task.token = 'another-worker';
      return response() as never;
    });
    await expect(e.service.generate(reference.cik)).rejects.toThrow();
    expect(e.summaries.size).toBe(0);
  });
  it('marks stale and model-incompatible caches unavailable without touching the old business summary', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response() as never);
    await e.service.generate(reference.cik);
    const legacy = { id: 'old', filingDate: '2026-02-05' } as AiSummary;
    e.files.cachedSections.mockResolvedValue(null);
    expect(await e.service.read(reference.cik)).toBeNull();
    expect(await e.service.adapt(reference.cik, 'business', legacy)).toBe(
      legacy,
    );
    expect(generateText).toHaveBeenCalledTimes(1);
  });
  it('recovers publication failure from the persisted checkpoint without billing the same response twice', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response() as never);
    e.db.aiSummary.upsert.mockRejectedValueOnce(
      new Error('publication database failure'),
    );
    await expect(e.service.generate(reference.cik)).rejects.toThrow(
      'publication database failure',
    );
    expect(e.summaries.size).toBe(0);
    const result = await e.service.generate(reference.cik);
    expect(result.record.status).toBe('READY');
    expect(generateText).toHaveBeenCalledTimes(1);
    const parent = [...e.summaries.values()].find(
      (r) => r.section === 'annualResearch',
    )!;
    expect(parent.usage).toEqual(
      expect.objectContaining({
        newRequests: 0,
        historicalKnownInputTokens: 101,
      }),
    );
  });
  it('returns legacy-compatible endpoints using validated annual data without SEC or AI requests', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response() as never);
    await e.service.generate(reference.cik);
    const before = e.files.discover.mock.calls.length;
    const api = new AiResearchService(
      e.db as unknown as PrismaService,
      {} as SecService,
      {} as SecClient,
      {} as SummaryModel,
      undefined,
      e.files as unknown as SecFilingsService,
      e.service,
    );
    const state = await api.state(reference.cik, 'business');
    expect(state.status).toBe('READY');
    expect(state.summary?.section).toBe('business');
    expect(
      (state.summary?.summaryJson as unknown as { groups: unknown[] }).groups,
    ).toHaveLength(3);
    expect(e.files.discover).toHaveBeenCalledTimes(before);
    expect(generateText).toHaveBeenCalledTimes(1);
  });
  it('keeps independently valid blocks available if a sibling cache payload is corrupted', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response() as never);
    await e.service.generate(reference.cik);
    const parent = [...e.summaries.values()].find(
      (r) => r.section === 'annualResearch',
    )!;
    const value = parent.summaryJson as unknown as {
      blocks: { outlook: { data: unknown } };
    };
    value.blocks.outlook.data = 'corrupted';
    const read = await e.service.read(reference.cik);
    expect(read?.record.status).toBe('PARTIAL');
    expect(read?.record.blocks.outlook.status).toBe('INVALID');
    expect(read?.record.blocks.businessModel.status).toBe('VALID');
  });
  it('does not relabel legacy evidence as current source when an annual capital block is unavailable', async () => {
    const e = environment();
    const a = answer();
    (
      a.capitalAllocation.reinvestment as unknown as {
        investmentAreas: unknown;
      }
    ).investmentAreas = 'invalid';
    jest.mocked(generateText).mockResolvedValue(response(a) as never);
    await e.service.generate(reference.cik);
    const legacyCapital = emptyCapitalInformation();
    legacyCapital.reinvestment.investmentAreas = [
      {
        kind: 'fact',
        text: '旧版来源内容。',
        evidence: [
          {
            paragraphId: 'Item 7:old',
            quote: 'old source evidence not in new input',
          },
        ],
      },
    ];
    const legacy = {
      filingDate: metadata.filingDate,
      accessionNumber: metadata.accessionNumber,
      summaryJson: { groups: [], capitalAllocation: legacyCapital },
    } as unknown as AiSummary;
    const adapted = await e.service.adapt(reference.cik, 'management', legacy);
    const capital = (
      adapted!.summaryJson as unknown as {
        capitalAllocation: typeof legacyCapital;
      }
    ).capitalAllocation;
    expect(capital.reinvestment.investmentAreas).toEqual([]);
    expect(capital.coverageReason).toContain('旧研究独立保留');
    expect(legacyCapital.reinvestment.investmentAreas).toHaveLength(1);
    expect(
      (adapted!.usage as { usageOwnerId: string }).usageOwnerId,
    ).toBeDefined();
  });
  it('does not present the previous annual result as the newly discovered annual baseline', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response() as never);
    await e.service.generate(reference.cik);
    const retained = e.summaries.size;
    e.files.cachedDiscovery.mockResolvedValue({
      annual: {
        ...reference,
        accessionNumber: '0001652044-27-000001',
        reportDate: '2026-12-31',
      },
    });
    e.db.aiTask.findFirst.mockResolvedValue(null);
    expect(await e.service.read(reference.cik)).toBeNull();
    expect((await e.service.state(reference.cik)).status).toBe('NOT_GENERATED');
    expect(e.summaries.size).toBe(retained);
    expect(generateText).toHaveBeenCalledTimes(1);
  });
  it('does not display a historical generation error over an accepted READY revision', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response() as never);
    await e.service.generate(reference.cik);
    e.db.aiTask.findFirst.mockResolvedValue({
      id: 'historical-attempt',
      status: 'FAILED',
      error: '部分业务块缺失或校验失败，请显式补充',
    } as never);
    const state = await e.service.state(reference.cik);
    expect(state.status).toBe('READY');
    expect(state.error).toBeNull();
    expect(state.record?.blocks.performance.status).toBe('VALID');
    expect(generateText).toHaveBeenCalledTimes(1);
  });
  it('reuses valid earlier model generations but rejects mismatched source sections', async () => {
    const e = environment();
    jest.mocked(generateText).mockResolvedValue(response() as never);
    await e.service.generate(reference.cik);
    const otherModel = new AnnualResearchService(
      e.db as unknown as PrismaService,
      e.files as unknown as SecFilingsService,
      new AnnualResearchModel(config({ AI_MODEL: 'another-model' })),
    );
    expect((await otherModel.read(reference.cik))?.record.status).toBe('READY');
    const p = parsed();
    p.inputHash = 'f'.repeat(64);
    for (const section of Object.values(p.sections))
      section.inputHash = p.inputHash;
    e.files.cachedSections.mockResolvedValue(p);
    expect((await e.service.state(reference.cik)).status).toBe('STALE');
    expect(generateText).toHaveBeenCalledTimes(1);
  });
  it('registers the annual service/controller alongside the unchanged legacy workflow without starting workers or fetching data', async () => {
    const e = environment();
    const client = { getJson: jest.fn(), getText: jest.fn() };
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
        }),
        AiResearchModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(e.db)
      .overrideProvider(SecClient)
      .useValue(client)
      .compile();
    try {
      expect(module.get(AnnualResearchService)).toBeDefined();
      expect(module.get(AnnualResearchController)).toBeDefined();
      expect(module.get(AiResearchService)).toBeDefined();
      expect(client.getText).not.toHaveBeenCalled();
      expect(client.getJson).not.toHaveBeenCalled();
      expect(generateText).not.toHaveBeenCalled();
      expect(e.db.aiTask.upsert).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });
  it('does not report READY on malformed JSON and validates explicit supplement API inputs', async () => {
    const e = environment();
    jest
      .mocked(generateText)
      .mockResolvedValue(response('invalid JSON object') as never);
    await expect(e.service.generate(reference.cik)).rejects.toThrow(
      '完整JSON对象',
    );
    expect(e.summaries.size).toBe(0);
    const c = new AnnualResearchController(e.service);
    expect(() => c.state('GOOGL')).toThrow();
    expect(() =>
      c.supplement(reference.cik, { blocks: ['unknown'] }),
    ).toThrow();
    expect((await e.service.state(reference.cik)).status).toBe('FAILED');
  });
});
