import { readBasicResearchReview } from './basic-research-review';
import { generationDocument } from './research-source-compatibility';
import { parseFilingSections } from './filing-sections';
import {
  Injectable,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import type { AiSummary } from '@prisma/client';
import {
  QUARTERLY_RESEARCH_BLOCKS,
  QUARTERLY_RESEARCH_ITEMS,
  type QuarterlyResearchBlock,
  type QuarterlyResearchBlocks,
  type QuarterlyResearchRecord,
  type QuarterlyResearchState,
  type QuarterlyResearchWindow,
  type ResearchFilingReference,
} from '@company-research/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SecFilingsService } from '../sec/sec-filings.service';
import type { SecFilingReference } from '../sec/filing-identity';
import {
  quarterlyInput,
  quarterlyInputForGeneration,
  QUARTERLY_SCOPE_NOTE,
  type QuarterlyInput,
} from './quarterly-research-input';
import {
  validateQuarterlyBlock,
  validateQuarterlyBlocks,
} from './quarterly-research-schema';
import { QuarterlyResearchModel } from './quarterly-research-model';
import { executeFilingResearch } from './filing-research-execution';
import { digest } from './generation-checkpoint';
import { usageOwnerId } from './annual-research-cache';
const storageVersion = (key: string) => `quarterly-research-v1:${key}`;
const summaryWhere = (
  input: QuarterlyInput,
  section = 'quarterlyResearch',
) => ({
  companyCik_accessionNumber_section_promptVersion: {
    companyCik: input.identity.cik,
    accessionNumber: input.identity.accessionNumber,
    section,
    promptVersion: storageVersion(input.cacheKey),
  },
});
export const quarterlyRecordStatus = (blocks: QuarterlyResearchBlocks) =>
  QUARTERLY_RESEARCH_BLOCKS.every((k) => blocks[k].status === 'VALID')
    ? ('READY' as const)
    : QUARTERLY_RESEARCH_BLOCKS.some((k) =>
          ['VALID', 'PARTIAL'].includes(blocks[k].status),
        )
      ? ('PARTIAL' as const)
      : ('FAILED' as const);
function validRecord(
  row: AiSummary | null,
  input: QuarterlyInput,
): QuarterlyResearchRecord | null {
  if (
    !row ||
    row.companyCik !== input.identity.cik ||
    row.accessionNumber !== input.identity.accessionNumber ||
    row.filingType !== '10-Q' ||
    row.sourceUrl !== input.identity.sourceUrl ||
    row.filingDate !== input.identity.filingDate ||
    row.promptVersion !== storageVersion(input.cacheKey)
  )
    return null;
  const value = row.summaryJson as unknown as QuarterlyResearchRecord;
  if (
    !value ||
    value.version !== 1 ||
    value.cacheKey !== input.cacheKey ||
    digest(value.identity) !== input.cacheKey ||
    !value.blocks ||
    digest(value.sections) !== digest(input.sections)
  )
    return null;
  const blocks = {} as QuarterlyResearchBlocks;
  for (const key of QUARTERLY_RESEARCH_BLOCKS) {
    const b = value.blocks[key];
    if (!b || !['VALID', 'INVALID', 'MISSING', 'PARTIAL'].includes(b.status)) {
      blocks[key] = {
        status: 'MISSING',
        data: null,
        errors: ['缓存缺少业务块校验记录'],
      };
      continue;
    }
    if (b.status === 'VALID' || b.status === 'PARTIAL') {
      try {
        Object.assign(blocks, {
          [key]: { ...b, data: validateQuarterlyBlock(key, b.data, input) },
        });
      } catch {
        blocks[key] = {
          status: 'INVALID',
          data: null,
          errors: ['缓存业务块重新校验失败'],
        };
      }
    } else Object.assign(blocks, { [key]: b });
  }
  return { ...value, blocks, status: quarterlyRecordStatus(blocks) };
}
const reference = (f: SecFilingReference): ResearchFilingReference => ({
  ...f,
  formType: f.formType as '10-K' | '10-Q',
  reportDate: f.reportDate!,
});
@Injectable()
export class QuarterlyResearchService {
  constructor(
    private readonly db: PrismaService,
    private readonly filings: SecFilingsService,
    private readonly model: QuarterlyResearchModel,
  ) {}
  async prepare(cik: string, accessionNumber: string) {
    const discovery = await this.filings.discover(cik);
    if (!discovery.annual)
      throw new BadRequestException(
        '未找到正式10-K年度基准，不能选择季度研究范围',
      );
    const filing = discovery.quarterlies.find(
      (f) => f.accessionNumber === accessionNumber,
    );
    if (!filing)
      throw new BadRequestException('申报不属于当前年度基准之后的正式10-Q范围');
    const parsed = await this.filings.sections(filing),
      doc = await this.filings.cachedDocument(filing);
    if (!doc || doc.hash !== parsed.inputHash)
      throw new ConflictException('准备期间原文hash发生变化');
    return quarterlyInput(filing, parsed, this.model.identity(), doc.html);
  }
  async generate(
    cik: string,
    accessionNumber: string,
    supplement?: { cacheKey: string; blocks: QuarterlyResearchBlock[] },
    automatic = false,
  ) {
    await this.db.company.findUniqueOrThrow({ where: { cik } });
    const input = await this.prepare(cik, accessionNumber);
    return executeFilingResearch(
      this.db,
      this.filings,
      this.model,
      input,
      {
        section: 'quarterlyResearch',
        keys: QUARTERLY_RESEARCH_BLOCKS,
        storageVersion,
        summaryWhere,
        validRecord,
        validate: (value, targets) =>
          validateQuarterlyBlocks(value, input, targets),
        record: (blocks) => ({
          version: 1 as const,
          identity: input.identity,
          cacheKey: input.cacheKey,
          status: quarterlyRecordStatus(blocks as QuarterlyResearchBlocks),
          blocks: blocks as QuarterlyResearchBlocks,
          sections: input.sections,
          scope: {
            items: [...QUARTERLY_RESEARCH_ITEMS],
            coverage: 'INPUT_SECTIONS_ONLY' as const,
            note: QUARTERLY_SCOPE_NOTE,
          },
        }),
      },
      supplement,
      automatic,
    );
  }
  /** Passive window and results: local validation only, no SEC, AI or writes. */
  async state(
    cik: string,
    accessionNumber?: string,
  ): Promise<QuarterlyResearchWindow> {
    const discovery = await this.filings.cachedDiscovery(cik);
    if (!discovery)
      return {
        annualBaseline: null,
        quarters: [],
        coverage: 'INCOMPLETE',
        diagnostics: [
          '尚无有效申报发现缓存；需显式更新申报清单，GET不会联网或调用AI',
        ],
      };
    const quarters: QuarterlyResearchState[] = [];
    for (const f of discovery.quarterlies.filter(
      (f) => !accessionNumber || f.accessionNumber === accessionNumber,
    )) {
      let input: QuarterlyInput | null = null,
        error: string | null = null;
      try {
        const doc = await this.filings.cachedDocument(f),
          parsed = await this.filings.cachedSections(f);
        if (doc && parsed)
          input = quarterlyInput(f, parsed, this.model.identity(), doc.html);
        else error = '原文或items-v3解析缓存尚未准备，GET不会补采';
      } catch (e) {
        error = e instanceof Error ? e.message : '季度输入核准失败';
      }
      const rows = await this.db.aiSummary.findMany({
        where: {
          companyCik: cik,
          accessionNumber: f.accessionNumber,
          section: 'quarterlyResearch',
        },
        orderBy: { updatedAt: 'desc' },
      });
      let row: AiSummary | null = null;
      for (const candidate of rows) {
        const saved =
          candidate.summaryJson as unknown as QuarterlyResearchRecord;
        try {
          const identity =
            saved.revalidation?.generatedIdentity ?? saved.identity;
          if (
            identity.cik !== f.cik ||
            identity.accessionNumber !== f.accessionNumber ||
            identity.reportDate !== f.reportDate ||
            identity.sourceUrl !== f.sourceUrl ||
            identity.filingDate !== f.filingDate
          )
            continue;
          const doc = await generationDocument(
            this.filings,
            f,
            identity.sourceHash,
          );
          if (!doc) continue;
          const parsed = parseFilingSections(doc.html, {
            filingType: '10-Q',
            identity: { ...f, reportDate: f.reportDate!, filingType: '10-Q' },
          });
          const base = quarterlyInputForGeneration(
            f,
            parsed,
            { model: identity.model, provider: identity.provider },
            doc.html,
            identity,
          );
          const matched = {
            ...base,
            identity: saved.identity,
            cacheKey: saved.cacheKey,
          };
          if (validRecord(candidate, matched)) {
            row = candidate;
            input = matched;
            break;
          }
        } catch {
          /* A different generation/validation identity never supersedes a valid revision. */
        }
      }
      const reviewed = await readBasicResearchReview(
        this.db,
        this.filings,
        cik,
        'quarterlyResearch',
        f.accessionNumber,
      );
      const record =
        reviewed?.record ?? (input ? validRecord(row, input) : null);
      // A task from another source hash/model/version cannot override this filing's current result.
      const task = input
        ? await this.db.aiTask.findUnique({
            where: { id: `${cik}:quarterlyResearch:${input.cacheKey}` },
          })
        : null;
      const running =
        task?.status === 'GENERATING' && task.leaseUntil > new Date();
      const expired = task?.status === 'GENERATING' && !running;
      quarters.push({
        filing: reference(f),
        status: running
          ? 'GENERATING'
          : (record?.status ??
            (expired || task?.status === 'FAILED'
              ? 'FAILED'
              : rows.length
                ? 'STALE'
                : 'NOT_GENERATED')),
        error:
          reviewed?.record.status === 'READY'
            ? null
            : expired
              ? '任务租约已过期，需显式重试；可能已产生费用'
              : (task?.error ??
                error ??
                (rows.length && !record
                  ? '已有结果与当前申报hash／版本不兼容，历史结果保留'
                  : null)),
        record,
        taskId: task?.id ?? null,
        usageOwnerId:
          reviewed?.usageOwnerId ?? (row ? usageOwnerId(row) : null),
        usage: reviewed?.usage ?? row?.usage ?? null,
      });
    }
    return {
      annualBaseline: discovery.annual ? reference(discovery.annual) : null,
      coverage: discovery.coverage,
      diagnostics: discovery.diagnostics,
      quarters,
    };
  }
}
