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
      const first = (
        await http()
          .put(path)
          .send({ content: '# One\n\n| A | B |\n| - | - |\n| 1 | 2 |' })
          .expect(200)
      ).body.report;
      const second = (
        await http().put(path).send({ content: 'edited' }).expect(200)
      ).body.report;
      expect(second.id).toBe(first.id);
      expect(second.createdAt).toBe(first.createdAt);
      expect(await db.researchReport.count()).toBe(1);
      await http()
        .get('/api/companies/0000000002/research-report')
        .expect(200, {
          cik: '0000000002',
          companyId: (
            await db.company.findUniqueOrThrow({ where: { cik: '0000000002' } })
          ).id,
          report: null,
        });
      await http()
        .put('/api/companies/0000000002/research-report')
        .send({ content: 'two' })
        .expect(200);
      await http().put(path).send({ content: null }).expect(400);
      expect((await http().get(path)).body.report.content).toBe('edited');
      await http().put(path).send({ content: '' }).expect(200);
      await app.close();
      app = await application();
      expect((await http().get(path).expect(200)).body.report.content).toBe('');
      expect(
        (
          await http()
            .get('/api/companies/0000000002/research-report')
            .expect(200)
        ).body.report.content,
      ).toBe('two');
      // Financial/AI updates only touch their own tables; report ownership is independent.
      const company = await db.company.findUniqueOrThrow({
        where: { cik: '0000000002' },
      });
      await db.company.update({
        where: { id: company.id },
        data: { financialStatus: 'READY', lastFetchedAt: new Date() },
      });
      expect(
        (await http().get('/api/companies/0000000002/research-report')).body
          .report.content,
      ).toBe('two');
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
