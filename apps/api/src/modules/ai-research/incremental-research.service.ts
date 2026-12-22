import { Injectable } from '@nestjs/common';
import type { ResearchUpdateJob } from '@company-research/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SecFilingsService } from '../sec/sec-filings.service';
import { AnnualResearchService } from './annual-research.service';
import { RevenueService } from '../revenue/revenue.service';
@Injectable()
export class IncrementalResearchService {
  constructor(
    private readonly db: PrismaService,
    private readonly files: SecFilingsService,
    private readonly annual: AnnualResearchService,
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
        if (job.kind !== 'annualResearch')
          throw Error('该类申报已退出自动研究范围');
        const result = await this.annual.generate(
          cik,
          undefined,
          job.accessionNumber,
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
