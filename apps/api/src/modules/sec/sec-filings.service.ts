import { validateProxy } from './proxy-identity';
import { validateCurrentReportHeader } from './current-report-parser';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { load } from 'cheerio';
import type { AiFiling, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SecClient } from './sec.client';
import {
  parseFilingSections,
  SECTION_PARSER_VERSION,
  validateFilingIdentity,
  type ParsedFiling,
  type ParsedSection,
  type SectionParagraph,
} from '../ai-research/filing-sections';
import { qname } from '../revenue/parser/facts.cjs';
import {
  discoverFilings,
  filingIdentity,
  record,
  validateFilingReference,
  type FilingDiscovery,
  type SecFilingReference,
} from './filing-identity';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
// PostgreSQL JSONB reorders object keys; identity compares values, never serialization order.
const same = isDeepStrictEqual;
const json = (v: unknown) =>
  JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
export interface SecFilingDocument {
  filing: SecFilingReference;
  html: string;
  hash: string;
  fetchedAt: string;
}
interface RawIndex {
  version: 1;
  identity: ReturnType<typeof filingIdentity>;
  hash: string;
  fetchedAt: string;
}
interface SectionCache {
  version: 1;
  identity: ReturnType<typeof filingIdentity>;
  inputHash: string;
  parserVersion: string;
  sections: Record<
    string,
    Omit<ParsedSection, 'paragraphs'> & { paragraphHash: string }
  >;
}

/** Single-company source cache only: no AI, financial formulas, or background acquisition. */
@Injectable()
export class SecFilingsService {
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly snapshots = new Map<
    string,
    { expires: number; data: unknown }
  >();
  private readonly root: string;
  constructor(
    private readonly client: SecClient,
    private readonly db: PrismaService,
    config: ConfigService,
  ) {
    this.root = resolve(
      __dirname,
      '../../..',
      config.get<string>('SEC_FILINGS_DIR') || 'data/sec-filings',
    );
  }
  private shared<T>(key: string, work: () => Promise<T>): Promise<T> {
    const old = this.pending.get(key);
    if (old) return old as Promise<T>;
    const result = work().finally(() => this.pending.delete(key));
    this.pending.set(key, result);
    return result;
  }
  private cik(cik: string) {
    if (!/^\d{10}$/.test(cik) || /^0+$/.test(cik))
      throw Error('需要有效10位CIK');
  }
  async atomic(path: string, data: string | Buffer) {
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, data);
      await rename(temp, path);
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }
  proxyIndex(cik: string) {
    this.cik(cik);
    return join(this.root, cik, 'proxy-statement.json');
  }
  async submissions(cik: string, refresh = false): Promise<unknown> {
    this.cik(cik);
    const memory = this.snapshots.get(cik);
    if (!refresh && memory && memory.expires > Date.now())
      return structuredClone(memory.data);
    return this.shared(`submissions:${cik}`, async () => {
      const path = join(this.root, cik, 'submissions.json.gz');
      if (!refresh) {
        try {
          const saved = JSON.parse(
            gunzipSync(await readFile(path), {
              maxOutputLength: 20 * 1024 * 1024,
            }).toString(),
          );
          if (
            record(saved) &&
            saved.version === 1 &&
            typeof saved.fetchedAt === 'string' &&
            Date.parse(saved.fetchedAt) + 60000 > Date.now() &&
            record(saved.data) &&
            String(saved.data.cik).padStart(10, '0') === cik
          ) {
            this.remember(cik, saved.data, Date.parse(saved.fetchedAt) + 60000);
            return saved.data;
          }
        } catch {
          /* Missing/corrupt source cache is not a successful empty index. */
        }
      }
      const data = await this.client.getJson(
        `https://data.sec.gov/submissions/CIK${cik}.json`,
      );
      if (!record(data) || String(data.cik).padStart(10, '0') !== cik)
        throw Error('Submissions公司身份不匹配');
      const fetchedAt = new Date().toISOString();
      await this.atomic(
        path,
        gzipSync(JSON.stringify({ version: 1, fetchedAt, data })),
      );
      this.remember(cik, data, Date.now() + 60000);
      return structuredClone(data);
    });
  }
  private remember(cik: string, data: unknown, expires: number) {
    this.snapshots.delete(cik);
    if (this.snapshots.size >= 50)
      this.snapshots.delete(this.snapshots.keys().next().value!);
    this.snapshots.set(cik, { data: structuredClone(data), expires });
  }
  /** Supplements index pages only when recent cannot establish the current annual window. */
  async discover(cik: string, refresh = false): Promise<FilingDiscovery> {
    const raw = await this.submissions(cik, refresh);
    let result = discoverFilings(raw, cik);
    const root = raw as Record<string, unknown>,
      filings = root.filings as Record<string, unknown>;
    const pages = Array.isArray(filings.files)
      ? [...filings.files]
          .filter(record)
          .sort((a, b) => String(b.filingTo).localeCompare(String(a.filingTo)))
      : [];
    const merged = { ...(filings.recent as Record<string, unknown[]>) };
    let loaded = 0;
    for (const page of pages) {
      if (result.coverage === 'COMPLETE') break;
      if (loaded >= 10) {
        result.diagnostics.push('历史申报索引达到单次10页保护上限');
        break;
      }
      if (
        result.annual &&
        typeof page.filingTo === 'string' &&
        page.filingTo < result.annual.reportDate!
      )
        break;
      if (
        typeof page.name !== 'string' ||
        !new RegExp(`^CIK${cik}-submissions-\\d+\\.json$`).test(page.name)
      ) {
        result.diagnostics.push('历史索引名称未核准');
        continue;
      }
      const history = await this.client.getJson(
        `https://data.sec.gov/submissions/${page.name}`,
      );
      if (!record(history) || !Array.isArray(history.form))
        throw Error('历史申报索引格式无效');
      if (
        history.cik !== undefined &&
        String(history.cik).padStart(10, '0') !== cik
      )
        throw Error('历史申报索引公司身份不匹配');
      const before = merged.form.length;
      const added = history.form.length;
      for (const key of new Set([
        ...Object.keys(merged),
        ...Object.keys(history),
      ])) {
        if (!Array.isArray(merged[key]) && !Array.isArray(history[key]))
          continue;
        const left = Array.from(
          { length: before },
          (_, i) => merged[key]?.[i] ?? null,
        );
        const right = Array.from({ length: added }, (_, i) =>
          Array.isArray(history[key]) ? (history[key][i] ?? null) : null,
        );
        merged[key] = [...left, ...right];
      }
      loaded++;
      result = discoverFilings(
        { ...root, filings: { ...filings, recent: merged } },
        cik,
      );
      result.scope = 'recent+historical';
    }
    await this.atomic(
      join(this.root, cik, 'discovery.json'),
      JSON.stringify(result),
    );
    return result;
  }
  /** Reads only the last discovered window; never refreshes an expired index on GET. */
  async cachedDiscovery(cik: string): Promise<FilingDiscovery | null> {
    this.cik(cik);
    try {
      const saved = JSON.parse(
        await readFile(join(this.root, cik, 'discovery.json'), 'utf8'),
      ) as FilingDiscovery;
      if (
        saved.cik !== cik ||
        !Array.isArray(saved.filings) ||
        !['COMPLETE', 'INCOMPLETE'].includes(saved.coverage) ||
        !Array.isArray(saved.diagnostics) ||
        !saved.diagnostics.every((x) => typeof x === 'string') ||
        !/^\d{4}-\d{2}-\d{2}$/.test(saved.checkedAt)
      )
        return null;
      for (const filing of saved.filings) {
        validateFilingReference(filing);
        if (filing.cik !== cik) return null;
      }
      const sorted = [...saved.filings].sort(
        (a, b) =>
          (b.reportDate ?? '').localeCompare(a.reportDate ?? '') ||
          b.filingDate.localeCompare(a.filingDate),
      );
      const annual = sorted.find((f) => f.formType === '10-K') ?? null;
      return {
        ...saved,
        annual,
        quarterlies: annual
          ? sorted.filter(
              (f) =>
                f.formType === '10-Q' && f.reportDate! > annual.reportDate!,
            )
          : [],
      };
    } catch {
      return null;
    }
  }
  folder(f: SecFilingReference) {
    validateFilingReference(f);
    return join(this.root, f.cik, f.accessionNumber, f.primaryDocument);
  }
  async archivedDocument(
    f: SecFilingReference,
    hash: string,
  ): Promise<SecFilingDocument | null> {
    if (!/^[a-f0-9]{64}$/.test(hash)) return null;
    try {
      const html = gunzipSync(
        await readFile(join(this.folder(f), hash + '.html.gz')),
        { maxOutputLength: 20 * 1024 * 1024 },
      ).toString('utf8');
      return sha(html) === hash
        ? { filing: f, html, hash, fetchedAt: '' }
        : null;
    } catch {
      return null;
    }
  }
  async cachedDocument(
    f: SecFilingReference,
  ): Promise<SecFilingDocument | null> {
    const folder = this.folder(f);
    try {
      const index = JSON.parse(
        await readFile(join(folder, 'current.json'), 'utf8'),
      ) as RawIndex;
      if (
        index.version !== 1 ||
        !same(index.identity, filingIdentity(f)) ||
        !/^[a-f0-9]{64}$/.test(index.hash) ||
        !Number.isFinite(Date.parse(index.fetchedAt))
      )
        return null;
      const html = gunzipSync(
        await readFile(join(folder, `${index.hash}.html.gz`)),
        { maxOutputLength: 20 * 1024 * 1024 },
      ).toString('utf8');
      if (sha(html) !== index.hash) return null;
      return { filing: f, html, hash: index.hash, fetchedAt: index.fetchedAt };
    } catch {
      return null;
    }
  }
  async document(
    f: SecFilingReference,
    revalidate = false,
  ): Promise<SecFilingDocument> {
    this.folder(f);
    if (!revalidate) {
      const cached = await this.cachedDocument(f);
      if (cached) return cached;
    }
    return this.shared(
      `document:${JSON.stringify(filingIdentity(f))}`,
      async () => {
        if (!revalidate) {
          const cached = await this.cachedDocument(f);
          if (cached) return cached;
        }
        const html = await this.client.getText(f.sourceUrl);
        if (f.formType === 'DEF 14A') validateProxy(html, f.cik);
        else if (f.formType !== '8-K')
          validateFilingIdentity(
            html,
            { ...f, reportDate: f.reportDate!, filingType: f.formType },
            f.formType,
          );
        else {
          validateCurrentReportHeader(html, f);
        }
        const hash = sha(html),
          fetchedAt = new Date().toISOString(),
          folder = this.folder(f);
        await this.atomic(join(folder, `${hash}.html.gz`), gzipSync(html));
        await this.atomic(
          join(folder, 'current.json'),
          JSON.stringify({
            version: 1,
            identity: filingIdentity(f),
            hash,
            fetchedAt,
          }),
        );
        return { filing: f, html, hash, fetchedAt };
      },
    );
  }
  linkedUrl(f: SecFilingReference, filename: string, incorporatedUrl?: string) {
    this.folder(f);
    if (!/^[\w.-]{1,200}\.html?$/i.test(filename) || filename.includes('..'))
      throw Error('仅支持同申报目录下明确的HTML来源');
    if (incorporatedUrl) {
      const url = new URL(incorporatedUrl);
      const match =
        /^\/Archives\/edgar\/data\/(\d+)\/(\d{18})\/([\w.-]+\.html?)$/.exec(
          url.pathname,
        );
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.hostname !== 'www.sec.gov' ||
        url.port ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !match ||
        Number(match[1]) !== Number(f.cik) ||
        match[3] !== filename
      )
        throw Error('引用附件必须是同公司SEC归档中的明确HTML链接');
      url.protocol = 'https:';
      return url.href;
    }
    return new URL(filename, f.sourceUrl).href;
  }
  private linkedFolder(f: SecFilingReference, filename: string, url: string) {
    const local = new URL(filename, f.sourceUrl).href;
    return join(
      this.folder(f),
      'linked',
      url === local ? filename : sha(url) + '-' + filename,
    );
  }
  async cachedLinkedDocument(
    f: SecFilingReference,
    filename: string,
    incorporatedUrl?: string,
  ) {
    const url = this.linkedUrl(f, filename, incorporatedUrl),
      folder = this.linkedFolder(f, filename, url);
    try {
      const index = JSON.parse(
        await readFile(join(folder, 'current.json'), 'utf8'),
      );
      if (
        index.version !== 1 ||
        !same(index.parent, filingIdentity(f)) ||
        index.url !== url ||
        !/^([a-f0-9]{64})$/.test(index.hash)
      )
        return null;
      const html = gunzipSync(
        await readFile(join(folder, index.hash + '.html.gz')),
        { maxOutputLength: 20 * 1024 * 1024 },
      ).toString('utf8');
      if (sha(html) !== index.hash) return null;
      return { filename, url, html, hash: index.hash as string };
    } catch {
      return null;
    }
  }
  async linkedDocument(
    f: SecFilingReference,
    filename: string,
    incorporatedUrl?: string,
  ) {
    const cached = await this.cachedLinkedDocument(
      f,
      filename,
      incorporatedUrl,
    );
    if (cached) return cached;
    const url = this.linkedUrl(f, filename, incorporatedUrl);
    return this.shared('linked:' + url, async () => {
      const old = await this.cachedLinkedDocument(f, filename, incorporatedUrl);
      if (old) return old;
      const html = await this.client.getText(url),
        hash = sha(html),
        folder = this.linkedFolder(f, filename, url);
      await this.atomic(join(folder, hash + '.html.gz'), gzipSync(html));
      await this.atomic(
        join(folder, 'current.json'),
        JSON.stringify({
          version: 1,
          parent: filingIdentity(f),
          url,
          hash,
          fetchedAt: new Date().toISOString(),
        }),
      );
      return { filename, url, html, hash };
    });
  }
  /** Parsed text uses the existing AiFiling table. Old three-Item JSON is not relabeled. */
  async parsedFiling(f: SecFilingReference): Promise<AiFiling> {
    if (f.formType === '8-K' || f.formType === 'DEF 14A')
      throw Error('此入口仅解析10-K／10-Q；8-K请使用CurrentReportsService');
    const doc = await this.document(f);
    return this.shared(
      `parsed:${JSON.stringify(filingIdentity(f))}:${doc.hash}:${SECTION_PARSER_VERSION}`,
      async () => {
        const where = {
          companyCik_accessionNumber_parserVersion: {
            companyCik: f.cik,
            accessionNumber: f.accessionNumber,
            parserVersion: SECTION_PARSER_VERSION,
          },
        };
        const cached = await this.db.aiFiling.findUnique({ where });
        if (cached && this.restore(cached, doc)) return cached;
        const parsed = parseFilingSections(doc.html, {
          filingType: f.formType as '10-K' | '10-Q',
          identity: {
            ...f,
            reportDate: f.reportDate!,
            filingType: f.formType as '10-K' | '10-Q',
          },
          expectedInputHash: doc.hash,
        });
        const $ = load(doc.html, { xmlMode: true });
        const years = $('*')
          .toArray()
          .filter(
            (n) =>
              n.type === 'tag' &&
              n.attribs.name?.split(':').pop() === 'DocumentFiscalYearFocus' &&
              /^\{http:\/\/xbrl.sec.gov\/dei\/\d{4}\}/.test(
                qname(n, n.attribs.name) ?? '',
              ),
          )
          .map((n) => $(n).text().trim());
        if (
          !years.length ||
          years.some((y) => !/^\d{4}$/.test(y) || y !== years[0])
        )
          throw Error('缺少可靠财年标识，未保存解析缓存');
        const sections: Record<string, unknown> = {};
        const metadata: SectionCache = {
          version: 1,
          identity: filingIdentity(f),
          inputHash: doc.hash,
          parserVersion: SECTION_PARSER_VERSION,
          sections: {},
        };
        for (const [id, section] of Object.entries(parsed.sections)) {
          sections[id] = section.paragraphs;
          const { paragraphs, ...rest } = section;
          metadata.sections[id] = {
            ...rest,
            paragraphHash: sha(JSON.stringify(paragraphs)),
          };
        }
        sections._filingCache = metadata;
        const data = {
          companyCik: f.cik,
          accessionNumber: f.accessionNumber,
          filingType: f.formType,
          fiscalYear: Number(years[0]),
          filingDate: f.filingDate,
          reportDate: f.reportDate!,
          sourceUrl: f.sourceUrl,
          parserVersion: SECTION_PARSER_VERSION,
          sections: json(sections),
        };
        return this.db.aiFiling.upsert({ where, create: data, update: data });
      },
    );
  }
  private restore(row: AiFiling, doc: SecFilingDocument): ParsedFiling | null {
    if (!record(row.sections) || !record(row.sections._filingCache))
      return null;
    const meta = row.sections._filingCache as unknown as SectionCache;
    if (
      row.parserVersion !== SECTION_PARSER_VERSION ||
      meta.version !== 1 ||
      meta.parserVersion !== SECTION_PARSER_VERSION ||
      meta.inputHash !== doc.hash ||
      !same(meta.identity, filingIdentity(doc.filing)) ||
      row.companyCik !== doc.filing.cik ||
      row.accessionNumber !== doc.filing.accessionNumber ||
      row.filingType !== doc.filing.formType ||
      row.reportDate !== doc.filing.reportDate ||
      row.filingDate !== doc.filing.filingDate ||
      row.sourceUrl !== doc.filing.sourceUrl ||
      !record(meta.sections)
    )
      return null;
    const sections: Record<string, ParsedSection> = {};
    for (const [id, s] of Object.entries(meta.sections)) {
      const paragraphs = row.sections[id];
      if (
        !Array.isArray(paragraphs) ||
        !record(s) ||
        s.id !== id ||
        s.inputHash !== doc.hash ||
        !['FOUND', 'MISSING', 'AMBIGUOUS', 'UNBOUNDED', 'EMPTY'].includes(
          String(s.status),
        ) ||
        !paragraphs.every(
          (p) =>
            record(p) &&
            typeof p.id === 'string' &&
            typeof p.text === 'string' &&
            Number.isInteger(p.sourceLine),
        ) ||
        sha(JSON.stringify(paragraphs)) !== s.paragraphHash
      )
        return null;
      const { paragraphHash: _hash, ...rest } = s;
      void _hash;
      sections[id] = {
        ...rest,
        paragraphs: paragraphs as unknown as SectionParagraph[],
      };
    }
    const expected =
      doc.filing.formType === '10-K'
        ? [
            'Item 1',
            'Item 1A',
            'Item 1C',
            'Item 3',
            'Item 7',
            'Item 7A',
            'Item 8',
          ]
        : [
            'Part I Item 1',
            'Part I Item 2',
            'Part I Item 3',
            'Part I Item 4',
            'Part II Item 1',
            'Part II Item 1A',
          ];
    if (!same(Object.keys(sections).sort(), expected.sort())) return null;
    return {
      parserVersion: SECTION_PARSER_VERSION,
      filingType: doc.filing.formType as '10-K' | '10-Q',
      identity: {
        ...doc.filing,
        reportDate: doc.filing.reportDate!,
        filingType: doc.filing.formType as '10-K' | '10-Q',
      },
      identityVerified: true,
      inputHash: doc.hash,
      sections,
      diagnostics: Object.values(sections)
        .filter((s) => s.status !== 'FOUND')
        .map((s) => ({ section: s.id, status: s.status, reason: s.reason! })),
    };
  }
  /** Passive cache reader: never downloads or reparses a filing. */
  async cachedSections(f: SecFilingReference): Promise<ParsedFiling | null> {
    const doc = await this.cachedDocument(f);
    if (!doc) return null;
    const row = await this.db.aiFiling.findUnique({
      where: {
        companyCik_accessionNumber_parserVersion: {
          companyCik: f.cik,
          accessionNumber: f.accessionNumber,
          parserVersion: SECTION_PARSER_VERSION,
        },
      },
    });
    return row ? this.restore(row, doc) : null;
  }
  async sections(f: SecFilingReference): Promise<ParsedFiling> {
    const row = await this.parsedFiling(f),
      doc = await this.document(f),
      parsed = this.restore(row, doc);
    if (!parsed) throw Error('解析期间原文身份或hash发生变化，请重试');
    return parsed;
  }
}
