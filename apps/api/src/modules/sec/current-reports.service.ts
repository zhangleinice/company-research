import { attachmentResearchPlan } from './material-research-scope';
import { Injectable } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SecFilingsService } from './sec-filings.service';
import {
  filingIdentity,
  validateFilingReference,
  type SecFilingReference,
} from './filing-identity';
import {
  CURRENT_REPORT_PARSER_VERSION,
  parseCurrentReport,
  validateCurrentReportHeader,
  validateCurrentReportIndex,
  type ParsedCurrentReport,
} from './current-report-parser';
import { filingTableLocations } from '../ai-research/filing-sections';
import { digest } from '../ai-research/generation-checkpoint';
export interface CurrentReportSource {
  filename: string;
  url: string;
  hash: string | null;
  exhibit: string;
  items: string[];
  status:
    'AVAILABLE' | 'MISSING' | 'UNSUPPORTED' | 'NOT_SELECTED' | 'UNRESOLVED';
  reason: string | null;
  incorporated?: boolean;
}
export interface CurrentReportInputSource {
  filing: SecFilingReference;
  sourceHash: string;
  parserVersion: typeof CURRENT_REPORT_PARSER_VERSION;
  identityMethod: 'INLINE_XBRL' | 'SEC_FILING_INDEX';
  indexHash: string | null;
  parsed: ParsedCurrentReport;
  attachments: CurrentReportSource[];
  paragraphs: {
    id: string;
    text: string;
    filename: string;
    sourceUrl: string;
    sourceHash: string;
    item: string | null;
    table?: { rowKey: string; cells: string[] };
  }[];
  coverage: { status: 'COMPLETE' | 'INCOMPLETE'; reasons: string[] };
}
const parserFingerprint = () =>
  digest(
    ['./current-report-parser', './current-reports.service'].map((p) =>
      readFileSync(require.resolve(p), 'utf8'),
    ),
  );
const json = (v: unknown) =>
  JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
@Injectable()
export class CurrentReportsService {
  constructor(
    private readonly files: SecFilingsService,
    private readonly db: PrismaService,
  ) {}
  private where(f: SecFilingReference) {
    return {
      companyCik_accessionNumber_parserVersion: {
        companyCik: f.cik,
        accessionNumber: f.accessionNumber,
        parserVersion: CURRENT_REPORT_PARSER_VERSION,
      },
    };
  }
  private async identity(f: SecFilingReference, html: string, fetch: boolean) {
    const header = validateCurrentReportHeader(html, f);
    if (header.inlineVerified)
      return { method: 'INLINE_XBRL' as const, indexHash: null };
    const name = f.accessionNumber + '-index.html';
    const index = fetch
      ? await this.files.linkedDocument(f, name)
      : await this.files.cachedLinkedDocument(f, name);
    if (!index)
      throw Error('8-K非Inline身份需要已核实的同申报SEC索引，缓存不足');
    validateCurrentReportIndex(index.html, f);
    return { method: 'SEC_FILING_INDEX' as const, indexHash: index.hash };
  }
  async prepare(
    f: SecFilingReference,
    strategy: 'primary-v2' | 'legacy-v1' = 'primary-v2',
  ): Promise<CurrentReportInputSource> {
    validateFilingReference(f);
    if (f.formType !== '8-K') throw Error('仅支持正式8-K');
    const doc = await this.files.document(f),
      proof = await this.identity(f, doc.html, true),
      parsed = parseCurrentReport(doc.html),
      primaryLocations = filingTableLocations(doc.html);
    const tableAt = (
      locations: ReturnType<typeof filingTableLocations>,
      sourceLine: number,
      filename: string,
    ) => {
      const line = locations.lines[sourceLine];
      const row = locations.rows.find(
        (r) =>
          r.rowIndex === line?.rowIndex && r.tableIndex === line?.tableIndex,
      );
      if (!row || row.nested || row.rowSpan || row.cells.length !== 2)
        return undefined;
      return {
        rowKey: `${filename}:${row.tableIndex}:${row.rowIndex}`,
        cells: row.cells,
      };
    };
    const attachments: CurrentReportSource[] = [],
      reasons = [...parsed.diagnostics];
    const paragraphs: CurrentReportInputSource['paragraphs'] = parsed.sections
      .filter(
        (s) => s.status === 'FOUND' && s.item !== '9.01' && s.item !== '2.02',
      )
      .flatMap((s) =>
        s.paragraphs.map((p) => ({
          id: p.id,
          text: p.text,
          filename: f.primaryDocument,
          sourceUrl: f.sourceUrl,
          sourceHash: doc.hash,
          item: s.item,
          table: tableAt(primaryLocations, p.sourceLine, f.primaryDocument),
        })),
      );
    const requested = new Map<string, CurrentReportSource>();
    const plan = attachmentResearchPlan(parsed);
    for (const ref of parsed.references) {
      if (strategy === 'primary-v2') {
        const chosen = plan.find((p) => p.exhibit === ref.exhibit)!;
        const linked = ref.url ? new URL(ref.url, f.sourceUrl).href : '';
        if (!chosen.selected) {
          attachments.push({
            filename: ref.exhibit,
            url: linked,
            hash: null,
            exhibit: ref.exhibit,
            items: ref.items,
            status: 'NOT_SELECTED',
            reason: chosen.reason,
          });
          continue;
        }
        // Prefer a directly described press release, never use a legal reference as a full-contract fallback.
        if (!/press release/i.test(ref.url ?? '')) {
          const raw = (await import('cheerio')).load(doc.html);
          const row = raw('a[href]')
            .toArray()
            .find((a) => raw(a).attr('href') === ref.url);
          if (!row || !/press release/i.test(raw(row).text())) {
            attachments.push({
              filename: ref.exhibit,
              url: linked,
              hash: null,
              exhibit: ref.exhibit,
              items: ref.items,
              status: 'UNRESOLVED',
              reason: '核心信息不足，未可靠定位事件新闻稿或必要条款',
            });
            reasons.push(`Exhibit ${ref.exhibit}: 未可靠定位必要信息`);
            continue;
          }
        }
      }
      let filename = '',
        url = ref.url,
        reason = ref.reason;
      try {
        if (!url) throw Error(reason ?? '正文引用的附件没有可验证链接');
        const resolved = new URL(url, f.sourceUrl),
          base = new URL('.', f.sourceUrl);
        const local =
          resolved.origin === base.origin &&
          resolved.pathname.startsWith(base.pathname) &&
          !resolved.search &&
          !resolved.hash &&
          !resolved.pathname.slice(base.pathname.length).includes('/');
        if (!local && !ref.incorporated)
          throw Error('附件不属于同一申报目录或包含未核准跳转');
        filename = resolved.pathname.split('/').at(-1)!;
        url = this.files.linkedUrl(
          f,
          filename,
          local ? undefined : resolved.href,
        );
        const prior = requested.get(url);
        if (prior) {
          prior.items = [...new Set([...prior.items, ...ref.items])];
          continue;
        }
        const data = await this.files.linkedDocument(
            f,
            filename,
            ref.incorporated ? url : undefined,
          ),
          locations = filingTableLocations(data.html),
          lines = locations.lines;
        const meaningful = lines.filter(
          (l) => !l.navigation && !/^\d+$/.test(l.text),
        );
        if (!meaningful.some((l) => /[A-Za-z]{3}/.test(l.text)))
          throw Error('附件没有可验证正文');
        const source: CurrentReportSource = {
          filename,
          url,
          hash: data.hash,
          exhibit: ref.exhibit,
          items: ref.items,
          status: 'AVAILABLE',
          reason: null,
          incorporated: ref.incorporated ?? false,
        };
        requested.set(url, source);
        attachments.push(source);
        meaningful.forEach((p, n) =>
          paragraphs.push({
            id: `Exhibit ${ref.exhibit} [${filename}]:p${n + 1}`,
            text: p.text,
            filename,
            sourceUrl: url!,
            sourceHash: data.hash,
            item: null,
            table: tableAt(locations, p.sourceLine, url!),
          }),
        );
      } catch (e) {
        reason = e instanceof Error ? e.message : '必要附件不可获取';
        attachments.push({
          filename: filename || ref.exhibit,
          url: url ?? '',
          hash: null,
          exhibit: ref.exhibit,
          items: ref.items,
          status:
            filename && !/\.html?$/i.test(filename) ? 'UNSUPPORTED' : 'MISSING',
          reason,
          incorporated: ref.incorporated ?? false,
        });
        reasons.push(`Exhibit ${ref.exhibit}: ${reason}`);
      }
    }
    for (const item of f.items ?? [])
      if (
        item !== '9.01' &&
        item !== '2.02' &&
        !parsed.sections.some((s) => s.item === item && s.status === 'FOUND')
      )
        reasons.push(`SEC元数据Item ${item}未可靠解析`);
    const source: CurrentReportInputSource = {
      filing: f,
      sourceHash: doc.hash,
      parserVersion: CURRENT_REPORT_PARSER_VERSION,
      identityMethod: proof.method,
      indexHash: proof.indexHash,
      parsed,
      attachments,
      paragraphs,
      coverage: { status: reasons.length ? 'INCOMPLETE' : 'COMPLETE', reasons },
    };
    const envelope = {
      version: 1,
      identity: filingIdentity(f),
      parserFingerprint: parserFingerprint(),
      sourceHash: doc.hash,
      payloadHash: digest(source),
      payload: source,
    };
    const data = {
      companyCik: f.cik,
      accessionNumber: f.accessionNumber,
      filingType: '8-K',
      filingDate: f.filingDate,
      reportDate: f.reportDate ?? '',
      fiscalYear: Number(f.filingDate.slice(0, 4)),
      sourceUrl: f.sourceUrl,
      parserVersion: CURRENT_REPORT_PARSER_VERSION,
      sections: json({
        _currentReportCache: envelope,
        yearBasis: 'FILING_CALENDAR_INDEX_NOT_FISCAL_YEAR',
        missingReportDate: f.reportDate === null,
      }),
    };
    await this.db.aiFiling.upsert({
      where: this.where(f),
      create: data,
      update: data,
    });
    return source;
  }
  /** No discovery, downloads, reparsing or writes on passive reads. */
  async cached(
    f: SecFilingReference,
  ): Promise<CurrentReportInputSource | null> {
    const doc = await this.files.cachedDocument(f);
    if (!doc) return null;
    const row = await this.db.aiFiling.findUnique({ where: this.where(f) });
    const cache = (
      row?.sections as {
        _currentReportCache?: {
          version: number;
          identity: unknown;
          parserFingerprint: string;
          sourceHash: string;
          payloadHash: string;
          payload: CurrentReportInputSource;
        };
      } | null
    )?._currentReportCache;
    if (
      !row ||
      row.filingType !== '8-K' ||
      row.companyCik !== f.cik ||
      row.accessionNumber !== f.accessionNumber ||
      row.sourceUrl !== f.sourceUrl ||
      row.filingDate !== f.filingDate ||
      row.reportDate !== (f.reportDate ?? '') ||
      !cache ||
      cache.version !== 1 ||
      digest(cache.identity) !== digest(filingIdentity(f)) ||
      cache.parserFingerprint !== parserFingerprint() ||
      cache.sourceHash !== doc.hash ||
      digest(cache.payload) !== cache.payloadHash
    )
      return null;
    try {
      const proof = await this.identity(f, doc.html, false);
      if (proof.indexHash !== cache.payload.indexHash) return null;
      for (const a of cache.payload.attachments) {
        if (a.status === 'AVAILABLE') {
          const linked = await this.files.cachedLinkedDocument(
            f,
            a.filename,
            a.incorporated ? a.url : undefined,
          );
          if (!linked || linked.hash !== a.hash || linked.url !== a.url)
            return null;
        } else if (
          a.status !== 'NOT_SELECTED' &&
          a.status !== 'UNRESOLVED' &&
          /\.html?$/i.test(a.filename) &&
          (await this.files.cachedLinkedDocument(
            f,
            a.filename,
            a.incorporated ? a.url : undefined,
          ))
        )
          return null;
      }
      return cache.payload;
    } catch {
      return null;
    }
  }
  async verify(source: CurrentReportInputSource) {
    const current = await this.cached(source.filing);
    if (!current || digest(current) !== digest(source))
      throw Error('8-K正文、索引或附件缓存身份／hash发生变化，未发布');
  }
}
