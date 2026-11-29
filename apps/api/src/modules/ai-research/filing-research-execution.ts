import { BadRequestException, ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AiSummary, Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { SecFilingsService } from '../sec/sec-filings.service';
import { referenceFromSource } from '../sec/filing-identity';
import { ManagementLease, MANAGEMENT_LEASE_MS } from './management-lease';
import { usageOwnerId } from './annual-research-cache';
import type { CheckpointIO } from './generation-checkpoint';
export interface ResearchExecutionInput {
  identity: {
    cik: string;
    accessionNumber: string;
    formType: '10-K' | '10-Q' | '8-K';
    reportDate: string | null;
    filingDate: string;
    sourceUrl: string;
    sourceHash: string;
    parserVersion: string;
    model: string;
    provider: string;
    validationHash: string;
  };
  cacheKey: string;
}
export interface ResearchBlockState {
  status: 'VALID' | 'INVALID' | 'MISSING' | 'PARTIAL';
  data: unknown;
  errors: string[];
}
export interface ResearchRecord<K extends string> {
  blocks: Record<K, ResearchBlockState>;
  status: 'READY' | 'PARTIAL' | 'FAILED';
}
type SummaryWhere = {
  companyCik_accessionNumber_section_promptVersion: {
    companyCik: string;
    accessionNumber: string;
    section: string;
    promptVersion: string;
  };
};
export interface FilingResearchPolicy<I, K extends string, R> {
  section: 'annualResearch' | 'quarterlyResearch' | 'materialEvents';
  keys: readonly K[];
  storageVersion(key: string): string;
  summaryWhere(input: I, section?: string): SummaryWhere;
  validRecord(row: AiSummary | null, input: I): R | null;
  validate(
    value: unknown,
    targets: readonly K[],
  ): Record<K, ResearchBlockState>;
  record(blocks: Record<K, ResearchBlockState>): R;
  merge?(
    checked: Record<K, ResearchBlockState>,
    existing: R | null,
    targets: readonly K[],
  ): Record<K, ResearchBlockState>;
  children?(record: R): { section: string; block: string; data: unknown }[];
  verifySources?(): Promise<void>;
}
const json = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
/** Shared lease/fencing and block-level publication; filing-specific semantics stay in policy adapters. */
export async function executeFilingResearch<
  I extends ResearchExecutionInput,
  K extends string,
  R extends ResearchRecord<K>,
>(
  db: PrismaService,
  filings: SecFilingsService,
  model: {
    generate(
      input: I,
      io: CheckpointIO,
      signal: AbortSignal,
      renew: () => Promise<void>,
      targets: readonly K[],
    ): Promise<{ value: unknown; usage: unknown }>;
  },
  input: I,
  policy: FilingResearchPolicy<I, K, R>,
  supplement?: { cacheKey: string; blocks: K[] },
  automatic = false,
) {
  const cached = policy.validRecord(
    await db.aiSummary.findUnique({ where: policy.summaryWhere(input) }),
    input,
  );
  if (cached && !supplement)
    return {
      cached: true,
      record: cached,
      usageOwnerId: undefined as string | undefined,
    };
  // Accession-wide fencing also prevents simultaneous generation under different policy versions.
  const id = `${input.identity.cik}:${policy.section}:filing:${input.identity.accessionNumber}`;
  const token = randomUUID();
  await db.aiTask.upsert({
    where: { id },
    create: {
      id,
      companyCik: input.identity.cik,
      section: policy.section,
      status: 'NOT_GENERATED',
      leaseUntil: new Date(0),
    },
    update: {},
  });
  const claimed = await db.aiTask.updateMany({
    where: {
      id,
      leaseUntil: { lte: new Date() },
      ...(automatic ? { status: 'NOT_GENERATED' } : {}),
    },
    data: {
      status: 'GENERATING',
      token,
      leaseUntil: new Date(Date.now() + MANAGEMENT_LEASE_MS),
      progress: json({ identity: input.identity, cacheKey: input.cacheKey }),
      error: null,
    },
  });
  if (!claimed.count)
    throw new ConflictException(
      '该申报正在执行或已有待核查执行记录，不启动自动重复付费任务',
    );
  const guard = new ManagementLease(db, id, token);
  try {
    const result = await executeWithVersionLease(
      db,
      filings,
      model,
      input,
      {
        ...policy,
        verifySources: async () => {
          await policy.verifySources?.();
          await guard.renew();
        },
      },
      supplement,
    );
    await guard.settle();
    await db.aiTask.updateMany({
      where: { id, token, status: 'GENERATING' },
      data: {
        status: result.record.status,
        token: null,
        leaseUntil: new Date(0),
      },
    });
    return result;
  } catch (e) {
    await db.aiTask.updateMany({
      where: { id, token, status: 'GENERATING' },
      data: {
        status: 'FAILED',
        token: null,
        leaseUntil: new Date(0),
        error: e instanceof Error ? e.message.slice(0, 700) : '申报研究失败',
      },
    });
    throw e;
  } finally {
    await guard.dispose();
  }
}
async function executeWithVersionLease<
  I extends ResearchExecutionInput,
  K extends string,
  R extends ResearchRecord<K>,
>(
  db: PrismaService,
  filings: SecFilingsService,
  model: {
    generate(
      input: I,
      io: CheckpointIO,
      signal: AbortSignal,
      renew: () => Promise<void>,
      targets: readonly K[],
    ): Promise<{ value: unknown; usage: unknown }>;
  },
  input: I,
  policy: FilingResearchPolicy<I, K, R>,
  supplement?: { cacheKey: string; blocks: K[] },
) {
  const cik = input.identity.cik;
  if (
    supplement &&
    (supplement.cacheKey !== input.cacheKey ||
      !supplement.blocks.length ||
      new Set(supplement.blocks).size !== supplement.blocks.length ||
      supplement.blocks.some((k) => !policy.keys.includes(k)))
  )
    throw new BadRequestException(
      '局部补充必须绑定同一申报、原文hash、版本及模型身份',
    );
  const id = `${cik}:${policy.section}:${input.cacheKey}`,
    token = randomUUID();
  const previous = await db.aiSummary.findUnique({
    where: policy.summaryWhere(input),
  });
  const old = policy.validRecord(previous, input);
  const requested = supplement
    ? supplement.blocks.filter((k) => old?.blocks[k].status !== 'VALID')
    : policy.keys.filter((k) => !old || old.blocks[k].status !== 'VALID');
  if (old && (!requested.length || !supplement))
    return { cached: true, record: old };
  // A partial full response is cached. Retrying its failed blocks always requires explicit supplement.
  await db.aiTask.upsert({
    where: { id },
    create: {
      id,
      companyCik: cik,
      section: policy.section,
      status: 'NOT_GENERATED',
      leaseUntil: new Date(0),
    },
    update: {},
  });
  const acquired = await db.aiTask.updateMany({
    where: { id, leaseUntil: { lte: new Date() } },
    data: {
      token,
      status: 'GENERATING',
      error: null,
      leaseUntil: new Date(Date.now() + MANAGEMENT_LEASE_MS),
    },
  });
  if (!acquired.count)
    throw new ConflictException('该财报统一研究正在执行，不启动重复任务');
  const lease = new ManagementLease(db, id, token);
  try {
    // Recheck after acquiring ownership, including responses published by another worker.
    const latest = await db.aiSummary.findUnique({
      where: policy.summaryWhere(input),
    });
    const existing = policy.validRecord(latest, input);
    const targets = supplement
      ? requested.filter((k) => existing?.blocks[k].status !== 'VALID')
      : existing
        ? []
        : [...policy.keys];
    if (!targets.length && existing) {
      await lease.settle();
      await db.aiTask.updateMany({
        where: {
          id,
          token,
          status: 'GENERATING',
          leaseUntil: { gt: new Date() },
        },
        data: {
          status: existing.status,
          token: null,
          leaseUntil: new Date(0),
        },
      });
      return { cached: true, record: existing };
    }
    const result = await model.generate(
      input,
      lease,
      lease.signal,
      () => lease.renew(),
      targets,
    );
    const checked = policy.validate(result.value, targets);
    const blocks = policy.merge
      ? policy.merge(checked, existing, targets)
      : { ...checked };
    for (const key of policy.merge ? [] : policy.keys)
      if (existing?.blocks[key].status === 'VALID' || !targets.includes(key))
        blocks[key] = existing?.blocks[key] ?? checked[key];
    const record = policy.record(blocks);
    // Source changes during a long model request must not publish under the earlier cache identity.
    const current = await filings.cachedDocument(
      referenceFromSource(
        { ...input.identity, reportDate: input.identity.reportDate },
        input.identity.formType,
      ),
    );
    if (!current || current.hash !== input.identity.sourceHash)
      throw new ConflictException('提取期间原文hash发生变化，未发布旧输入结果');
    await policy.verifySources?.();
    const filing = await db.aiFiling.findUniqueOrThrow({
      where: {
        companyCik_accessionNumber_parserVersion: {
          companyCik: cik,
          accessionNumber: input.identity.accessionNumber,
          parserVersion: input.identity.parserVersion,
        },
      },
    });
    await lease.settle();
    const row = await db.$transaction(async (tx) => {
      const held = await tx.aiTask.updateMany({
        where: {
          id,
          token,
          status: 'GENERATING',
          leaseUntil: { gt: new Date() },
        },
        data: {
          status: record.status,
          error:
            record.status === 'READY'
              ? null
              : '部分业务块缺失或校验失败，请显式补充',
          token: null,
          leaseUntil: new Date(0),
        },
      });
      if (!held.count)
        throw new ConflictException('任务租约过期，未发布研究结果');
      const base = {
        companyCik: cik,
        fiscalYear: filing.fiscalYear,
        filingType: input.identity.formType,
        filingDate: input.identity.filingDate,
        accessionNumber: input.identity.accessionNumber,
        model: input.identity.model,
        promptVersion: policy.storageVersion(input.cacheKey),
        sourceUrl: input.identity.sourceUrl,
      };
      const data = {
        ...base,
        section: policy.section,
        summaryJson: json(record),
        usage: json(result.usage),
      };
      const parent = await tx.aiSummary.upsert({
        where: policy.summaryWhere(input),
        create: data,
        update: data,
      });
      const children = policy.children
        ? policy.children(record)
        : targets
            .filter((key) => checked[key].status === 'VALID')
            .map((key) => ({
              section: `${policy.section}.${key}`,
              block: key,
              data: checked[key].data,
            }));
      for (const child of children) {
        const blockData = {
          ...base,
          section: child.section,
          summaryJson: json({
            cacheKey: input.cacheKey,
            identity: input.identity,
            block: child.block,
            validation: 'VALID',
            data: child.data,
          }),
          usage: json({
            usageOwnerId: usageOwnerId(parent),
            note: '同一次调用费用仅记录在统一研究父记录，不重复计费',
          }),
        };
        await tx.aiSummary.upsert({
          where: policy.summaryWhere(input, blockData.section),
          create: blockData,
          update: blockData,
        });
      }
      return parent;
    });
    return { cached: false, record, usageOwnerId: row.id };
  } catch (error) {
    await db.aiTask.updateMany({
      where: {
        id,
        token,
        status: 'GENERATING',
        leaseUntil: { gt: new Date() },
      },
      data: {
        status: 'FAILED',
        error:
          error instanceof Error ? error.message.slice(0, 700) : '统一研究失败',
        token: null,
        leaseUntil: new Date(0),
      },
    });
    throw error;
  } finally {
    await lease.dispose();
  }
}
