import { Injectable } from '@nestjs/common';
import type { ResearchUpdateJob } from '@company-research/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SecFilingsService } from '../sec/sec-filings.service';
import { AnnualResearchService } from './annual-research.service';
import { QuarterlyResearchService } from './quarterly-research.service';
import { MaterialEventsService } from './material-events.service';
import { selectCurrentReport } from '../sec/current-report-parser';
import { currentReportResearchScope } from '../sec/material-research-scope';
import { CurrentReportsService } from '../sec/current-reports.service';
import { RevenueService } from '../revenue/revenue.service';
@Injectable()
export class IncrementalResearchService {
  constructor(
    private readonly db: PrismaService,
    private readonly files: SecFilingsService,
    private readonly annual: AnnualResearchService,
    private readonly quarterly: QuarterlyResearchService,
    private readonly events: MaterialEventsService,
    private readonly reports: CurrentReportsService,
    private readonly revenue: RevenueService,
  ) {}
  async plan(cik: string, refresh = true): Promise<ResearchUpdateJob[]> {
    const d = await this.files.discover(cik, refresh);
    if (!d.annual || d.coverage !== 'COMPLETE')
      throw Error('申报发现范围不完整，不启动付费研究');
    const jobs: ResearchUpdateJob[] = [];
    const add = async (
      kind: ResearchUpdateJob['kind'],
      f: typeof d.annual,
      prepare: () => Promise<unknown>,
      state: () => Promise<{ status: string; record: unknown }>,
    ) => {
      const job: ResearchUpdateJob = {
        kind,
        accessionNumber: f!.accessionNumber,
        reportDate: f!.reportDate,
        status: 'PENDING',
        reason: null,
      };
      jobs.push(job);
      try {
        const prepared = (await prepare()) as { cacheKey?: string };
        const cached = await state();
        if (cached.record && cached.status === 'READY') {
          job.status = 'REUSED';
          return;
        }
        // Any earlier attempt for this accession, including an unknown upstream outcome, needs explicit review.
        const summaries = await this.db.aiSummary.findFirst({
          where: {
            companyCik: cik,
            accessionNumber: f!.accessionNumber,
            section: { startsWith: kind },
          },
        });
        const tasks = await this.db.aiTask.findMany({
          where: { companyCik: cik, section: kind },
        });
        const attempted = tasks.some((t) => {
          const p = t.progress as {
            identity?: { accessionNumber?: string };
          } | null;
          return (
            p?.identity?.accessionNumber === f!.accessionNumber &&
            !['NOT_GENERATED', 'IDLE'].includes(t.status)
          );
        });
        const currentTask = prepared.cacheKey
          ? await this.db.aiTask.findUnique({
              where: { id: `${cik}:${kind}:${prepared.cacheKey}` },
            })
          : null;
        if (
          summaries ||
          attempted ||
          (currentTask &&
            !['IDLE', 'NOT_GENERATED'].includes(currentTask.status)) ||
          (cached.record && cached.status !== 'READY')
        ) {
          job.status = 'BLOCKED';
          job.reason =
            '已有失败、部分成功、执行中或身份不兼容的研究，需显式处理，不自动重复付费';
        }
      } catch (e) {
        job.status = 'BLOCKED';
        job.reason = e instanceof Error ? e.message : '输入准备失败';
      }
    };
    await add(
      'annualResearch',
      d.annual,
      () => this.annual.prepare(cik),
      () => this.annual.state(cik),
    );
    for (const f of d.quarterlies)
      await add(
        'quarterlyResearch',
        f,
        () => this.quarterly.prepare(cik, f.accessionNumber),
        async () => {
          const s = (
            await this.quarterly.state(cik, f.accessionNumber)
          ).quarters.find(
            (q) => q.filing.accessionNumber === f.accessionNumber,
          );
          return {
            status: s?.status ?? 'NOT_GENERATED',
            record: s?.record ?? null,
          };
        },
      );
    for (const f of d.events.filter(
      (f) => f.filingDate > d.annual!.reportDate!,
    )) {
      const selection = selectCurrentReport(f.items);
      if (['SKIPPED_EARNINGS', 'EXHIBITS_ONLY'].includes(selection)) {
        jobs.push({
          kind: 'materialEvents',
          accessionNumber: f.accessionNumber,
          reportDate: f.reportDate,
          status: 'SKIPPED',
          reason: '普通业绩发布或仅附件索引',
        });
        continue;
      }
      try {
        const source = await this.reports.prepare(f);
        if (
          currentReportResearchScope(source.parsed).status === 'SKIPPED_ROUTINE'
        ) {
          jobs.push({
            kind: 'materialEvents',
            accessionNumber: f.accessionNumber,
            reportDate: f.reportDate,
            status: 'SKIPPED',
            reason: '明确的例行薪酬披露',
          });
          continue;
        }
      } catch (e) {
        jobs.push({
          kind: 'materialEvents',
          accessionNumber: f.accessionNumber,
          reportDate: f.reportDate,
          status: 'BLOCKED',
          reason: e instanceof Error ? e.message : '解析失败',
        });
        continue;
      }
      await add(
        'materialEvents',
        f,
        () => this.events.prepare(cik, f.accessionNumber),
        async () => {
          const s = (
            await this.events.state(cik, f.accessionNumber)
          ).filings.find((q) => q.filing.accessionNumber === f.accessionNumber);
          return {
            status: s?.status ?? 'NOT_GENERATED',
            record: s?.record ?? null,
          };
        },
      );
    }
    return jobs;
  }
  async updateRevenue(cik: string) {
    const d = await this.files.cachedDiscovery(cik);
    if (!d?.annual) throw Error('收入原表缺少当前年度基准');
    const doc = await this.files.document(d.annual),
      metadata = await this.files.parsedFiling(d.annual);
    await this.revenue.ensure(cik, true, { metadata, html: doc.html });
  }
  async execute(
    cik: string,
    jobs: ResearchUpdateJob[],
    save: () => Promise<void>,
  ) {
    for (const job of jobs) {
      if (job.status !== 'PENDING') continue;
      job.status = 'RUNNING';
      await save();
      try {
        const result =
          job.kind === 'annualResearch'
            ? await this.annual.generate(
                cik,
                undefined,
                job.accessionNumber,
                true,
              )
            : job.kind === 'quarterlyResearch'
              ? await this.quarterly.generate(
                  cik,
                  job.accessionNumber,
                  undefined,
                  true,
                )
              : await this.events.generate(
                  cik,
                  job.accessionNumber,
                  undefined,
                  true,
                );
        job.status = result.record.status === 'READY' ? 'SUCCESS' : 'BLOCKED';
        job.reason =
          job.status === 'BLOCKED'
            ? '研究部分有效或校验失败；保留有效结果，不自动重试'
            : null;
      } catch (e) {
        job.status = 'FAILED';
        job.reason = e instanceof Error ? e.message : '研究失败';
      }
      await save();
    }
  }
}
