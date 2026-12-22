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
          update: Partial<ResearchReport>;
        }) => {
          const previous = rows.get(where.companyId);
          const now = new Date(Date.UTC(2026, 10, 28, 0, 0, tick++));
          const row = previous
            ? { ...previous, ...update, updatedAt: now }
            : {
                id: `report-${rows.size}`,
                businessModel: '',
                businessModelUpdatedAt: null,
                competitiveAdvantage: '',
                competitiveAdvantageUpdatedAt: null,
                financialAnalysis: '',
                financialAnalysisUpdatedAt: null,
                management: '',
                managementUpdatedAt: null,
                valuation: '',
                valuationUpdatedAt: null,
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
  it('only changes the selected section, preserving the legacy text and other dates', async () => {
    const { service, db, rows } = setup();
    const cik = '0000000001';
    expect((await service.get(cik)).report).toBeNull();
    const content = '  First\n\nSecond\n';
    const first = (
      await service.save(cik, { section: 'financialAnalysis', content })
    ).report!;
    expect(first.sections.financialAnalysis.content).toBe(content);
    expect(first.sections.valuation.updatedAt).toBeNull();
    expect(db.researchReport.upsert).toHaveBeenCalledWith({
      where: { companyId: first.companyId },
      create: {
        companyId: first.companyId,
        content: '',
        financialAnalysis: content,
        financialAnalysisUpdatedAt: expect.any(Date),
      },
      update: {
        financialAnalysis: content,
        financialAnalysisUpdatedAt: expect.any(Date),
      },
    });
    rows.get(first.companyId)!.content = '# V1';
    const save = (content: string) =>
      service.save(cik, { section: 'management', content });
    await save('A');
    expect((await save('B')).report?.sections.management.content).toBe('B');
    const last = (await save('')).report!;
    expect(last.id).toBe(first.id);
    expect(last.createdAt).toBe(first.createdAt);
    expect(last.content).toBe('# V1');
    expect(last.sections.financialAnalysis).toEqual(
      first.sections.financialAnalysis,
    );
    expect(last.sections.management.content).toBe('');
    expect(last.sections.management.updatedAt).toBeTruthy();
    expect(rows.size).toBe(1);
  });
  it('isolates reports by resolved company ID and surfaces save failures', async () => {
    const { service, db } = setup();
    await service.save('0000000001', { section: 'valuation', content: 'one' });
    expect((await service.get('0000000002')).report).toBeNull();
    await service.save('0000000002', { section: 'valuation', content: 'two' });
    db.researchReport.upsert.mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    await expect(
      service.save('0000000001', { section: 'valuation', content: 'failed' }),
    ).rejects.toThrow('database unavailable');
    expect(
      (await service.get('0000000001')).report?.sections.valuation.content,
    ).toBe('one');
    expect(
      (await service.get('0000000002')).report?.sections.valuation.content,
    ).toBe('two');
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
      { content: 'V1' },
      { section: 'content', content: 'unsafe' },
      { section: '__proto__', content: 'unsafe' },
      { section: 'management', content: 'x', valuation: 'overwrite' },
      { section: 'valuation', content: null },
      { content: 0 },
      { content: false },
    ])
      await expect(service.save('0000000001', body)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    expect(db.researchReport.upsert).not.toHaveBeenCalled();
  });
});
