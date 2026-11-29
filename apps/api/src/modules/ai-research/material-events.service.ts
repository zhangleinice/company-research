import { readBasicResearchReview } from './basic-research-review';
import {
  originalInput,
  readReviewedMaterialEvents,
} from './material-events-revalidation';
import { currentReportResearchScope } from '../sec/material-research-scope';
import { Injectable, BadRequestException } from '@nestjs/common';
import type { AiSummary } from '@prisma/client';
import type {
  MaterialEventBatch,
  MaterialEventResult,
  MaterialEventsRecord,
  MaterialEventsWindow,
  MaterialFilingReference,
} from '@company-research/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SecFilingsService } from '../sec/sec-filings.service';
import { CurrentReportsService } from '../sec/current-reports.service';
import { selectCurrentReport } from '../sec/current-report-parser';
import type { SecFilingReference } from '../sec/filing-identity';
import {
  materialEventsInput,
  type MaterialEventsInput,
} from './material-events-input';
import {
  validateMaterialBatch,
  validateMaterialEvent,
} from './material-events-schema';
import { MaterialEventsModel } from './material-events-model';
import { executeFilingResearch } from './filing-research-execution';
import { digest } from './generation-checkpoint';
import { usageOwnerId } from './annual-research-cache';
const storage = (key: string) => `material-events-v1:${key}`;
const where = (input: MaterialEventsInput, section = 'materialEvents') => ({
  companyCik_accessionNumber_section_promptVersion: {
    companyCik: input.identity.cik,
    accessionNumber: input.identity.accessionNumber,
    section,
    promptVersion: storage(input.cacheKey),
  },
});
function block(
  batch: MaterialEventBatch,
  input: MaterialEventsInput,
): MaterialEventsRecord['blocks'] {
  const valid = batch.events.filter((e) => e.status === 'VALID').length,
    failed = batch.events.length - valid;
  return {
    events: {
      status: failed
        ? valid
          ? 'PARTIAL'
          : 'INVALID'
        : input.source.coverage.status === 'INCOMPLETE'
          ? 'PARTIAL'
          : 'VALID',
      data: batch,
      errors: [
        ...(failed ? [`${failed}条事件未通过校验`] : []),
        ...input.source.coverage.reasons,
      ],
    },
  };
}
function recordStatus(
  batch: MaterialEventBatch,
  input: MaterialEventsInput,
): MaterialEventsRecord['status'] {
  if (batch.events.length && batch.events.every((e) => e.status !== 'VALID'))
    return 'FAILED';
  return batch.events.some((e) => e.status !== 'VALID') ||
    input.source.coverage.status === 'INCOMPLETE'
    ? 'PARTIAL'
    : 'READY';
}
function cachedRecord(
  row: AiSummary | null,
  input: MaterialEventsInput,
): MaterialEventsRecord | null {
  if (
    !row ||
    row.companyCik !== input.identity.cik ||
    row.accessionNumber !== input.identity.accessionNumber ||
    row.sourceUrl !== input.identity.sourceUrl ||
    row.filingType !== '8-K' ||
    row.filingDate !== input.identity.filingDate ||
    row.promptVersion !== storage(input.cacheKey)
  )
    return null;
  const r = row.summaryJson as unknown as MaterialEventsRecord,
    b = r?.blocks?.events?.data;
  if (
    !r ||
    r.version !== 1 ||
    r.cacheKey !== input.cacheKey ||
    digest(r.identity) !== input.cacheKey ||
    !b ||
    !Array.isArray(b.events)
  )
    return null;
  const ids = new Set<string>();
  const batch: MaterialEventBatch = {
    ...b,
    events: b.events.map((e) => {
      if (
        !e ||
        !e.eventId.startsWith(input.cacheKey + ':') ||
        ids.has(e.eventId)
      )
        throw Error('缓存事件身份不一致');
      ids.add(e.eventId);
      if (e.status !== 'VALID') return { ...e, data: null };
      try {
        return { ...e, data: validateMaterialEvent(e.data, input) };
      } catch {
        return {
          ...e,
          status: 'INVALID' as const,
          data: null,
          errors: ['缓存事件重新校验失败'],
        };
      }
    }),
  };
  if (batch.outcome === 'noResearchEvents') {
    if (batch.events.length) return null;
    try {
      validateMaterialBatch(
        {
          events: [],
          noEventsReason: batch.noEventsReason,
          noEventsEvidence: batch.noEventsEvidence,
        },
        input,
      );
    } catch {
      return null;
    }
  } else if (batch.outcome !== 'events' || !batch.events.length) return null;
  return {
    ...r,
    blocks: block(batch, input),
    status: recordStatus(batch, input),
  };
}
const ref = (f: SecFilingReference) => f as MaterialFilingReference;
@Injectable()
export class MaterialEventsService {
  constructor(
    private readonly db: PrismaService,
    private readonly files: SecFilingsService,
    private readonly reports: CurrentReportsService,
    private readonly model: MaterialEventsModel,
  ) {}
  async prepare(cik: string, accessionNumber: string) {
    const d = await this.files.discover(cik);
    if (!d.annual)
      throw new BadRequestException('没有正式10-K年度基准，无法确定8-K窗口');
    const filing = d.events.find(
      (f) =>
        f.accessionNumber === accessionNumber &&
        f.filingDate > d.annual!.reportDate!,
    );
    if (!filing)
      throw new BadRequestException(
        '不是年度基准报告期之后的正式8-K；8-K/A不自动合并',
      );
    const selection = selectCurrentReport(filing.items);
    if (selection === 'SKIPPED_EARNINGS' || selection === 'EXHIBITS_ONLY')
      throw new BadRequestException(
        '仅普通2.02业绩发布或9.01附件索引，本版不进行AI提取',
      );
    const source = await this.reports.prepare(filing),
      bodySelection = selectCurrentReport(
        source.parsed.sections
          .filter((s) => s.status === 'FOUND')
          .map((s) => s.item),
      );
    if (
      bodySelection === 'SKIPPED_EARNINGS' ||
      bodySelection === 'EXHIBITS_ONLY'
    )
      throw new BadRequestException(
        '正文确认仅普通业绩发布或附件索引，未调用AI',
      );
    if (currentReportResearchScope(source.parsed).status === 'SKIPPED_ROUTINE')
      throw new BadRequestException('普通年度薪酬披露，保留原文但不默认提取');
    return materialEventsInput(source, this.model.identity());
  }
  async generate(
    cik: string,
    accessionNumber: string,
    supplement?: { cacheKey: string; eventIds: string[] },
    automatic = false,
  ) {
    await this.db.company.findUniqueOrThrow({ where: { cik } });
    const input = await this.prepare(cik, accessionNumber);
    if (
      supplement &&
      (supplement.cacheKey !== input.cacheKey ||
        !supplement.eventIds.length ||
        new Set(supplement.eventIds).size !== supplement.eventIds.length)
    )
      throw new BadRequestException(
        '补充必须绑定同申报hash、附件及版本的当前cacheKey和失败事件ID',
      );
    const keys = ['events'] as const;
    let newlyValid: MaterialEventResult[] = [];
    const wrapped = {
      generate: async (
        ...args: Parameters<MaterialEventsModel['generate']>
      ) => {
        if (supplement) {
          const old = cachedRecord(
            await this.db.aiSummary.findUnique({ where: where(input) }),
            input,
          );
          const pending =
            old?.blocks.events.data?.events.filter(
              (e) =>
                supplement.eventIds.includes(e.eventId) && e.status !== 'VALID',
            ) ?? [];
          if (pending.length !== supplement.eventIds.length)
            throw new BadRequestException(
              '只允许补充当前失败或缺失事件，不能改写有效事件',
            );
          input.repairTargets = pending;
        }
        return this.model.generate(...args);
      },
    };
    return executeFilingResearch(
      this.db,
      this.files,
      wrapped,
      input,
      {
        section: 'materialEvents',
        keys,
        storageVersion: storage,
        summaryWhere: where,
        validRecord: cachedRecord,
        validate: (value) => block(validateMaterialBatch(value, input), input),
        merge: (checked, old) => {
          const batch = checked.events.data as MaterialEventBatch,
            prior = old?.blocks.events.data;
          if (supplement && prior) {
            const repaired = new Map(batch.events.map((e) => [e.eventId, e]));
            const merged = {
              ...prior,
              events: prior.events.map((e) =>
                e.status === 'VALID' ? e : (repaired.get(e.eventId) ?? e),
              ),
            };
            newlyValid = merged.events.filter(
              (e) =>
                e.status === 'VALID' &&
                !prior.events.some(
                  (p) => p.eventId === e.eventId && p.status === 'VALID',
                ),
            );
            return block(merged, input);
          }
          newlyValid = batch.events.filter((e) => e.status === 'VALID');
          return checked;
        },
        record: (blocks) => {
          const batch = blocks.events.data as MaterialEventBatch;
          return {
            version: 1 as const,
            identity: input.identity,
            cacheKey: input.cacheKey,
            status: recordStatus(batch, input),
            blocks: blocks as MaterialEventsRecord['blocks'],
            coverage: input.source.coverage,
            scope: {
              items: input.source.parsed.sections
                .filter(
                  (s) =>
                    s.status === 'FOUND' &&
                    s.item !== '9.01' &&
                    s.item !== '2.02',
                )
                .map((s) => s.item),
              attachments: input.source.attachments,
              note: '仅覆盖已选择的Item正文及必要补充；未选择合同不代表完成合同研究；事件日期不等于SEC披露日；不跨申报合并；模型未提取事件不代表SEC确认不存在重大事项。',
            },
          };
        },
        children: () =>
          newlyValid.map((e) => ({
            section: `materialEvents.${e.eventId}`,
            block: e.eventId,
            data: e.data,
          })),
        verifySources: () => this.reports.verify(input.source),
      },
      supplement
        ? { cacheKey: supplement.cacheKey, blocks: ['events'] }
        : undefined,
      automatic,
    );
  }
  async state(
    cik: string,
    accessionNumber?: string,
  ): Promise<MaterialEventsWindow> {
    const d = await this.files.cachedDiscovery(cik),
      note = '首版只处理正式8-K，8-K/A未自动合并；需人工核对修订申报。';
    if (!d?.annual)
      return {
        annualBaseline: null,
        coverage: 'INCOMPLETE',
        checkedAt: d?.checkedAt ?? null,
        diagnostics: [
          ...(d?.diagnostics ?? []),
          '缺少年度基准或申报发现缓存；GET不会补采。',
          note,
        ],
        amendments: 'NOT_MERGED',
        filings: [],
        events: [],
      };
    const result: MaterialEventsWindow = {
      annualBaseline: {
        accessionNumber: d.annual.accessionNumber,
        reportDate: d.annual.reportDate!,
        filingDate: d.annual.filingDate,
        sourceUrl: d.annual.sourceUrl,
      },
      coverage: d.coverage,
      checkedAt: d.checkedAt,
      diagnostics: [...d.diagnostics, note],
      amendments: 'NOT_MERGED',
      filings: [],
      events: [],
    };
    const unique = new Map(
      d.filings
        .filter(
          (f) =>
            f.formType === '8-K' &&
            f.filingDate > d.annual!.reportDate! &&
            (!accessionNumber || f.accessionNumber === accessionNumber),
        )
        .map((f) => [f.accessionNumber, f]),
    );
    const filings = [...unique.values()].sort(
      (a, b) =>
        b.filingDate.localeCompare(a.filingDate) ||
        b.accessionNumber.localeCompare(a.accessionNumber),
    );
    for (const f of filings) {
      let selection = selectCurrentReport(f.items);
      const entry: MaterialEventsWindow['filings'][number] = {
        filing: ref(f),
        selection,
        status: 'NOT_GENERATED',
        error: null,
        record: null,
        usageOwnerId: null,
        usage: null,
      };
      if (selection === 'SKIPPED_EARNINGS' || selection === 'EXHIBITS_ONLY') {
        entry.status = 'SKIPPED';
        result.filings.push(entry);
        continue;
      }
      try {
        const source = await this.reports.cached(f);
        const freshInput =
          source?.parsed.status === 'PARSED' && source.paragraphs.length
            ? materialEventsInput(source, this.model.identity())
            : null;
        const fresh = freshInput
          ? cachedRecord(
              await this.db.aiSummary.findUnique({ where: where(freshInput) }),
              freshInput,
            )
          : null;
        const reviewed =
          (await readBasicResearchReview(
            this.db,
            this.files,
            cik,
            'materialEvents',
            f.accessionNumber,
          )) ??
          (fresh
            ? null
            : await readReviewedMaterialEvents(
                this.db,
                this.files,
                cik,
                f.accessionNumber,
              ));
        if (!fresh && !reviewed) {
          const rows = await this.db.aiSummary.findMany({
            where: {
              companyCik: cik,
              accessionNumber: f.accessionNumber,
              section: 'materialEvents',
            },
            orderBy: { updatedAt: 'desc' },
          });
          for (const row of rows) {
            try {
              const { input } = await originalInput(this.db, this.files, row);
              const legacy = cachedRecord(row, input);
              if (legacy?.status === 'READY') {
                entry.record = legacy;
                entry.status = 'READY';
                entry.usage = row.usage;
                entry.usageOwnerId = row.id;
                for (const e of legacy.blocks.events.data?.events ?? [])
                  if (e.status === 'VALID' && e.data)
                    result.events.push({
                      eventId: e.eventId,
                      event: e.data,
                      filing: ref(f),
                      cacheKey: legacy.cacheKey,
                      coverage: legacy.coverage.status,
                    });
                break;
              }
            } catch {
              /* Retain history, never re-label incompatible records. */
            }
          }
          if (entry.record) {
            result.filings.push(entry);
            continue;
          }
        }
        if (reviewed) {
          entry.record = reviewed.record;
          entry.status = reviewed.record.status;
          entry.usage = reviewed.usage;
          entry.usageOwnerId = reviewed.usageOwnerId;
          for (const e of reviewed.record.blocks.events.data?.events ?? [])
            if (e.status === 'VALID' && e.data)
              result.events.push({
                eventId: e.eventId,
                event: e.data,
                filing: ref(f),
                cacheKey: reviewed.record.cacheKey,
                coverage: reviewed.record.coverage.status,
              });
          result.filings.push(entry);
          continue;
        }
        if (source) {
          selection = selectCurrentReport(
            source.parsed.sections
              .filter((s) => s.status === 'FOUND')
              .map((s) => s.item),
          );
          entry.selection = selection;
          if (
            currentReportResearchScope(source.parsed).status ===
            'SKIPPED_ROUTINE'
          ) {
            entry.status = 'SKIPPED';
            entry.error = '普通年度薪酬披露，保留原文';
          } else if (source.parsed.status === 'PARSE_FAILED') {
            entry.status = 'PARSE_FAILED';
            entry.error = source.coverage.reasons.join('；');
          } else if (
            selection === 'SKIPPED_EARNINGS' ||
            selection === 'EXHIBITS_ONLY'
          )
            entry.status = 'SKIPPED';
          else {
            const input = materialEventsInput(source, this.model.identity()),
              row = await this.db.aiSummary.findUnique({ where: where(input) }),
              record = cachedRecord(row, input),
              task = await this.db.aiTask.findUnique({
                where: { id: `${cik}:materialEvents:${input.cacheKey}` },
              });
            if (task?.status === 'GENERATING') {
              entry.status =
                task.leaseUntil > new Date() ? 'GENERATING' : 'FAILED';
              entry.error =
                task.leaseUntil > new Date()
                  ? null
                  : '任务租约已过期，需显式处理；可能已产生费用';
            } else if (record) {
              entry.record = record;
              entry.usageOwnerId = usageOwnerId(row!);
              entry.usage = row!.usage;
              entry.status =
                source.coverage.status === 'INCOMPLETE'
                  ? 'COVERAGE_INCOMPLETE'
                  : record.blocks.events.data?.outcome === 'noResearchEvents'
                    ? 'NO_RESEARCH_EVENTS'
                    : record.status;
              for (const e of record.blocks.events.data?.events ?? [])
                if (e.status === 'VALID' && e.data)
                  result.events.push({
                    eventId: e.eventId,
                    event: e.data,
                    filing: ref(f),
                    cacheKey: record.cacheKey,
                    coverage: source.coverage.status,
                  });
            } else if (task?.status === 'FAILED') {
              entry.status = 'FAILED';
              entry.error = task.error;
            } else {
              const old = await this.db.aiSummary.findFirst({
                where: {
                  companyCik: cik,
                  accessionNumber: f.accessionNumber,
                  section: 'materialEvents',
                },
              });
              entry.status = old
                ? 'STALE'
                : source.coverage.status === 'INCOMPLETE'
                  ? 'COVERAGE_INCOMPLETE'
                  : 'NOT_GENERATED';
              entry.error = old
                ? '历史研究保留，当前原文／附件／版本不兼容'
                : source.coverage.reasons.join('；') || null;
            }
          }
        } else {
          const old = await this.db.aiSummary.findFirst({
            where: {
              companyCik: cik,
              accessionNumber: f.accessionNumber,
              section: 'materialEvents',
            },
          });
          entry.status = old ? 'STALE' : 'NOT_GENERATED';
          entry.error =
            '原文、身份索引、解析或附件缓存未准备／已变化，GET不会获取文件或调用AI';
        }
      } catch (e) {
        entry.status = 'PARSE_FAILED';
        entry.error = e instanceof Error ? e.message : '8-K输入核准失败';
      }
      result.filings.push(entry);
    }
    return result;
  }
}
