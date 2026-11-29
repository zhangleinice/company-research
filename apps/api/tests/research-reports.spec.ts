import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ResearchReport } from '@prisma/client';
import { ResearchReportsService } from '../src/modules/research-reports/research-reports.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';

function setup() {
  const rows = new Map<string, ResearchReport>();
  let tick = 0;
  const db = {
    company: {
      findUnique: jest.fn(async ({ where }: { where: { cik: string } }) =>
        ['0000000001', '0000000002'].includes(where.cik)
          ? { id: `company-${where.cik}`, cik: where.cik }
          : null,
      ),
    },
    researchReport: {
      findUnique: jest.fn(
        async ({ where }: { where: { companyId: string } }) =>
          rows.get(where.companyId) ?? null,
      ),
      upsert: jest.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { companyId: string };
          create: { companyId: string; content: string };
          update: { content: string };
        }) => {
          const previous = rows.get(where.companyId);
          const now = new Date(Date.UTC(2026, 10, 28, 0, 0, tick++));
          const row = previous
            ? { ...previous, content: update.content, updatedAt: now }
            : {
                id: `report-${rows.size}`,
                ...create,
                createdAt: now,
                updatedAt: now,
              };
          rows.set(where.companyId, row);
          return row;
        },
      ),
    },
  };
  return {
    db,
    rows,
    service: new ResearchReportsService(db as unknown as PrismaService),
  };
}

describe('ResearchReportsService', () => {
  it('returns null before creation and preserves Markdown exactly on first save', async () => {
    const { service, db } = setup();
    expect((await service.get('0000000001')).report).toBeNull();
    const content = '# Research\n\n  Personal judgment\n';
    const result = await service.save('0000000001', {
      content,
      companyId: 'company-0000000002',
    });
    expect(result.report?.content).toBe(content);
    expect(result.report?.companyId).toBe('company-0000000001');
    expect(typeof result.report?.updatedAt).toBe('string');
    expect(db.researchReport.upsert).toHaveBeenCalledWith({
      where: { companyId: 'company-0000000001' },
      create: { companyId: 'company-0000000001', content },
      update: { content },
    });
  });
  it('updates the same row, preserves createdAt and supports an empty report', async () => {
    const { service, rows } = setup();
    const first = await service.save('0000000001', { content: 'first' });
    const second = await service.save('0000000001', { content: 'updated' });
    expect(second.report?.id).toBe(first.report?.id);
    expect(second.report?.createdAt).toBe(first.report?.createdAt);
    expect(second.report?.updatedAt).not.toBe(first.report?.updatedAt);
    const cleared = await service.save('0000000001', { content: '' });
    expect(cleared.report?.content).toBe('');
    expect(cleared.report).not.toBeNull();
    expect(rows.size).toBe(1);
  });
  it('isolates reports by resolved company ID and surfaces save failures', async () => {
    const { service, db } = setup();
    await service.save('0000000001', { content: 'one' });
    expect((await service.get('0000000002')).report).toBeNull();
    await service.save('0000000002', { content: 'two' });
    db.researchReport.upsert.mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    await expect(
      service.save('0000000001', { content: 'failed' }),
    ).rejects.toThrow('database unavailable');
    expect((await service.get('0000000001')).report?.content).toBe('one');
    expect((await service.get('0000000002')).report?.content).toBe('two');
  });
  it('rejects invalid identities and non-string bodies without writing', async () => {
    const { service, db } = setup();
    for (const cik of ['GOOGL', '1', '0000000000', '../company'])
      await expect(service.get(cik)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    await expect(service.get('0000000003')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    for (const body of [
      null,
      {},
      [],
      { content: null },
      { content: 0 },
      { content: false },
    ])
      await expect(service.save('0000000001', body)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    expect(db.researchReport.upsert).not.toHaveBeenCalled();
  });
});
