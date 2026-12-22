import { ProxyService } from '../proxy-statement/proxy.service';
import { IncrementalResearchService } from './incremental-research.service';
import {
  Injectable,
  Optional,
  OnModuleInit,
  OnModuleDestroy,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type {
  CompanyUpdateProgress,
  CompanyUpdateState,
  UpdateStage,
} from '@company-research/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CompanyService } from '../company/company.service';
const json = (v: unknown) => v as Prisma.InputJsonValue;
const lease = () => new Date(Date.now() + 300000);
const active = ['QUEUED', 'GENERATING'];
@Injectable()
export class CompanyUpdateService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private working = false;
  constructor(
    private readonly db: PrismaService,
    private readonly companies: CompanyService,
    @Optional() private readonly incremental?: IncrementalResearchService,
    @Optional() private readonly proxy?: ProxyService,
  ) {}
  onModuleInit() {
    this.timer = setInterval(
      () => void this.tick().catch(() => undefined),
      1000,
    );
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  async state(cik: string): Promise<CompanyUpdateState> {
    const task = await this.db.aiTask.findUnique({
      where: { id: `${cik}:update` },
    });
    if (!task)
      return { status: 'IDLE', updatedAt: null, error: null, progress: null };
    if (task.status === 'GENERATING' && task.leaseUntil <= new Date()) {
      await this.db.aiTask.updateMany({
        where: {
          id: task.id,
          token: task.token,
          leaseUntil: { lte: new Date() },
          status: 'GENERATING',
        },
        data: {
          status: 'FAILED',
          error: '任务中断或超时；保留已有数据，请手动更新',
          token: null,
        },
      });
      return this.state(cik);
    }
    return {
      status: task.status as CompanyUpdateState['status'],
      updatedAt: task.updatedAt.toISOString(),
      error: task.error,
      progress: task.progress as unknown as CompanyUpdateProgress,
    };
  }
  async start(cik: string, mode: 'FULL' | 'INITIAL') {
    const company = await this.db.company.findUnique({ where: { cik } });
    if (!company) throw new NotFoundException('请先读取公司详情');
    const id = `${cik}:update`;
    if (mode === 'INITIAL') return this.state(cik); // Compatibility endpoint is read-only; never auto-generate.
    const progress: CompanyUpdateProgress = {
      mode,
      orchestrationVersion: 'filing-incremental-v1',
      stages: {
        financials: { status: mode === 'FULL' ? 'PENDING' : 'SKIPPED' },
        filing: { status: 'PENDING' },
        business: { status: 'PENDING' },
        management: { status: 'PENDING' },
      },
    };
    await this.db.aiTask.createMany({
      data: [
        {
          id,
          companyCik: cik,
          section: 'company-update',
          status: 'IDLE',
          leaseUntil: new Date(0),
        },
      ],
      skipDuplicates: true,
    });

    await this.state(cik); // Mark expired work failed before allowing an explicit retry.
    const claimed = await this.db.aiTask.updateMany({
      where: { id, status: { notIn: active } },
      data: {
        status: 'QUEUED',
        token: randomUUID(),
        leaseUntil: lease(),
        progress: json(progress),
        error: null,
      },
    });
    // Return the already-running task instead of enqueueing a duplicate.
    if (!claimed.count) return this.state(cik);
    return this.state(cik);
  }
  async tick() {
    if (this.working) return;
    this.working = true;
    try {
      const task = await this.db.aiTask.findFirst({
        where: { section: 'company-update', status: 'QUEUED' },
        orderBy: { updatedAt: 'asc' },
      });
      if (!task) return;
      const saved = task.progress as unknown as CompanyUpdateProgress;
      if (
        saved?.mode !== 'FULL' ||
        saved.orchestrationVersion !== 'filing-incremental-v1'
      ) {
        await this.db.aiTask.updateMany({
          where: { id: task.id, token: task.token, status: 'QUEUED' },
          data: {
            status: 'FAILED',
            error: '旧版队列需显式更新确认，不自动执行付费任务',
            leaseUntil: new Date(0),
            token: null,
          },
        });
        return;
      }
      const claimed = await this.db.aiTask.updateMany({
        where: { id: task.id, token: task.token, status: 'QUEUED' },
        data: { status: 'GENERATING', leaseUntil: lease() },
      });
      if (!claimed.count) return;
      await this.run(
        task.id,
        task.companyCik,
        task.token!,
        task.progress as unknown as CompanyUpdateProgress,
      );
    } finally {
      this.working = false;
    }
  }
  private async run(
    id: string,
    cik: string,
    token: string,
    progress: CompanyUpdateProgress,
  ) {
    let leaseLost = false;
    const heartbeat = setInterval(() => {
      void this.db.aiTask
        .updateMany({
          where: { id, token, status: 'GENERATING' },
          data: { leaseUntil: lease() },
        })
        .then((x) => {
          if (!x.count) leaseLost = true;
        })
        .catch(() => {
          leaseLost = true;
        });
    }, 30000);
    heartbeat.unref();
    const save = async () => {
      if (leaseLost) throw new ConflictException('更新任务租约失效');
      const changed = await this.db.aiTask.updateMany({
        where: { id, token, status: 'GENERATING' },
        data: { progress: json(progress), leaseUntil: lease() },
      });
      if (!changed.count) throw new ConflictException('更新任务租约失效');
    };
    const stage = async <T>(key: UpdateStage, work: () => Promise<T>) => {
      progress.stages[key] = {
        status: 'RUNNING',
        updatedAt: new Date().toISOString(),
      };
      await save();
      try {
        const result = await work();
        progress.stages[key] = {
          status: 'SUCCESS',
          updatedAt: new Date().toISOString(),
        };
        await save();
        return result;
      } catch (e) {
        progress.stages[key] = {
          status: 'FAILED',
          error: e instanceof Error ? e.message.slice(0, 300) : '更新失败',
          updatedAt: new Date().toISOString(),
        };
        await save();
        return undefined;
      }
    };
    try {
      if (progress.mode === 'FULL')
        await stage('financials', async () => {
          const detail = await this.companies.getCompany(cik, true);
          if (detail.valuationRefresh?.status === 'FAILED')
            throw Error(
              `${detail.valuationRefresh.error}；实际估值报告期 ${detail.valuationRefresh.asOf ?? '缺失'}，原检查时间 ${detail.valuationRefresh.checkedAt ?? '缺失'}`,
            );
          if (detail.financialStatus !== 'READY')
            throw new Error('财务数据仍在其他任务中获取，请稍后重试');
        });
      if (progress.mode === 'FULL' && this.proxy)
        await stage('proxy', async () => {
          const outcome = await this.proxy!.update(cik, save);
          if (!['READY', 'NOT_APPLICABLE'].includes(outcome.status))
            throw Error(outcome.reason ?? '代理声明未完整更新');
        });
      const jobs = await stage('filing', async () => {
        if (!this.incremental)
          throw Error('增量研究服务未配置，禁止回退旧付费流程');
        const jobs = await this.incremental.plan(cik, false);
        progress.research = jobs;
        await save();
        return jobs;
      });
      if (jobs && this.incremental)
        await stage('business', () => this.incremental!.updateRevenue(cik));
      else progress.stages.business = { status: 'SKIPPED' };
      progress.stages.management = { status: 'SKIPPED' };
      if (jobs && this.incremental)
        await stage('management', async () => {
          await this.incremental!.execute(cik, jobs, save);
          if (
            jobs.some((j) =>
              ['BLOCKED', 'FAILED', 'RUNNING', 'PENDING'].includes(j.status),
            )
          )
            throw Error('部分研究待处理或失败，已完成结果保留');
        });
      const stages = Object.values(progress.stages);
      const failed = stages.some((x) => x.status === 'FAILED');
      const status = failed
        ? stages.some((x) => x.status === 'SUCCESS')
          ? 'PARTIAL'
          : 'FAILED'
        : 'READY';
      await this.db.aiTask.updateMany({
        where: { id, token, status: 'GENERATING' },
        data: {
          status,
          progress: json(progress),
          error: failed ? '部分阶段更新失败，已有有效数据已保留' : null,
          leaseUntil: new Date(0),
          token: null,
        },
      });
    } catch {
      await this.db.aiTask.updateMany({
        where: { id, token },
        data: {
          status: 'FAILED',
          error: '任务中断，已有有效数据已保留',
          progress: json(progress),
          leaseUntil: new Date(0),
          token: null,
        },
      });
    } finally {
      clearInterval(heartbeat);
    }
  }
}
