import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecFilingsService } from '../src/modules/sec/sec-filings.service';
import { validateFilingReference } from '../src/modules/sec/filing-identity';
import { parseProxy } from '../src/modules/proxy-statement/parser';
import {
  ProxyController,
  proxyCandidates,
  ProxyService,
} from '../src/modules/proxy-statement/proxy.service';
const cik = '0000000123';
function submissions() {
  return {
    cik,
    filings: {
      files: [],
      recent: {
        form: ['DEF 14A', 'DEF 14A/A', 'DEFA14A', 'PRE 14A'],
        filingDate: ['2026-01-02'],
        reportDate: ['2026-03-05'],
        primaryDocument: ['proxy.htm'],
        accessionNumber: ['0000000321-26-000012'],
      },
    },
  };
}
const intro =
  '<ix:nonnumeric name="dei:EntityCentralIndexKey">123</ix:nonnumeric><ix:nonnumeric name="dei:DocumentType">DEF 14A</ix:nonnumeric><p>Annual Meeting of Shareholders March 5, 2026</p>';
const pay =
  '<h3>Summary Compensation Table</h3><table><tr><th>Name and Principal Position</th><th>Year</th><th>Salary ($)</th><th>Bonus</th><th>Total</th></tr><tr><td>A CEO</td><td>2025</td><td>1,234<script>evil()</script></td><td>0</td><td>1,234</td></tr></table><p>(1) Disclosure</p>';
const owners =
  '<p>Security Ownership as of January 1, 2026</p><table><tr><th colspan="2">Shares Beneficially Owned %</th></tr><tr><td>Directors as a group</td><td>12%</td></tr></table>';
function parse(html: string) {
  const result = parseProxy(intro + html, null);
  if (!result || result === 'special') throw Error();
  return result;
}
it('distinguishes proxy dates and exact types, rejects conflicting issuer', () => {
  const data = submissions();
  const [f] = proxyCandidates(cik, data);
  expect(proxyCandidates(cik, data)).toHaveLength(1);
  expect(() =>
    validateFilingReference({ ...f, cik, items: null, formType: '10-Q' }),
  ).toThrow();
  data.filings.recent.reportDate = [''];
  expect(proxyCandidates(cik, data)[0].reportDate).toBeNull();
  expect(() => proxyCandidates('0000000456', data)).toThrow();
});
it('keeps independent tables, rejects ambiguity, bad spans and institution-only holdings', () => {
  const p = parse(pay + owners);
  expect(p.compensation.table?.years).toEqual(['2025']);
  expect(p.compensation.table?.notes[0].text).toBe('Disclosure');
  expect(JSON.stringify(p)).not.toContain('evil');
  expect(p.ownership.table?.rows[0][0].colSpan).toBe(2);
  expect(parse(pay + pay + owners).compensation.status).toBe('UNRECOGNIZED');
  expect(
    parse(owners.replace('Directors as a group', 'External Fund')).ownership
      .table,
  ).toBeNull();
  const partial = parse(pay + owners.replace('colspan="2"', 'rowspan="5"'));
  expect(partial.ownership.status).toBe('FAILED');
  expect(partial.compensation.status).toBe('READY');
});
it('reuses verified HTML, isolates reads, invalidates versions and guards against new filing failures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'proxy-'));
  try {
    const client = { getText: jest.fn(async () => intro + pay + owners) };
    const files = new SecFilingsService(
      client as never,
      {} as never,
      { get: () => dir } as never,
    );
    const data = submissions();
    jest.spyOn(files, 'submissions').mockResolvedValue(data);
    const service = new ProxyService(files);
    expect((await service.read(cik)).status).toBe('NOT_FETCHED');
    expect(client.getText).not.toHaveBeenCalled();
    await Promise.all([service.update(cik), service.update(cik)]);
    expect((await service.read(cik)).status).toBe('READY');
    expect((await service.read('0000000456')).filing).toBeNull();
    const path = files.proxyIndex(cik);
    const index = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...index, parserVersion: 'old' }));
    expect((await service.read(cik)).status).toBe('STALE');
    expect((await service.update(cik)).status).toBe('READY');
    expect(client.getText).toHaveBeenCalledTimes(1);
    const reference = { ...proxyCandidates(cik, data)[0], cik, items: null };
    client.getText.mockResolvedValueOnce(
      intro + pay.replaceAll('1,234', '5,678') + owners,
    );
    await files.document(reference, true);
    expect((await service.read(cik)).status).toBe('STALE');
    expect((await service.update(cik)).sourceHash).not.toBe(index.sourceHash);
    const controller = new ProxyController(
      {
        company: { findUnique: jest.fn().mockResolvedValue({ id: 1 }) },
      } as never,
      service,
    );
    expect((await controller.read(cik)).status).toBe('READY');
    await expect(controller.read('../')).rejects.toThrow();
    expect(client.getText).toHaveBeenCalledTimes(2);
    data.filings.recent.accessionNumber[0] = '0000000321-26-000013';
    client.getText.mockResolvedValueOnce(intro.replace('123', '456') + pay);
    expect((await service.update(cik)).status).toBe('FAILED');
    expect((await service.read(cik)).compensation.table).toBeNull();
    client.getText.mockResolvedValueOnce(intro + pay);
    expect((await service.update(cik)).status).toBe('PARTIAL');
    expect((await service.read(cik)).compensation.status).toBe('READY');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('skips an explicit special meeting but never guesses between same-day filings', async () => {
  const data = submissions();
  const r = data.filings.recent;
  r.form.unshift('DEF 14A');
  r.primaryDocument.unshift('special.htm');
  r.reportDate.unshift('');
  r.filingDate.unshift('2026-02-11');
  r.accessionNumber.unshift('0000000321-26-000016');
  const files = {
    submissions: async () => data,
    document: jest.fn(async (f) => ({
      html:
        f.primaryDocument === 'special.htm'
          ? intro.replace('Annual Meeting', 'Special Meeting')
          : intro + pay + owners,
      hash: 'a'.repeat(64),
    })),
    folder: () => '/unused',
    atomic: jest.fn(),
    proxyIndex: () => '/unused',
  };
  const service = new ProxyService(files as never);
  expect((await service.update(cik)).filing?.primaryDocument).toBe('proxy.htm');
  r.filingDate[0] = r.filingDate[1];
  expect((await service.update(cik)).status).toBe('FAILED');
  expect(files.document).toHaveBeenCalledTimes(2);
});
