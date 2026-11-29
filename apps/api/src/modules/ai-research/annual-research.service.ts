import { readBasicResearchReview } from './basic-research-review';
import { generationDocument } from './research-source-compatibility';
import { parseFilingSections } from './filing-sections';
import {
  Injectable,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import type { AiSummary, Prisma } from '@prisma/client';
import {
  ANNUAL_RESEARCH_BLOCKS,
  ANNUAL_RESEARCH_ITEMS,
  type AnnualResearchRecord,
  type AnnualResearchBlock,
  type AnnualResearchBlocks,
} from '@company-research/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SecFilingsService } from '../sec/sec-filings.service';
import { referenceFromSource } from '../sec/filing-identity';
import { executeFilingResearch } from './filing-research-execution';
import { AnnualResearchModel } from './annual-research-model';
import {
  annualInput,
  ANNUAL_SCOPE_NOTE,
  type AnnualInput,
} from './annual-research-input';
import {
  setAnnualBlock,
  validateAnnualBlock,
  validateAnnualBlocks,
} from './annual-research-schema';
import { digest } from './generation-checkpoint';
import { emptyCapitalInformation } from './capital-information';
import { TOPICS } from './summary-schema';
import {
  revalidateStoredAnnualResearch,
  type LocalRevalidationOptions,
} from './annual-research-revalidation';
import {
  annualSummaryWhere as summaryWhere,
  annualStorageVersion as storageVersion,
  annualRecordStatus as recordStatus,
  usageOwnerId,
} from './annual-research-cache';
const json = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
function validRecord(
  row: AiSummary | null,
  input: AnnualInput,
): AnnualResearchRecord | null {
  if (
    !row ||
    row.companyCik !== input.identity.cik ||
    row.accessionNumber !== input.identity.accessionNumber ||
    row.filingType !== '10-K' ||
    row.sourceUrl !== input.identity.sourceUrl ||
    row.filingDate !== input.identity.filingDate ||
    row.promptVersion !== storageVersion(input.cacheKey)
  )
    return null;
  const value = row.summaryJson as unknown as AnnualResearchRecord;
  if (
    !value ||
    value.version !== 1 ||
    value.cacheKey !== input.cacheKey ||
    digest(value.identity) !== input.cacheKey ||
    !value.blocks
  )
    return null;
  const blocks = {} as AnnualResearchBlocks;
  for (const key of ANNUAL_RESEARCH_BLOCKS) {
    const block = value.blocks[key];
    if (!block || !['VALID', 'INVALID', 'MISSING'].includes(block.status)) {
      setAnnualBlock(blocks, key, {
        status: 'MISSING',
        data: null,
        errors: ['缓存缺少本业务块校验记录'],
      });
      continue;
    }
    if (block.status === 'VALID') {
      try {
        setAnnualBlock(blocks, key, {
          ...block,
          data: validateAnnualBlock(key, block.data, input.paragraphs),
        } as AnnualResearchBlocks[typeof key]);
      } catch {
        setAnnualBlock(blocks, key, {
          status: 'INVALID',
          data: null,
          errors: ['缓存业务块重新校验失败'],
        });
      }
    } else setAnnualBlock(blocks, key, block);
  }
  return { ...value, blocks, status: recordStatus(blocks) };
}
/** Invoked by explicit filing requests or the company incremental coordinator. */
@Injectable()
export class AnnualResearchService {
  constructor(
    private readonly db: PrismaService,
    private readonly filings: SecFilingsService,
    private readonly model: AnnualResearchModel,
  ) {}
  /** Explicit local-only revalidation; this path never calls model.generate or SEC discovery. */
  revalidateStored(
    cik: string,
    sourceCacheKey: string,
    options: LocalRevalidationOptions = {},
  ) {
    return revalidateStoredAnnualResearch(
      this.db,
      this.filings,
      this.model.identity(),
      cik,
      sourceCacheKey,
      options,
    );
  }
  async prepare(cik: string) {
    const discovery = await this.filings.discover(cik);
    if (!discovery.annual)
      throw new BadRequestException('未找到正式10-K年度基准');
    const filing = discovery.annual;
    const parsed = await this.filings.sections(filing);
    const doc = await this.filings.cachedDocument(filing);
    if (!doc || doc.hash !== parsed.inputHash)
      throw new ConflictException('准备期间原文hash发生变化');
    return annualInput(filing, parsed, this.model.identity(), doc.html);
  }
  async generate(
    cik: string,
    supplement?: { cacheKey: string; blocks: AnnualResearchBlock[] },
    expectedAccession?: string,
    automatic = false,
  ) {
    await this.db.company.findUniqueOrThrow({ where: { cik } });
    const input = await this.prepare(cik);
    if (
      expectedAccession &&
      input.identity.accessionNumber !== expectedAccession
    )
      throw Error('年度基准已变化，未使用旧任务生成其他申报');
    return executeFilingResearch(
      this.db,
      this.filings,
      this.model,
      input,
      {
        section: 'annualResearch',
        keys: ANNUAL_RESEARCH_BLOCKS,
        summaryWhere,
        storageVersion,
        validRecord,
        validate: (value, targets) =>
          validateAnnualBlocks(value, input.paragraphs, targets),
        record: (blocks) => ({
          version: 1 as const,
          identity: input.identity,
          cacheKey: input.cacheKey,
          status: recordStatus(blocks as AnnualResearchBlocks),
          scope: {
            items: [...ANNUAL_RESEARCH_ITEMS],
            coverage: 'INPUT_SECTIONS_ONLY' as const,
            note: ANNUAL_SCOPE_NOTE,
          },
          blocks: blocks as AnnualResearchBlocks,
        }),
      },
      supplement,
      automatic,
    );
  }

  /** Cache-only: local source validation may parse archived HTML; no SEC, AI or writes. */
  async read(cik: string) {
    const rows = await this.db.aiSummary.findMany({
      where: { companyCik: cik, section: 'annualResearch' },
      orderBy: [{ filingDate: 'desc' }, { updatedAt: 'desc' }],
      take: 20,
    });
    const baseline = await this.filings.cachedDiscovery(cik);
    if (baseline?.annual) {
      const reviewed = await readBasicResearchReview(
        this.db,
        this.filings,
        cik,
        'annualResearch',
        baseline.annual.accessionNumber,
      );
      if (reviewed) {
        const source = await this.db.aiSummary.findUniqueOrThrow({
          where: { id: reviewed.usageOwnerId },
        });
        return {
          row: source,
          record: reviewed.record,
          input: reviewed.input as ReturnType<typeof annualInput>,
        };
      }
    }
    for (const row of rows) {
      if (
        baseline?.annual &&
        row.accessionNumber !== baseline.annual.accessionNumber
      )
        continue;
      const stored = row.summaryJson as unknown as AnnualResearchRecord;
      if (!stored?.identity || stored.identity.cik !== cik) continue;
      try {
        const reference = referenceFromSource(stored.identity, '10-K');
        if (
          baseline?.annual &&
          [
            'cik',
            'accessionNumber',
            'reportDate',
            'filingDate',
            'primaryDocument',
            'sourceUrl',
          ].some(
            (k) =>
              reference[k as keyof typeof reference] !==
              baseline.annual![k as keyof typeof reference],
          )
        )
          continue;
        const doc = await generationDocument(
          this.filings,
          reference,
          stored.identity.sourceHash,
        );
        if (!doc) continue;
        let parsed = await this.filings.cachedSections(reference);
        if (!parsed || parsed.inputHash !== doc.hash) {
          if (!doc.html) continue;
          parsed = parseFilingSections(doc.html, {
            filingType: '10-K',
            identity: {
              ...reference,
              reportDate: reference.reportDate!,
              filingType: '10-K',
            },
          });
        }
        const input = {
          ...annualInput(
            reference,
            parsed,
            {
              model: stored.identity.model,
              provider: stored.identity.provider,
            },
            doc.html,
          ),
          identity: stored.identity,
          cacheKey: stored.cacheKey,
        };
        const record = validRecord(row, input);
        if (record) return { row, record, input };
      } catch {
        /* Incompatible, stale or corrupted cache never supersedes old successful summaries. */
      }
    }
    return null;
  }
  async state(cik: string) {
    const cached = await this.read(cik);
    const baseline = await this.filings.cachedDiscovery(cik);
    const accessionNumber = baseline?.annual?.accessionNumber;
    const task = await this.db.aiTask.findFirst({
      where: {
        companyCik: cik,
        section: 'annualResearch',
        ...(accessionNumber
          ? {
              progress: {
                path: ['identity', 'accessionNumber'],
                equals: accessionNumber,
              },
            }
          : {}),
      },
      orderBy: { updatedAt: 'desc' },
    });
    const historical =
      !cached &&
      (Boolean(task && ['READY', 'PARTIAL'].includes(task.status)) ||
        Boolean(
          await this.db.aiSummary.findFirst({
            where: {
              companyCik: cik,
              section: 'annualResearch',
              ...(accessionNumber ? { accessionNumber } : {}),
            },
          }),
        ));
    return {
      status:
        task?.status === 'GENERATING'
          ? task.leaseUntil > new Date()
            ? 'GENERATING'
            : 'FAILED'
          : (cached?.record.status ??
            (task?.status === 'FAILED'
              ? 'FAILED'
              : historical
                ? 'STALE'
                : 'NOT_GENERATED')),
      error:
        cached?.record.status === 'READY' && task?.status !== 'GENERATING'
          ? null
          : task?.status === 'GENERATING' && task.leaseUntil <= new Date()
            ? '任务租约已过期，可显式重试；可能已产生费用'
            : (task?.error ??
              (historical
                ? '已有缓存与当前原文、解析／提取版本或模型身份不兼容；旧研究保留，需显式处理'
                : null)),
      record: cached?.record ?? null,
      taskId: task?.id ?? null,
      usageOwnerId: cached ? usageOwnerId(cached.row) : null,
      usage: cached?.row.usage ?? null,
    };
  }

  async adapt(
    cik: string,
    section: 'business' | 'management',
    legacy: AiSummary | null,
  ): Promise<AiSummary | null> {
    const cached = await this.read(cik);
    if (!cached || (legacy && legacy.filingDate > cached.row.filingDate))
      return legacy;
    const { row, record, input } = cached;
    const references = {
      annualResearch: {
        cacheKey: record.cacheKey,
        identity: record.identity,
        scope: record.scope,
      },
    };
    if (section === 'business') {
      if (record.blocks.businessModel.status !== 'VALID') return legacy;
      const blockRow = await this.db.aiSummary.findUnique({
        where: summaryWhere(input, 'annualResearch.businessModel'),
      });
      // Supplementing Outlook must not change the displayed Business Model generation date.
      const published =
        blockRow &&
        (blockRow.summaryJson as { cacheKey?: string })?.cacheKey ===
          record.cacheKey
          ? blockRow
          : row;
      return {
        ...published,
        ...(record.revalidation
          ? {
              createdAt: new Date(record.revalidation.originalGeneratedAt),
              updatedAt: new Date(record.revalidation.originalGeneratedAt),
            }
          : {}),
        section,
        usage: { usageOwnerId: usageOwnerId(row) },
        summaryJson: json({
          ...record.blocks.businessModel.data,
          ...references,
        }) as Prisma.JsonValue,
      };
    }
    const keys = ['reinvestment', 'acquisitions', 'debtFinancing'] as const;
    if (!keys.some((k) => record.blocks[k].status === 'VALID')) return legacy;
    const capital = emptyCapitalInformation();
    for (const key of keys)
      if (record.blocks[key].status === 'VALID') {
        const oldKey = key === 'debtFinancing' ? 'debtAndFinancing' : key;
        Object.assign(capital, { [oldKey]: record.blocks[key].data });
      }
    capital.coverage = 'partial';
    capital.coverageReason =
      '仅依据已输入章节；独立Schema及证据校验不代表人工核准全部信息覆盖率' +
      (keys.some((k) => record.blocks[k].status !== 'VALID')
        ? '；未通过业务块未纳入，旧研究独立保留，未将旧证据重标为新版结果'
        : '');
    // Preserve the exact source paragraphs for the existing capital-allocation reader.
    const filing = await this.db.aiFiling.findUnique({
      where: {
        companyCik_accessionNumber_parserVersion: {
          companyCik: cik,
          accessionNumber: row.accessionNumber,
          parserVersion: record.identity.parserVersion,
        },
      },
    });
    const paragraphs = input.paragraphs.filter((p) =>
      p.id.startsWith('Item 7:'),
    );
    capital.source = {
      filingId: filing?.id ?? row.id,
      cik,
      accessionNumber: row.accessionNumber,
      filingType: '10-K',
      fiscalYear: row.fiscalYear,
      reportDate: record.identity.reportDate,
      filingDate: row.filingDate,
      sourceUrl: row.sourceUrl,
      item: 'Item 7',
      parserVersion: record.identity.parserVersion,
      inputHash: digest(paragraphs),
      evidenceParagraphs: paragraphs,
    };
    return {
      ...row,
      ...(record.revalidation
        ? {
            createdAt: new Date(record.revalidation.originalGeneratedAt),
            updatedAt: new Date(record.revalidation.originalGeneratedAt),
          }
        : {}),
      section,
      usage: { usageOwnerId: usageOwnerId(row) },
      summaryJson: json({
        groups: TOPICS.management.map((topic, index) => ({
          topic,
          findings:
            index === 3
              ? record.blocks.risks.status === 'VALID'
                ? record.blocks.risks.data!.groups[0].findings
                : []
              : index === 0 || index === 2
                ? (() => {
                    const block =
                      record.blocks[index === 0 ? 'performance' : 'outlook'];
                    return block.status === 'VALID'
                      ? block.data!.map((f) => ({
                          ...f,
                          kind:
                            f.kind === 'fact' ? '公司披露的事实' : '管理层观点',
                        }))
                      : [];
                  })()
                : [],
        })),
        capitalAllocation: capital,
        ...references,
      }) as Prisma.JsonValue,
    };
  }
}
