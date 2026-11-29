import type {
  AnnualResearchRecord,
  QuarterlyResearchRecord,
  MaterialEventsRecord,
} from '@company-research/shared';
import type { QuarterlyInput } from './quarterly-research-input';
import type { MaterialEventsInput } from './material-events-input';
import type { AiSummary, Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { SecFilingsService } from '../sec/sec-filings.service';
import { referenceFromSource } from '../sec/filing-identity';
import { digest, readGenerationCheckpoint } from './generation-checkpoint';
import { generationDocument } from './research-source-compatibility';
import { parseFilingSections } from './filing-sections';
import { annualInput } from './annual-research-input';
import { quarterlyInput } from './quarterly-research-input';
import { validateAnnualBlocks } from './annual-research-schema';
import { validateQuarterlyBlocks } from './quarterly-research-schema';
import { validateMaterialBatch } from './material-events-schema';
import { originalInput } from './material-events-revalidation';
import {
  BASIC_RESEARCH_POLICY,
  locateResearchReferences,
} from './basic-research-validation';
type ResearchRecords = {
  annualResearch: AnnualResearchRecord;
  quarterlyResearch: QuarterlyResearchRecord;
  materialEvents: MaterialEventsRecord;
};
type Kind = keyof ResearchRecords;
type StoredRecord = ResearchRecords[Kind];
interface ReviewMetadata {
  reviewId: string;
  reviewedAt: string;
  policyVersion: string;
  sourceSummaryId: string;
  sourceSummaryHash: string;
  sourceTaskId: string;
  sourceOutputHash: string;
  publishedDataHash: string;
}

export interface BasicReviewOptions {
  publish?: boolean;
  amendments?: {
    path: string;
    beforeHash: string;
    value: unknown;
    reason: string;
    evidence: { paragraphId: string; quote: string }[];
  }[];
  excludedEvents?: { index: number; reason: string }[];
}
const json = (v: unknown) =>
  JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
/** A local publication revision, not a new generation. No model, transport, SEC fetch or task retry. */
async function context(
  db: PrismaService,
  files: SecFilingsService,
  source: AiSummary,
  kind: Kind,
) {
  const original = source.summaryJson as unknown as StoredRecord,
    i = original?.identity;
  if (
    !i ||
    i.cik !== source.companyCik ||
    i.accessionNumber !== source.accessionNumber ||
    digest(i) !== original.cacheKey ||
    i.model !== source.model ||
    i.sourceUrl !== source.sourceUrl ||
    i.filingDate !== source.filingDate ||
    i.formType !== source.filingType
  )
    throw Error('原始生成与申报身份不一致');
  if (kind === 'materialEvents')
    return { original, input: (await originalInput(db, files, source)).input };
  const form = kind === 'annualResearch' ? '10-K' : '10-Q';
  const f = referenceFromSource(i, form),
    doc = await generationDocument(files, f, i.sourceHash);
  if (!doc || doc.hash !== i.sourceHash)
    throw Error('原文hash不一致或本地原文缺失');
  const parsed = parseFilingSections(doc.html, {
    filingType: form,
    identity: { ...f, reportDate: f.reportDate!, filingType: form },
  });
  if (parsed.parserVersion !== i.parserVersion) throw Error('解析身份不一致');
  const model = { model: i.model, provider: i.provider };
  const input =
    form === '10-K'
      ? annualInput(f, parsed, model, doc.html)
      : quarterlyInput(f, parsed, model, doc.html);
  return {
    original,
    input: { ...input, identity: i, cacheKey: original.cacheKey },
  };
}
export async function reviewStoredResearch(
  db: PrismaService,
  files: SecFilingsService,
  cik: string,
  kind: Kind,
  key: string,
  options: BasicReviewOptions = {},
) {
  const source = await db.aiSummary.findFirstOrThrow({
    where: {
      companyCik: cik,
      section: kind,
      promptVersion: `${kind === 'annualResearch' ? 'annual-research' : kind === 'quarterlyResearch' ? 'quarterly-research' : 'material-events'}-v1:${key}`,
    },
  });
  const { original, input } = await context(db, files, source, kind);
  const taskId = `${cik}:${kind}:${key}`,
    task = await db.aiTask.findUniqueOrThrow({ where: { id: taskId } });
  if (
    task.companyCik !== cik ||
    task.section !== kind ||
    task.status === 'GENERATING'
  )
    throw Error('原始任务身份不一致或仍在执行');
  const cp = readGenerationCheckpoint(task.progress),
    step = cp.steps['whole-item'];
  if (
    digest(cp.identity) !== cp.identityHash ||
    cp.identity.cacheKey !== key ||
    cp.identity.sourceHash !== original.identity.sourceHash ||
    cp.identity.researchType !== kind ||
    cp.identity.model !== original.identity.model ||
    cp.identity.provider !== original.identity.provider ||
    cp.identity.schemaHash !== original.identity.validationHash ||
    cp.plan.length !== 1 ||
    step?.status !== 'succeeded' ||
    step.inputHash !== cp.plan[0].inputHash ||
    digest(step.output) !== step.outputHash
  )
    throw Error('原始checkpoint、原文hash或完整响应不一致');
  if (Object.entries(original.identity).some(([k, v]) => cp.identity[k] !== v))
    throw Error('checkpoint与原始生成身份不一致');
  const output = structuredClone(step.output) as Record<string, unknown>;
  for (const edit of options.amendments ?? []) {
    if (
      !edit.reason ||
      !/^(events|performance|outlookUpdate)\.\d+\.(status|kind|text|period|eventDate)$/.test(
        edit.path,
      )
    )
      throw Error('本地修订范围无效');
    const refs = locateResearchReferences(edit.evidence, input.paragraphs) as {
      paragraphId: string;
      quote: string;
      locationStatus?: string;
    }[];
    if (!refs.length || refs.some((e) => e.locationStatus !== 'AVAILABLE'))
      throw Error('本地修订依据无法定位');
    const keys = edit.path.split('.'),
      last = keys.pop()!;
    const target = keys.reduce<unknown>(
      (v, key) =>
        v && typeof v === 'object'
          ? (v as Record<string, unknown>)[key]
          : undefined,
      output,
    );
    const obj = target as Record<string, unknown>;
    if (!obj || digest(obj[last]) !== edit.beforeHash)
      throw Error('修订前内容指纹不一致');
    obj[last] = structuredClone(edit.value);
  }
  let blocks: Record<
    string,
    { status: string; data: unknown; errors: string[] }
  >;
  if (kind === 'annualResearch')
    blocks = validateAnnualBlocks(output, input.paragraphs);
  else if (kind === 'quarterlyResearch')
    blocks = validateQuarterlyBlocks(output, input as QuarterlyInput);
  else {
    const batch = validateMaterialBatch(output, input as MaterialEventsInput);
    for (const excluded of options.excludedEvents ?? []) {
      if (!excluded.reason || !batch.events[excluded.index])
        throw Error('排除条目无效');
      const e = batch.events[excluded.index];
      e.status = 'OMITTED';
      e.data = null;
      e.errors = [excluded.reason];
    }
    const remaining = batch.events.filter((e) => e.status !== 'OMITTED');
    blocks = {
      events: {
        status: remaining.every((e) => e.status === 'VALID')
          ? 'VALID'
          : remaining.some((e) => e.status === 'VALID')
            ? 'PARTIAL'
            : 'INVALID',
        data: batch,
        errors: remaining
          .filter((e) => e.status !== 'VALID')
          .flatMap((e) => e.errors),
      },
    };
  }
  const list = Object.values(blocks) as { status: string }[];
  const record = {
    ...original,
    blocks,
    status: list.every((b) => b.status === 'VALID')
      ? 'READY'
      : list.some((b) => ['VALID', 'PARTIAL'].includes(b.status))
        ? 'PARTIAL'
        : 'FAILED',
  };
  const fields = {
    policyVersion: BASIC_RESEARCH_POLICY,
    method: 'LOCAL_STRUCTURE_REVIEW',
    sourceSummaryId: source.id,
    sourceSummaryHash: digest(source.summaryJson),
    sourceTaskId: taskId,
    sourceCacheKey: key,
    sourceOutputHash: step.outputHash,
    publishedDataHash: digest(record),
    amendments: options.amendments ?? [],
    excludedEvents: options.excludedEvents ?? [],
    newAIRequests: 0,
  };
  const reviewId = digest(fields),
    published = {
      ...record,
      basicReview: {
        ...fields,
        reviewId,
        reviewedAt: new Date().toISOString(),
      },
    };
  if (options.publish)
    await db.$transaction(async (tx) => {
      const current = await tx.aiSummary.findUniqueOrThrow({
        where: { id: source.id },
      });
      if (digest(current.summaryJson) !== fields.sourceSummaryHash)
        throw Error('原始结果已变化');
      const active = await tx.aiTask.findFirst({
        where: {
          companyCik: cik,
          section: kind,
          status: 'GENERATING',
          leaseUntil: { gt: new Date() },
        },
      });
      if (active) throw Error('研究生成中，不发布本地修订');
      const {
        id: _id,
        createdAt: _created,
        updatedAt: _updated,
        ...base
      } = source;
      void _id;
      void _created;
      void _updated;
      const data = {
        ...base,
        section: `${kind}.basic-review`,
        promptVersion: `${BASIC_RESEARCH_POLICY}:${reviewId}`,
        summaryJson: json(published),
        usage: json({
          usageOwnerId: source.id,
          newRequests: 0,
          operation: 'LOCAL_STRUCTURE_REVIEW',
        }),
      };
      await tx.aiSummary.upsert({
        where: {
          companyCik_accessionNumber_section_promptVersion: {
            companyCik: cik,
            accessionNumber: source.accessionNumber,
            section: data.section,
            promptVersion: data.promptVersion,
          },
        },
        create: data,
        update: {},
      });
    });
  return {
    record: published,
    published: Boolean(options.publish),
    newAIRequests: 0,
    usageOwnerId: source.id,
  };
}
export async function readBasicResearchReview<K extends Kind>(
  db: PrismaService,
  files: SecFilingsService,
  cik: string,
  kind: K,
  accessionNumber: string,
) {
  const row = await db.aiSummary.findFirst({
    where: {
      companyCik: cik,
      section: `${kind}.basic-review`,
      accessionNumber,
    },
    orderBy: { createdAt: 'desc' },
  });
  if (!row || row.section !== `${kind}.basic-review`) return null;
  const { basicReview: meta, ...record } =
    row.summaryJson as unknown as StoredRecord & {
      basicReview: ReviewMetadata;
    };
  const { reviewId, reviewedAt: _at, ...fields } = meta ?? {};
  void _at;
  if (
    digest(fields) !== reviewId ||
    fields.publishedDataHash !== digest(record) ||
    fields.policyVersion !== BASIC_RESEARCH_POLICY
  )
    throw Error('本地结构复核记录hash不一致');
  const source = await db.aiSummary.findUniqueOrThrow({
    where: { id: fields.sourceSummaryId },
  });
  if (
    source.companyCik !== cik ||
    source.accessionNumber !== accessionNumber ||
    source.section !== kind ||
    digest(source.summaryJson) !== fields.sourceSummaryHash
  )
    throw Error('本地复核来源身份不一致');
  const checked = await context(db, files, source, kind);
  const task = await db.aiTask.findUniqueOrThrow({
    where: { id: fields.sourceTaskId },
  });
  const cp = readGenerationCheckpoint(task.progress),
    step = cp.steps['whole-item'];
  if (
    step?.status !== 'succeeded' ||
    step.outputHash !== fields.sourceOutputHash ||
    digest(step.output) !== step.outputHash
  )
    throw Error('原始响应已变化');
  return {
    record: {
      ...record,
      basicReview: meta,
    } as unknown as ResearchRecords[K] & { basicReview: ReviewMetadata },
    input: checked.input,
    usage: source.usage,
    usageOwnerId: source.id,
  };
}
