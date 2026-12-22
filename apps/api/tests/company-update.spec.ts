import { CompanyUpdateService } from '../src/modules/ai-research/company-update.service';
import type { PrismaService } from '../src/modules/prisma/prisma.service';
import type { CompanyService } from '../src/modules/company/company.service';
import type { CompanyUpdateProgress } from '@company-research/shared';

function setup() {
  let task: Record<string, unknown> | null = null;
  const db = {
    company: { findUnique: jest.fn().mockResolvedValue({ cik: '0001652044' }) },
    aiSummary: { findMany: jest.fn().mockResolvedValue([]) },
    aiTask: {
      findUnique: jest.fn(async () => task),
      createMany: jest.fn(async ({ data }) => {
        if (task) return { count: 0 };
        task = { ...data[0], progress: {}, updatedAt: new Date(), token: null };
        return { count: 1 };
      }),
      findFirst: jest.fn(async () => (task?.status === 'QUEUED' ? task : null)),
      updateMany: jest.fn(async ({ where, data }) => {
        if (
          !task ||
          (where.status &&
            (typeof where.status === 'string'
              ? task.status !== where.status
              : where.status.notIn?.includes(task.status))) ||
          (where.token !== undefined && where.token !== task.token)
        )
          return { count: 0 };
        task = { ...task, ...data, updatedAt: new Date() };
        return { count: 1 };
      }),
    },
  };
  const companies = {
    getCompany: jest.fn().mockResolvedValue({ financialStatus: 'READY' }),
  };
  const incremental = {
    plan: jest.fn().mockResolvedValue([
      {
        kind: 'annualResearch',
        accessionNumber: 'a',
        reportDate: '2025-12-31',
        status: 'PENDING',
        reason: null,
      },
    ]),
    updateRevenue: jest.fn().mockResolvedValue(undefined),
    execute: jest.fn(async (_cik, jobs, save) => {
      for (const job of jobs) job.status = 'SUCCESS';
      await save();
    }),
  };
  const proxy = { update: jest.fn().mockResolvedValue({ status: 'READY' }) };
  const service = new CompanyUpdateService(
    db as unknown as PrismaService,
    companies as unknown as CompanyService,
    incremental as never,
    proxy as never,
  );
  return { service, db, companies, incremental, proxy, task: () => task };
}
describe('incremental unified company update', () => {
  it('coalesces repeated clicks, retains financial refresh, and only invokes the incremental coordinator', async () => {
    const { service, incremental, companies } = setup();
    const states = await Promise.all([
      service.start('0001652044', 'FULL'),
      service.start('0001652044', 'FULL'),
    ]);
    expect(states.every((s) => s.status === 'QUEUED')).toBe(true);
    await service.tick();
    expect(companies.getCompany).toHaveBeenCalledTimes(1);
    expect(incremental.plan).toHaveBeenCalledTimes(1);
    expect(incremental.plan).toHaveBeenCalledWith('0001652044', false);
    expect(incremental.execute).toHaveBeenCalledTimes(1);
    expect((await service.state('0001652044')).status).toBe('READY');
  });
  it('keeps revenue and annual work running on partial proxy parsing', async () => {
    const e = setup();
    e.proxy.update.mockResolvedValueOnce({ status: 'PARTIAL' });
    await e.service.start('0001652044', 'FULL');
    await e.service.tick();
    expect(e.proxy.update).toHaveBeenCalledTimes(1);
    expect(e.incremental.execute).toHaveBeenCalledTimes(1);
    expect(e.incremental.updateRevenue).toHaveBeenCalledTimes(1);
    expect(
      (await e.service.state('0001652044')).progress?.stages.proxy?.status,
    ).toBe('FAILED');
  });
  it('marks valuation refresh failure partial with the retained period instead of claiming fresh valuation data', async () => {
    const e = setup();
    e.companies.getCompany.mockResolvedValueOnce({
      financialStatus: 'READY',
      valuationRefresh: {
        status: 'FAILED',
        asOf: '2025-09-30',
        checkedAt: '2025-11-01',
        error: '估值缓存更新失败，旧数据保留',
      },
    } as never);
    await e.service.start('0001652044', 'FULL');
    await e.service.tick();
    const state = await e.service.state('0001652044');
    expect(state.status).toBe('PARTIAL');
    expect(state.progress?.stages.financials.error).toContain('2025-09-30');
  });
  it('records independent research failure as partial without losing financial success', async () => {
    const { service, incremental, task } = setup();
    incremental.execute.mockImplementationOnce(async (_cik, jobs, save) => {
      jobs[0].status = 'FAILED';
      await save();
    });
    await service.start('0001652044', 'FULL');
    await service.tick();
    expect(task()?.status).toBe('PARTIAL');
    expect(
      (task()?.progress as CompanyUpdateProgress).stages.financials.status,
    ).toBe('SUCCESS');
  });
  it('does not invoke any generation if discovery fails', async () => {
    const { service, incremental } = setup();
    incremental.plan.mockRejectedValueOnce(Error('incomplete discovery'));
    await service.start('0001652044', 'FULL');
    await service.tick();
    expect(incremental.execute).not.toHaveBeenCalled();
    expect((await service.state('0001652044')).status).toBe('PARTIAL');
  });
  it('preserves expired progress and requires an explicit update after restart', async () => {
    const e = setup();
    await e.service.start('0001652044', 'FULL');
    const interrupted = e.task()!;
    interrupted.status = 'GENERATING';
    interrupted.leaseUntil = new Date(0);
    (interrupted.progress as CompanyUpdateProgress).research = [
      {
        kind: 'annualResearch',
        accessionNumber: 'completed-before-restart',
        reportDate: '2025-12-31',
        status: 'SUCCESS',
        reason: null,
      },
    ];
    const state = await e.service.state('0001652044');
    expect(state.status).toBe('FAILED');
    expect(state.progress?.research?.[0].status).toBe('SUCCESS');
    await e.service.tick();
    expect(e.incremental.execute).not.toHaveBeenCalled();
    await e.service.start('0001652044', 'FULL');
    await e.service.tick();
    expect(e.incremental.plan).toHaveBeenCalledTimes(1);
    expect((await e.service.state('0001652044')).status).toBe('READY');
  });
  it('does not execute a queued legacy update automatically after deployment', async () => {
    const e = setup();
    await e.service.start('0001652044', 'FULL');
    delete (e.task()!.progress as CompanyUpdateProgress).orchestrationVersion;
    await e.service.tick();
    expect((await e.service.state('0001652044')).status).toBe('FAILED');
    expect(e.incremental.execute).not.toHaveBeenCalled();
  });
  it('continues independent filing research when the revenue adapter fails', async () => {
    const e = setup();
    e.incremental.updateRevenue.mockRejectedValueOnce(
      Error('revenue coverage conflict'),
    );
    await e.service.start('0001652044', 'FULL');
    await e.service.tick();
    expect(e.incremental.execute).toHaveBeenCalledTimes(1);
    const state = await e.service.state('0001652044');
    expect(state.status).toBe('PARTIAL');
    expect(state.progress?.research?.[0].status).toBe('SUCCESS');
  });
  it('initialization and passive reads never enqueue paid work, including repeated visits', async () => {
    const { service, incremental, companies } = setup();
    await service.start('0001652044', 'INITIAL');
    await service.state('0001652044');
    await service.start('0001652044', 'INITIAL');
    await service.tick();
    expect(incremental.plan).not.toHaveBeenCalled();
    expect(companies.getCompany).not.toHaveBeenCalled();
    expect((await service.state('0001652044')).status).toBe('IDLE');
  });
});
