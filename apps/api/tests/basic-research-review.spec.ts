import type { PrismaService } from '../src/modules/prisma/prisma.service';
import type { SecFilingsService } from '../src/modules/sec/sec-filings.service';
import {
  reviewStoredResearch,
  readBasicResearchReview,
} from '../src/modules/ai-research/basic-research-review';
import { digest } from '../src/modules/ai-research/generation-checkpoint';
import { originalInput } from '../src/modules/ai-research/material-events-revalidation';
jest.mock('../src/modules/ai-research/material-events-revalidation', () => ({
  originalInput: jest.fn(),
}));
function environment() {
  const identity = {
    cik: '0001652044',
    accessionNumber: '0001652044-26-123456',
    formType: '8-K',
    reportDate: '2026-01-01',
    filingDate: '2026-01-02',
    primaryDocument: 'event.htm',
    sourceUrl:
      'https://www.sec.gov/Archives/edgar/data/1652044/000165204426123456/event.htm',
    sourceHash: 'raw-hash',
    parserVersion: 'items-v3-8k-v2',
    promptVersion: 'original-prompt',
    schemaVersion: 'original-schema',
    validationHash: 'original-validation',
    model: 'original-model',
    provider: 'offline-provider',
  };
  const key = digest(identity),
    taskId = `${identity.cik}:materialEvents:${key}`;
  const output = {
    events: [],
    noEventsReason: '输入范围未识别重大事项',
    noEventsEvidence: [],
  };
  const source = {
    id: 'original',
    companyCik: identity.cik,
    accessionNumber: identity.accessionNumber,
    section: 'materialEvents',
    promptVersion: `material-events-v1:${key}`,
    model: identity.model,
    filingType: '8-K',
    filingDate: identity.filingDate,
    sourceUrl: identity.sourceUrl,
    summaryJson: {
      version: 1,
      identity,
      cacheKey: key,
      status: 'FAILED',
      blocks: {},
    },
    usage: { inputTokens: 100, outputTokens: 50 },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const cpIdentity = {
    ...identity,
    cacheKey: key,
    researchType: 'materialEvents',
    schemaHash: identity.validationHash,
  };
  const task = {
    id: taskId,
    companyCik: identity.cik,
    section: 'materialEvents',
    status: 'FAILED',
    progress: {
      version: 1,
      identity: cpIdentity,
      identityHash: digest(cpIdentity),
      plan: [{ index: 1, inputHash: 'original-request', paragraphIds: [] }],
      steps: {
        'whole-item': {
          inputHash: 'original-request',
          status: 'succeeded',
          output,
          outputHash: digest(output),
        },
      },
      attempts: [],
    },
  };
  const revisions: Record<string, unknown>[] = [];
  const summaries = {
    findFirstOrThrow: jest.fn(async () => source),
    findUniqueOrThrow: jest.fn(async () => source),
    findFirst: jest.fn(async () => revisions.at(-1) ?? null),
    upsert: jest.fn(async ({ create }) => {
      const existing = revisions.find(
        (r) => r.promptVersion === create.promptVersion,
      );
      if (!existing) revisions.push({ ...create, id: 'revision' });
      return existing ?? revisions.at(-1);
    }),
  };
  const tasks = {
    findUniqueOrThrow: jest.fn(async () => task),
    findFirst: jest.fn(async () => null),
  };
  const db = {
    aiSummary: summaries,
    aiTask: tasks,
    $transaction: jest.fn(async (fn) =>
      fn({ aiSummary: summaries, aiTask: tasks }),
    ),
  } as unknown as PrismaService;
  const files = {} as SecFilingsService;
  jest
    .mocked(originalInput)
    .mockResolvedValue({
      original: source.summaryJson,
      input: { paragraphs: [], cacheKey: key, identity },
    } as never);
  return {
    db,
    files,
    source,
    task,
    key,
    identity,
    revisions,
    summaries,
    tasks,
  };
}
it('locally publishes without overwriting generation identity, Usage or checkpoint, and repeats idempotently', async () => {
  const e = environment(),
    before = structuredClone({ source: e.source, task: e.task });
  const dry = await reviewStoredResearch(
    e.db,
    e.files,
    e.identity.cik,
    'materialEvents',
    e.key,
  );
  expect(dry.newAIRequests).toBe(0);
  expect(e.revisions).toHaveLength(0);
  await reviewStoredResearch(
    e.db,
    e.files,
    e.identity.cik,
    'materialEvents',
    e.key,
    { publish: true },
  );
  await reviewStoredResearch(
    e.db,
    e.files,
    e.identity.cik,
    'materialEvents',
    e.key,
    { publish: true },
  );
  expect(e.revisions).toHaveLength(1);
  expect({ source: e.source, task: e.task }).toEqual(before);
  const read = await readBasicResearchReview(
    e.db,
    e.files,
    e.identity.cik,
    'materialEvents',
    e.identity.accessionNumber,
  );
  expect(read?.record.status).toBe('READY');
  expect(read?.record.identity).toEqual(e.identity);
  expect(read?.usage).toEqual(before.source.usage);
  expect(e.revisions[0].usage).toMatchObject({
    newRequests: 0,
    usageOwnerId: 'original',
  });
});
it('rejects mismatched filing identity, tampered output and incomplete checkpoints', async () => {
  const e = environment();
  e.source.companyCik = '0000000001';
  await expect(
    reviewStoredResearch(
      e.db,
      e.files,
      e.identity.cik,
      'materialEvents',
      e.key,
      { publish: true },
    ),
  ).rejects.toThrow('身份');
  e.source.companyCik = e.identity.cik;
  e.task.progress.steps['whole-item'].output.noEventsReason = 'tampered';
  await expect(
    reviewStoredResearch(
      e.db,
      e.files,
      e.identity.cik,
      'materialEvents',
      e.key,
      { publish: true },
    ),
  ).rejects.toThrow('checkpoint');
  expect(e.revisions).toHaveLength(0);
});
it('refuses publication while a generation lease is active and detects revision tampering on read', async () => {
  const e = environment();
  e.tasks.findFirst.mockResolvedValueOnce({ id: 'active' } as never);
  await expect(
    reviewStoredResearch(
      e.db,
      e.files,
      e.identity.cik,
      'materialEvents',
      e.key,
      { publish: true },
    ),
  ).rejects.toThrow('生成中');
  await reviewStoredResearch(
    e.db,
    e.files,
    e.identity.cik,
    'materialEvents',
    e.key,
    { publish: true },
  );
  (e.revisions[0].summaryJson as { status: string }).status = 'PARTIAL';
  await expect(
    readBasicResearchReview(
      e.db,
      e.files,
      e.identity.cik,
      'materialEvents',
      e.identity.accessionNumber,
    ),
  ).rejects.toThrow('hash');
});
