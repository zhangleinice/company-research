import { IncrementalResearchService } from '../src/modules/ai-research/incremental-research.service';
import { generationDocument } from '../src/modules/ai-research/research-source-compatibility';
const f = (accessionNumber: string, formType = '8-K', items = ['8.01']) => ({
  cik: '0000000001',
  accessionNumber,
  formType,
  items,
  reportDate: '2026-03-31',
  filingDate: '2026-04-01',
});
function fixture() {
  const d = {
    coverage: 'COMPLETE',
    annual: { ...f('annual', '10-K'), reportDate: '2025-12-31' },
    quarterlies: [f('q3', '10-Q'), f('q2', '10-Q'), f('q1', '10-Q')],
    events: [
      f('event-ready'),
      ...Array.from({ length: 11 }, (_, i) => f('event-' + i)),
      ...Array.from({ length: 4 }, (_, i) =>
        f('earnings-' + i, '8-K', ['2.02', '9.01']),
      ),
      f('routine'),
    ],
  };
  const complete = new Set(['annual', 'q3', 'event-ready']);
  const failed = new Set<string>();
  let calls = 0;
  const db = {
    aiTask: {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null),
    },
    aiSummary: {
      findFirst: jest.fn(async ({ where }) =>
        failed.has(where.accessionNumber) ? {} : null,
      ),
    },
  };
  const files = { discover: jest.fn(async () => d) };
  const source = (acc: string) => ({
    parsed: {
      sections: [
        {
          item: '8.01',
          paragraphs: [{ text: 'The company completed a financing.' }],
        },
      ],
    },
    cacheKey: acc,
  });
  const annual = {
    prepare: jest.fn(async () => source('annual')),
    state: jest.fn(async () => ({
      status: complete.has('annual') ? 'READY' : 'NOT_GENERATED',
      record: complete.has('annual') ? {} : null,
    })),
    generate: jest.fn(async () => {
      calls++;
      complete.add('annual');
      return { record: { status: 'READY' } };
    }),
  };
  const quarterly = {
    prepare: jest.fn(async (_cik, acc) => source(acc)),
    state: jest.fn(async () => ({
      quarters: d.quarterlies.map((f) => ({
        filing: f,
        status: complete.has(f.accessionNumber) ? 'READY' : 'NOT_GENERATED',
        record: complete.has(f.accessionNumber) ? {} : null,
      })),
    })),
    generate: jest.fn(async (_cik, acc) => {
      calls++;
      if (failed.has(acc)) throw Error('upstream unknown');
      complete.add(acc);
      return { record: { status: 'READY' } };
    }),
  };
  const events = {
    prepare: jest.fn(async (_cik, acc) => source(acc)),
    state: jest.fn(async () => ({
      filings: d.events.map((f) => ({
        filing: f,
        status: complete.has(f.accessionNumber) ? 'READY' : 'NOT_GENERATED',
        record: complete.has(f.accessionNumber) ? {} : null,
      })),
    })),
    generate: jest.fn(async (_cik, acc) => {
      calls++;
      if (failed.has(acc)) throw Error('upstream unknown');
      complete.add(acc);
      return { record: { status: 'READY' } };
    }),
  };
  const reports = {
    prepare: jest.fn(async (f) =>
      f.accessionNumber === 'routine'
        ? {
            parsed: {
              sections: [
                {
                  item: '5.02',
                  paragraphs: [
                    {
                      text: 'annual equity awards include transitional awards',
                    },
                  ],
                },
              ],
            },
          }
        : source(f.accessionNumber),
    ),
  };
  const service = new IncrementalResearchService(
    db as never,
    files as never,
    annual as never,
    quarterly as never,
    events as never,
    reports as never,
    {} as never,
  );
  return {
    service,
    d,
    complete,
    failed,
    db,
    calls: () => calls,
    quarterly,
    events,
    files,
  };
}
describe('filing-level incremental plan and execution', () => {
  it('derives 13 new calls, reuses three accepted filings, skips five; second update makes zero new calls', async () => {
    const e = fixture(),
      jobs = await e.service.plan('0000000001');
    expect(jobs.filter((j) => j.status === 'PENDING')).toHaveLength(13);
    expect(jobs.filter((j) => j.status === 'REUSED')).toHaveLength(3);
    expect(jobs.filter((j) => j.status === 'SKIPPED')).toHaveLength(5);
    await e.service.execute('0000000001', jobs, async () => {});
    expect(e.calls()).toBe(13);
    const again = await e.service.plan('0000000001');
    await e.service.execute('0000000001', again, async () => {});
    expect(e.calls()).toBe(13);
  });
  it('retains independent completions after failure and never requeues known failed records', async () => {
    const e = fixture();
    const jobs = await e.service.plan('1');
    e.failed.add('q2');
    await e.service.execute('1', jobs, async () => {});
    expect(jobs.find((j) => j.accessionNumber === 'q2')?.status).toBe('FAILED');
    expect(jobs.find((j) => j.accessionNumber === 'event-10')?.status).toBe(
      'SUCCESS',
    );
    expect(
      (await e.service.plan('1')).find((j) => j.accessionNumber === 'q2')
        ?.status,
    ).toBe('BLOCKED');
  });
  it('discovers new periods and resets the annual window without deleting older results', async () => {
    const e = fixture();
    e.d.quarterlies.push(f('new-q', '10-Q'));
    expect(
      (await e.service.plan('1')).some((j) => j.accessionNumber === 'new-q'),
    ).toBe(true);
    e.d.annual = {
      ...e.d.annual,
      accessionNumber: 'new-annual',
      reportDate: '2026-12-31',
    };
    e.d.quarterlies = [];
    e.d.events = [];
    e.complete.delete('annual');
    const jobs = await e.service.plan('1');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].accessionNumber).toBe('new-annual');
    expect(e.complete.has('q3')).toBe(true);
  });
  it('aborts incomplete discovery without any generation', async () => {
    const e = fixture();
    e.d.coverage = 'INCOMPLETE';
    await expect(e.service.plan('1')).rejects.toThrow('不完整');
    expect(e.calls()).toBe(0);
  });
  it('reuses archived generation only when visible content and source hash agree', async () => {
    const old = {
        html: '<body><p>Research content</p><script>old()</script></body>',
        hash: 'old',
      },
      files = {
        cachedDocument: jest.fn(async () => ({
          html: '<body><p>Research content</p><script>new()</script></body>',
          hash: 'new',
        })),
        archivedDocument: jest.fn(async () => old),
      };
    expect(
      await generationDocument(files as never, {} as never, 'old'),
    ).toEqual(old);
    files.cachedDocument.mockResolvedValue({
      html: '<body><p>Changed terms</p></body>',
      hash: 'new',
    });
    expect(
      await generationDocument(files as never, {} as never, 'old'),
    ).toBeNull();
  });
});
