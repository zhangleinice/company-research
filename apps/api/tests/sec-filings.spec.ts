import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { ConfigService } from '@nestjs/config';
import type { AiFiling } from '@prisma/client';
import { SecFilingsService } from '../src/modules/sec/sec-filings.service';
import { SecClient } from '../src/modules/sec/sec.client';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import {
  discoverFilings,
  referenceFromSource,
  validateFilingReference,
  type SecFilingReference,
} from '../src/modules/sec/filing-identity';
import { SecService } from '../src/modules/sec/sec.service';
import { RevenueService } from '../src/modules/revenue/revenue.service';
import { AiResearchService } from '../src/modules/ai-research/ai-research.service';
import { SummaryModel } from '../src/modules/ai-research/summary-model';
import { SECTION_PARSER_VERSION } from '../src/modules/ai-research/filing-sections';
const fixtureDir = join(__dirname, 'fixtures/debt-filings');
interface Fixture {
  ticker: string;
  cik: string;
  accessionNumber: string;
  reportDate: string;
  filingDate: string;
  sourceUrl: string;
  file: string;
}
const annual = JSON.parse(
  readFileSync(join(fixtureDir, 'manifest.json'), 'utf8'),
) as Fixture[];
const quarterly = JSON.parse(
  readFileSync(join(fixtureDir, 'latest-quarter-manifest.json'), 'utf8'),
) as Fixture[];
const reference = (f = annual[0], form: '10-K' | '10-Q' = '10-K') =>
  referenceFromSource(f, form);
function index(rows: Partial<SecFilingReference>[], cik = annual[0].cik) {
  const full = rows.map((r, i) => ({
    ...reference(),
    accessionNumber: `0001652044-26-${String(i + 1).padStart(6, '0')}`,
    ...r,
  }));
  return {
    cik: Number(cik),
    filings: {
      recent: Object.fromEntries(
        [
          'form',
          'accessionNumber',
          'reportDate',
          'filingDate',
          'primaryDocument',
          'items',
        ].map((key) => [
          key,
          full.map((r) =>
            key === 'form'
              ? r.formType
              : key === 'items'
                ? (r.items?.join(',') ?? '')
                : r[key as keyof SecFilingReference],
          ),
        ]),
      ),
      files: [] as Record<string, unknown>[],
    },
  };
}
describe('SEC filing discovery identity and window', () => {
  it('selects formal annual baseline and all subsequent quarterly report periods, with 8-K Items', () => {
    const raw = index([
      { formType: '10-K', reportDate: '2025-06-30', filingDate: '2025-07-30' },
      { formType: '10-Q', reportDate: '2025-03-31', filingDate: '2025-08-01' },
      ...['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30'].map(
        (reportDate) => ({
          formType: '10-Q' as const,
          reportDate,
          filingDate: reportDate,
        }),
      ),
      {
        formType: '8-K',
        reportDate: null,
        filingDate: '2025-01-01',
        items: ['2.02', '9.01'],
      },
      { formType: '10-K', reportDate: '2027-06-30', filingDate: '2027-07-30' },
    ]);
    (raw.filings.recent.form as unknown[]).push('10-K/A');
    const result = discoverFilings(raw, annual[0].cik, '2026-11-28');
    expect(result.annual?.reportDate).toBe('2025-06-30');
    expect(result.quarterlies).toHaveLength(4);
    expect(result.quarterlies[0].reportDate).toBe('2026-06-30');
    expect(result.events[0].items).toEqual(['2.02', '9.01']);
    expect(result.coverage).toBe('COMPLETE');
  });
  it('uses the entire submissions window, including other forms, to establish coverage', () => {
    const raw = index([{}]);
    raw.filings.recent.form.push('4');
    raw.filings.recent.filingDate.push('2024-01-01');
    expect(discoverFilings(raw, annual[0].cik).coverage).toBe('COMPLETE');
  });
  it('reports incomplete windows and rejects conflicting identities, missing periods and unsafe paths', () => {
    const f = reference();
    const raw = index([
      { ...f },
      { ...f, primaryDocument: 'other.htm' },
      { primaryDocument: '../evil.htm' },
      { reportDate: null },
    ]);
    const result = discoverFilings(raw, f.cik);
    expect(result.annual).toBeNull();
    expect(result.coverage).toBe('INCOMPLETE');
    expect(result.diagnostics.join(' ')).toMatch(/冲突/);
    expect(result.filings).toHaveLength(0);
    expect(() =>
      validateFilingReference({ ...f, cik: '0000000000' }),
    ).toThrow();
    expect(() => discoverFilings({ ...raw, cik: 123 }, f.cik)).toThrow();
  });
});

describe('shared raw filing and parsed cache (isolated disk, mocked database and network)', () => {
  let root: string;
  let rows: Map<string, AiFiling>;
  const client = { getText: jest.fn(), getJson: jest.fn() };
  const db = {
    aiFiling: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      upsert: jest.fn(),
    },
  };
  let service: SecFilingsService;
  const createService = () =>
    new SecFilingsService(
      client as unknown as SecClient,
      db as unknown as PrismaService,
      new ConfigService({ SEC_FILINGS_DIR: root }),
    );
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sec-filings-'));
    rows = new Map();
    client.getText.mockReset();
    client.getJson.mockReset();
    db.aiFiling.findUnique.mockImplementation(
      async ({ where }) => rows.get(JSON.stringify(where)) ?? null,
    );
    db.aiFiling.upsert.mockImplementation(async ({ where, create }) => {
      const row = { id: 'test', createdAt: new Date(), ...create } as AiFiling;
      rows.set(JSON.stringify(where), row);
      return row;
    });
    db.aiFiling.upsert.mockClear();
    service = createService();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const html = (f = annual[0]) =>
    gunzipSync(readFileSync(join(fixtureDir, f.file))).toString();
  it('downloads once for concurrent consumers and reuses verified disk contents across service lifetimes', async () => {
    const f = reference();
    client.getText.mockResolvedValue(html());
    const docs = await Promise.all([
      service.document(f),
      service.document(f),
      service.document(f),
    ]);
    expect(client.getText).toHaveBeenCalledTimes(1);
    expect(docs[0].hash).toBe(docs[2].hash);
    expect((await createService().document(f)).html).toBe(docs[0].html);
    expect(client.getText).toHaveBeenCalledTimes(1);
    expect(
      await service.cachedDocument({ ...f, filingDate: '2026-02-06' }),
    ).toBeNull();
  });
  it('refreshes Submissions before facts and reuses the same annual document for automatic capital supplements', async () => {
    const f = reference(),
      calls: string[] = [];
    client.getJson.mockImplementation(async (url: string) => {
      calls.push(url);
      if (url.includes('/submissions/')) return index([{ ...f }]);
      if (url.includes('/companyfacts/'))
        return { cik: f.cik, facts: { 'us-gaap': {} } };
      throw Error('Unexpected request');
    });
    client.getText.mockResolvedValue(html());
    const sec = new SecService(client as unknown as SecClient, service);
    const batch = await sec.getFinancialInputs(f.cik, true);
    expect(calls[0]).toContain('/submissions/');
    expect(calls[1]).toContain('/companyfacts/');
    expect(batch.capital.facts.length).toBeGreaterThan(0);
    expect(batch.capital.periodEnd).toBe(f.reportDate);
    expect(
      batch.capital.facts.every(
        (x) =>
          x.accessionNumber === f.accessionNumber && x.filed === f.filingDate,
      ),
    ).toBe(true);
    await service.document(f);
    expect(client.getText).toHaveBeenCalledTimes(1);
    expect(batch.inputIdentity.companyFactsHash).toHaveLength(64);
  });
  it('shares one source across financial supplements, revenue and AI preparation without calling AI', async () => {
    const f = reference();
    client.getText.mockResolvedValue(html());
    client.getJson.mockResolvedValue(index([{ ...f }]));
    const sec = new SecService(client as unknown as SecClient, service);
    const revenue = new RevenueService(
      db as unknown as PrismaService,
      client as unknown as SecClient,
      service,
    );
    await sec.getDebtDisclosures(f.cik);
    const metadata = await revenue.metadata(f.cik);
    expect(await revenue.html(metadata)).toBe(html());
    const model = { generate: jest.fn() };
    const ai = new AiResearchService(
      db as unknown as PrismaService,
      sec,
      client as unknown as SecClient,
      model as unknown as SummaryModel,
      undefined,
      service,
    );
    const prepared = await ai.prepareFiling(f.cik);
    expect(prepared.accessionNumber).toBe(f.accessionNumber);
    expect(client.getText).toHaveBeenCalledTimes(1);
    expect(client.getJson).toHaveBeenCalledTimes(1);
    expect(model.generate).not.toHaveBeenCalled();
  });
  it('rejects corrupted raw content and does not overwrite the last successful pointer on failed revalidation', async () => {
    const f = reference();
    client.getText.mockResolvedValue(html());
    const doc = await service.document(f);
    const folder = join(root, f.cik, f.accessionNumber, f.primaryDocument);
    const before = await readFile(join(folder, 'current.json'), 'utf8');
    client.getText.mockRejectedValueOnce(new Error('network unavailable'));
    await expect(service.document(f, true)).rejects.toThrow(
      'network unavailable',
    );
    expect(await readFile(join(folder, 'current.json'), 'utf8')).toBe(before);
    await writeFile(join(folder, `${doc.hash}.html.gz`), 'corrupted');
    expect(await service.cachedDocument(f)).toBeNull();
    await service.document(f);
    expect(client.getText).toHaveBeenCalledTimes(3);
  });
  it('rejects a source body with a conflicting company identity before publishing the cache', async () => {
    const f = reference();
    client.getText.mockResolvedValue(
      html(annual.find((f) => f.ticker === 'AAPL')!),
    );
    await expect(service.document(f)).rejects.toThrow();
    expect(await service.cachedDocument(f)).toBeNull();
  });
  it('requires actual parsing for old version-only JSON and invalidates on raw hash change, preserving old blobs', async () => {
    const f = reference();
    client.getText.mockResolvedValue(html());
    const key = JSON.stringify({
      companyCik_accessionNumber_parserVersion: {
        companyCik: f.cik,
        accessionNumber: f.accessionNumber,
        parserVersion: SECTION_PARSER_VERSION,
      },
    });
    rows.set(key, {
      parserVersion: SECTION_PARSER_VERSION,
      sections: { 'Item 1': [{ id: 'old', text: 'old' }] },
    } as unknown as AiFiling);
    const first = await service.parsedFiling(f);
    expect(db.aiFiling.upsert).toHaveBeenCalledTimes(1);
    const parsed = await service.sections(f);
    expect(parsed.identityVerified).toBe(true);
    expect(parsed.sections['Item 7'].paragraphs.length).toBeGreaterThan(0);
    expect(parsed.sections['Item 7'].paragraphs[0].sourceLine).toBeGreaterThan(
      0,
    );
    expect((await service.parsedFiling(f)).id).toBe(first.id);
    expect(db.aiFiling.upsert).toHaveBeenCalledTimes(1);
    const priorHash = parsed.inputHash;
    const revenue = new RevenueService(
      db as unknown as PrismaService,
      client as unknown as SecClient,
      service,
    );
    const metadata = { ...f, reportDate: f.reportDate!, fiscalYear: 2025 };
    await revenue.html(metadata);
    client.getText.mockResolvedValue(html() + '\n<!-- changed raw source -->');
    await service.document(f, true);
    expect(await revenue.html(metadata)).toContain('changed raw source');
    const changed = await service.sections(f);
    expect(changed.inputHash).not.toBe(priorHash);
    expect(db.aiFiling.upsert).toHaveBeenCalledTimes(2);
    const blobs = await readdir(
      join(root, f.cik, f.accessionNumber, f.primaryDocument),
    );
    expect(blobs.filter((p) => p.endsWith('.html.gz'))).toHaveLength(2);
  });
  it('keeps the legacy annual AI preparation on 10-K when newer 10-Q parsed rows coexist', async () => {
    const f = reference();
    client.getText.mockResolvedValue(html());
    const row = await service.parsedFiling(f);
    const q = reference(quarterly[0], '10-Q');
    client.getText.mockResolvedValue(html(quarterly[0]));
    await service.parsedFiling(q);
    db.aiFiling.findFirst.mockImplementation(async ({ where }) => {
      expect(where.filingType).toBe('10-K');
      return row;
    });
    const sec = new SecService(client as unknown as SecClient, service);
    const ai = new AiResearchService(
      db as unknown as PrismaService,
      sec,
      client as unknown as SecClient,
      {} as SummaryModel,
      undefined,
      service,
    );
    expect((await ai.prepareFiling(f.cik, false, true)).accessionNumber).toBe(
      f.accessionNumber,
    );
    expect(client.getText).toHaveBeenCalledTimes(2);
    expect(client.getJson).not.toHaveBeenCalled();
  });
  it('reuses parsed identity after PostgreSQL JSONB changes object key order', async () => {
    const f = reference();
    client.getText.mockResolvedValue(html());
    const row = await service.parsedFiling(f);
    const saved = row.sections as unknown as {
      _filingCache: { identity: Record<string, unknown> };
    };
    saved._filingCache.identity = Object.fromEntries(
      Object.entries(saved._filingCache.identity).reverse(),
    );
    expect((await service.sections(f)).identityVerified).toBe(true);
    expect(db.aiFiling.upsert).toHaveBeenCalledTimes(1);
    expect(client.getText).toHaveBeenCalledTimes(1);
  });
  it('does not reuse tampered section paragraphs under a valid version label', async () => {
    const f = reference();
    client.getText.mockResolvedValue(html());
    const row = await service.parsedFiling(f);
    (row.sections as unknown as Record<string, unknown>)['Item 7'] = [
      { id: 'bad', text: 'bad', sourceLine: 0 },
    ];
    await service.parsedFiling(f);
    expect(db.aiFiling.upsert).toHaveBeenCalledTimes(2);
  });
  it.each(['GOOGL', 'AAPL', 'MSFT', 'KO'])(
    'persists and restores full annual and quarterly section identity: %s',
    async (ticker) => {
      for (const [f, form] of [
        [annual.find((f) => f.ticker === ticker)!, '10-K'],
        [quarterly.find((f) => f.ticker === ticker)!, '10-Q'],
      ] as const) {
        client.getText.mockResolvedValue(html(f));
        const ref = reference(f, form);
        const parsed = await service.sections(ref);
        expect(parsed.identityVerified).toBe(true);
        expect(
          parsed.sections[form === '10-K' ? 'Item 7' : 'Part I Item 2'].status,
        ).toBe('FOUND');
        expect((await createService().sections(ref)).inputHash).toBe(
          parsed.inputHash,
        );
      }
      expect(client.getText).toHaveBeenCalledTimes(2);
    },
  );
  it('discovers 8-K metadata and permits raw caching without creating parsed or AI results', async () => {
    const f = { ...reference(), formType: '8-K' as const, reportDate: null };
    client.getText.mockResolvedValue(
      '<html><body>FORM 8-K Current report</body></html>',
    );
    expect((await service.document(f)).html).toContain('8-K');
    await expect(service.parsedFiling(f)).rejects.toThrow(
      'CurrentReportsService',
    );
    expect(db.aiFiling.upsert).not.toHaveBeenCalled();
  });
  it('shares submissions with disk reuse, explicit refresh, and failed refresh protection', async () => {
    const raw = index([
      {},
      { formType: '8-K', filingDate: '2024-01-01', reportDate: null },
    ]);
    client.getJson.mockResolvedValue(raw);
    await Promise.all([
      service.submissions(annual[0].cik),
      service.submissions(annual[0].cik),
    ]);
    await createService().submissions(annual[0].cik);
    expect(client.getJson).toHaveBeenCalledTimes(1);
    client.getJson.mockRejectedValueOnce(new Error('refresh failure'));
    await expect(service.submissions(annual[0].cik, true)).rejects.toThrow(
      'refresh failure',
    );
    expect(await createService().submissions(annual[0].cik)).toEqual(raw);
    client.getJson.mockResolvedValue({ ...raw, cik: 42 });
    await expect(service.submissions(annual[0].cik, true)).rejects.toThrow(
      '身份不匹配',
    );
  });
  it('reads a persisted discovery window passively and recomputes its baseline without network or writes', async () => {
    const f = reference();
    client.getJson.mockResolvedValue(
      index([
        {},
        {
          formType: '10-Q',
          reportDate: '2026-03-31',
          filingDate: '2026-04-30',
          accessionNumber: '0001652044-26-000019',
        },
      ]),
    );
    await service.discover(f.cik);
    client.getJson.mockClear();
    const passive = createService();
    const before = await readFile(join(root, f.cik, 'discovery.json'), 'utf8');
    const result = await passive.cachedDiscovery(f.cik);
    expect(result?.annual?.reportDate).toBe('2025-12-31');
    expect(result?.quarterlies).toHaveLength(1);
    expect(client.getJson).not.toHaveBeenCalled();
    expect(client.getText).not.toHaveBeenCalled();
    expect(await readFile(join(root, f.cik, 'discovery.json'), 'utf8')).toBe(
      before,
    );
    expect(await passive.cachedDiscovery('0000320193')).toBeNull();
  });
  it('loads only necessary historical index metadata and pads missing optional columns', async () => {
    const f = reference();
    const raw = index([{}]);
    delete raw.filings.recent.items;
    raw.filings.files = [
      { name: `CIK${f.cik}-submissions-001.json`, filingTo: '2026-01-01' },
    ];
    const history = index([
      {
        formType: '8-K',
        reportDate: null,
        filingDate: '2025-01-01',
        items: ['2.02'],
      },
    ]).filings.recent;
    history.accessionNumber = ['0001652044-25-000001'];
    client.getJson.mockResolvedValueOnce(raw).mockResolvedValueOnce(history);
    const result = await service.discover(f.cik);
    expect(result.scope).toBe('recent+historical');
    expect(result.coverage).toBe('COMPLETE');
    expect(result.annual?.items).toBeNull();
    expect(result.events[0].items).toEqual(['2.02']);
    expect(client.getText).not.toHaveBeenCalled();
    expect(
      JSON.parse(await readFile(join(root, f.cik, 'discovery.json'), 'utf8'))
        .annual.accessionNumber,
    ).toBe(result.annual?.accessionNumber);
  });
});
