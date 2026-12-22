import {
  Injectable,
  Controller,
  Get,
  Param,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProxyStatement } from '@company-research/shared';
import { SecFilingsService } from '../sec/sec-filings.service';
import {
  discoverFilings,
  record,
  validateFilingReference,
  type SecFilingReference,
} from '../sec/filing-identity';
import { PrismaService } from '../prisma/prisma.service';
import { parseProxy } from './parser';
import { validateProxy } from '../sec/proxy-identity';
export const parserVersion = 'proxy-v2';
type Index = Omit<ProxyStatement, 'compensation' | 'ownership'>;
type Filing = NonNullable<Index['filing']>;
function ref(cik: string, f: Filing): SecFilingReference {
  const result = { ...f, cik, items: null };
  if (f.formType !== 'DEF 14A') throw Error('申报类型不匹配');
  validateFilingReference(result);
  return result;
}
export function proxyCandidates(cik: string, data: unknown) {
  if (
    !record(data) ||
    String(data.cik).padStart(10, '0') !== cik ||
    !record(data.filings) ||
    !record(data.filings.recent)
  )
    throw Error('申报清单无法确认');
  const r = data.filings.recent;
  if (!Array.isArray(r.form)) throw Error('申报类型缺失');
  const unique = new Map<string, Filing>();
  for (const [i, form] of r.form.entries()) {
    if (form !== 'DEF 14A') continue;
    const get = (k: string) =>
      Array.isArray(r[k]) ? String(r[k][i] ?? '') : '';
    const accessionNumber = get('accessionNumber'),
      primaryDocument = get('primaryDocument');
    const f: Filing = {
      accessionNumber,
      primaryDocument,
      formType: 'DEF 14A',
      filingDate: get('filingDate'),
      reportDate: get('reportDate') || null,
      meetingDate: null,
      sourceUrl: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accessionNumber.replaceAll('-', '')}/${primaryDocument}`,
    };
    ref(cik, f);
    if (f.filingDate > new Date().toISOString().slice(0, 10))
      throw Error('代理声明申报日期尚未到达');
    if (
      unique.has(accessionNumber) &&
      JSON.stringify(unique.get(accessionNumber)) !== JSON.stringify(f)
    )
      throw Error('申报身份冲突');
    unique.set(accessionNumber, f);
  }
  return [...unique.values()].sort((a, b) =>
    b.filingDate.localeCompare(a.filingDate),
  );
}
const empty = (cik: string): Index => ({
  cik,
  status: 'NOT_FETCHED',
  parserVersion,
  sourceHash: null,
  checkedAt: null,
  filing: null,
  annualUrl: null,
  reason: null,
});
function unavailable(index: Index): ProxyStatement {
  const section = {
    status: 'NOT_FETCHED' as const,
    table: null,
    reason: index.reason,
  };
  return { ...index, compensation: section, ownership: section };
}
@Injectable()
export class ProxyService {
  constructor(private readonly files: SecFilingsService) {}
  private pending = new Map<string, Promise<ProxyStatement>>();
  private path(f: SecFilingReference, hash: string) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw Error('文件校验失败');
    return join(this.files.folder(f), hash + '.' + parserVersion + '.json');
  }
  private async parsed(f: SecFilingReference, hash: string) {
    try {
      const data = JSON.parse(
        await readFile(this.path(f, hash), 'utf8'),
      ) as ProxyStatement;
      if (
        data.cik === f.cik &&
        data.sourceHash === hash &&
        data.parserVersion === parserVersion &&
        data.filing &&
        data.filing.accessionNumber === f.accessionNumber &&
        data.filing.primaryDocument === f.primaryDocument &&
        data.filing.filingDate === f.filingDate &&
        data.filing.reportDate === f.reportDate &&
        data.filing.sourceUrl === f.sourceUrl &&
        data.filing.formType === f.formType &&
        data.compensation &&
        data.ownership
      )
        return data;
    } catch {
      /* No usable result for this document. */
    }
    return null;
  }
  async read(cik: string): Promise<ProxyStatement> {
    const annualUrl =
      (await this.files.cachedDiscovery(cik))?.annual?.sourceUrl ?? null;
    let index: Index = { ...empty(cik), annualUrl };
    try {
      const stored = JSON.parse(
        await readFile(this.files.proxyIndex(cik), 'utf8'),
      ) as Index;
      if (stored.cik !== cik) throw Error();
      const reference = stored.filing ? ref(cik, stored.filing) : null;
      index = { ...stored, annualUrl: stored.annualUrl ?? annualUrl };
      if (index.parserVersion !== parserVersion) throw Error();
      if (!reference || !index.sourceHash || index.status === 'STALE')
        return unavailable(index);
      const doc = await this.files.cachedDocument(reference);
      if (doc?.hash !== index.sourceHash) throw Error();
      const data = await this.parsed(reference, doc.hash);
      if (data) return { ...data, ...index };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT')
        return unavailable(index);
    }
    return unavailable({
      ...index,
      status: 'STALE',
      reason: '缓存身份或版本不匹配，请更新数据',
    });
  }
  update(cik: string, guard: () => Promise<void> = async () => {}) {
    const prior = this.pending.get(cik);
    if (prior) return prior;
    const work = this.refresh(cik, guard).finally(() =>
      this.pending.delete(cik),
    );
    this.pending.set(cik, work);
    return work;
  }
  private async refresh(cik: string, guard: () => Promise<void>) {
    const index = empty(cik);
    index.checkedAt = new Date().toISOString();
    let result: ProxyStatement | undefined;
    try {
      const data = await this.files.submissions(cik);
      const list = proxyCandidates(cik, data);
      index.annualUrl = discoverFilings(data, cik).annual?.sourceUrl ?? null;
      for (const [i, f] of list.entries()) {
        if (list[i + 1]?.filingDate === f.filingDate)
          throw Error('同日存在多份代理声明，无法唯一定位');
        index.filing = f;
        const reference = ref(cik, f);
        const doc = await this.files.document(reference);
        index.sourceHash = doc.hash;
        const old = await this.parsed(reference, doc.hash);
        if (
          old &&
          old.status !== 'FAILED' &&
          old.compensation.status !== 'FAILED' &&
          old.ownership.status !== 'FAILED'
        ) {
          Object.assign(index, {
            filing: old.filing,
            status: old.status,
            reason: old.reason,
          });
          result = { ...old, ...index };
          break;
        }
        validateProxy(doc.html, cik);
        const parsed = parseProxy(doc.html, f.reportDate);
        if (parsed === 'special') {
          index.filing = null;
          index.sourceHash = null;
          continue;
        }
        if (!parsed) throw Error('无法确认年度股东大会性质');
        index.filing = { ...f, meetingDate: parsed.meetingDate };
        const { compensation, ownership } = parsed;
        const count = Number(!!compensation.table) + Number(!!ownership.table);
        index.status =
          count === 2
            ? 'READY'
            : count
              ? 'PARTIAL'
              : [compensation, ownership].some((x) => x.status === 'FAILED')
                ? 'FAILED'
                : 'UNAVAILABLE';
        index.reason = count === 2 ? null : '部分或全部表格不可用，请核对原文';
        result = { ...index, compensation, ownership };
        await guard();
        await this.files.atomic(
          this.path(reference, doc.hash),
          JSON.stringify(result),
        );
        break;
      }
      if (!result) {
        const complete =
          record(data) &&
          record(data.filings) &&
          Array.isArray(data.filings.files) &&
          !data.filings.files.length;
        index.status = complete ? 'NOT_APPLICABLE' : 'STALE';
        index.reason = complete
          ? '未找到适用的年度代理声明'
          : '近期申报范围不足，无法确认适用文件';
      }
    } catch (e) {
      index.status = 'FAILED';
      index.sourceHash = null;
      index.reason = e instanceof Error ? e.message : '代理声明获取失败';
      result = undefined;
    }
    await guard();
    await this.files.atomic(this.files.proxyIndex(cik), JSON.stringify(index));
    return result ?? unavailable(index);
  }
}
@Controller('companies/:cik/proxy-statement')
export class ProxyController {
  constructor(
    private readonly db: PrismaService,
    private readonly proxy: ProxyService,
  ) {}
  @Get()
  async read(@Param('cik') cik: string) {
    if (!/^\d{10}$/.test(cik) || /^0+$/.test(cik))
      throw new BadRequestException('请使用有效10位CIK');
    if (
      !(await this.db.company.findUnique({
        where: { cik },
        select: { id: true },
      }))
    )
      throw new NotFoundException('公司不存在');
    return this.proxy.read(cik);
  }
}
