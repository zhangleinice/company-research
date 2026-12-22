/** Explicit isolated PostgreSQL + HTTP integration; never touches application data. */
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import request from 'supertest';
import { ResearchReportsModule } from '../src/modules/research-reports/research-reports.module';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { configureApp } from '../src/setup';

const dbTest = process.env.RUN_RESEARCH_REPORT_DB === '1' ? it : it.skip;
dbTest(
  'migrates, upserts, clears, isolates companies and persists across API restarts',
  async () => {
    if (!process.env.DATABASE_URL)
      process.loadEnvFile(resolve(__dirname, '../.env'));
    const schema = `research_report_test_${randomUUID().replaceAll('-', '')}`;
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set('schema', schema);
    const migration = spawnSync(
      process.execPath,
      [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'],
      {
        cwd: resolve(__dirname, '..'),
        env: { ...process.env, DATABASE_URL: url.toString() },
        encoding: 'utf8',
      },
    );
    expect(migration.status).toBe(0);
    const db = new PrismaService({
      datasources: { db: { url: url.toString() } },
    });
    async function application() {
      const module = await Test.createTestingModule({
        imports: [ResearchReportsModule],
      })
        .overrideProvider(PrismaService)
        .useValue(db)
        .compile();
      const app = module.createNestApplication();
      configureApp(app);
      await app.init();
      return app;
    }
    let app: Awaited<ReturnType<typeof application>> | undefined;
    try {
      for (const [cik, ticker] of [
        ['0000000001', 'ONE'],
        ['0000000002', 'TWO'],
      ])
        await db.company.create({ data: { cik, ticker } });
      app = await application();
      const path = '/api/companies/0000000001/research-report';
      const http = () => request(app!.getHttpServer());
      expect((await http().get(path).expect(200)).body.report).toBeNull();
      const save = (section: string, content: string) =>
        http().put(path).send({ section, content }).expect(200);
      const [one, two] = await Promise.all([
        save('businessModel', 'one'),
        save('financialAnalysis', 'two'),
      ]);
      expect(one.body.report.id).toBe(two.body.report.id);
      const first = (await http().get(path)).body.report;
      expect(first.sections.businessModel.content).toBe('one');
      expect(first.sections.financialAnalysis.content).toBe('two');
      await save('businessModel', 'edited');
      const cleared = (await save('businessModel', '')).body.report;
      expect(cleared.sections.financialAnalysis).toEqual(
        first.sections.financialAnalysis,
      );
      expect(cleared.createdAt).toBe(first.createdAt);
      expect(await db.researchReport.count()).toBe(1);
      const other = '/api/companies/0000000002/research-report';
      expect((await http().get(other)).body.report).toBeNull();
      const company = await db.company.findUniqueOrThrow({
        where: { cik: '0000000002' },
      });
      const legacy = '# Original\n\n| A | B |\n| - | - |\n| 1 | 2 |';
      await db.researchReport.create({
        data: { companyId: company.id, content: legacy },
      });
      expect((await http().get(other)).body.report.content).toBe(legacy);
      await http()
        .put(other)
        .send({ section: 'valuation', content: '  note\n\nline 2' })
        .expect(200);
      await http().put(other).send({ content: 'replace' }).expect(400);
      await app.close();
      app = await application();
      const reloaded = (await http().get(path)).body.report;
      expect(reloaded.sections.businessModel.content).toBe('');
      expect(reloaded.sections.financialAnalysis.content).toBe('two');
      expect(reloaded.sections.valuation.content).toBe('');
      const preserved = (await http().get(other)).body.report;
      expect(preserved.content).toBe(legacy);
      expect(preserved.sections.valuation.content).toBe('  note\n\nline 2');
      await db.company.update({
        where: { id: company.id },
        data: { financialStatus: 'READY', lastFetchedAt: new Date() },
      });
      expect((await http().get(other)).body.report).toEqual(preserved);
      const attemptedDeletion = db.company.delete({
        where: { id: company.id },
      });
      await expect(attemptedDeletion).rejects.toMatchObject({ code: 'P2003' });
    } finally {
      await app?.close();
      await db.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await db.$disconnect();
    }
  },
  60000,
);
