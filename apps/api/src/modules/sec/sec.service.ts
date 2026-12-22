import { createHash } from 'node:crypto';
import {
  cachedCapitalFlowFacts,
  companyFactsCapitalFlows,
} from '../financials/capital-flow-cache';
import { CAPITAL_OVERVIEW_POLICY } from '@company-research/shared';
import { SecFilingsService } from './sec-filings.service';
import {
  referenceFromSource,
  discoverFilings,
  filingReferences,
} from './filing-identity';
import { extractDepreciationDisclosures } from '../financials/depreciation-disclosure';
import type { DepreciationDisclosure } from '../financials/depreciation-amortization';
import {
  extractDebtDisclosures,
  hasDebtBalanceFacts,
  type DebtDisclosure,
  type DebtFiling,
} from '../financials/debt-disclosure';
import {
  BadGatewayException,
  Injectable,
  Optional,
  NotFoundException,
} from '@nestjs/common';
import { SecClient } from './sec.client';
import { companyWebsite, type CompanyWebsites } from '@company-research/shared';

import type {
  Company,
  CompanyListItem,
  CompanyListResponse,
} from '@company-research/shared';

type Profile = Omit<Company, 'ticker'> & {
  websites: CompanyWebsites;
  incorporation: string | null;
};
const TICKER_TTL = 24 * 60 * 60 * 1000;
const PROFILE_TTL = 60 * 60 * 1000;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}
export function normalizeCik(value: unknown): string {
  const cik = String(value);
  if (!/^\d{1,10}$/.test(cik) || Number(cik) === 0)
    throw new BadGatewayException('SEC returned an invalid CIK');
  return cik.padStart(10, '0');
}

@Injectable()
export class SecService {
  private tickers?: { value: Map<string, CompanyListItem>; expires: number };
  private tickerRequest?: Promise<Map<string, CompanyListItem>>;
  private readonly profiles = new Map<
    string,
    { value: Profile; expires: number }
  >();
  private readonly inFlight = new Map<string, Promise<Profile>>();

  constructor(
    private readonly client: SecClient,
    @Optional() private readonly filings?: SecFilingsService,
  ) {}

  getSubmissions(cik: string, refresh = false): Promise<unknown> {
    const normalized = normalizeCik(cik);
    return this.filings
      ? this.filings.submissions(normalized, refresh)
      : this.client.getJson(
          `https://data.sec.gov/submissions/CIK${normalized}.json`,
        );
  }

  async getCompanies(
    page: number,
    limit: number,
    query = '',
  ): Promise<CompanyListResponse> {
    const directory = await this.getTickers();
    const term = query.trim().toLowerCase();
    const companies = [...directory.values()].filter(
      (item) =>
        !term ||
        item.ticker.toLowerCase().includes(term) ||
        item.name?.toLowerCase().includes(term),
    );
    const start = (page - 1) * limit;
    return {
      source: 'SEC',
      total: companies.length,
      page,
      limit,
      data: companies.slice(start, start + limit),
    };
  }

  async getCompany(ticker: string): Promise<Company> {
    const company = (await this.getTickers()).get(ticker);
    if (!company)
      throw new NotFoundException(`Company ticker ${ticker} not found`);
    const profile = await this.getProfile(company.cik);
    return {
      ticker,
      cik: profile.cik,
      name: profile.name,
      sic: profile.sic,
      industry: profile.industry,
      fiscalYearEnd: profile.fiscalYearEnd,
    };
  }

  async getCompanyWebsites(cik: string): Promise<CompanyWebsites> {
    return (await this.getProfile(normalizeCik(cik))).websites;
  }

  async resolveCompany(input: string): Promise<CompanyListItem> {
    const directory = await this.getTickers();
    const company = /^\d{1,10}$/.test(input)
      ? [...directory.values()].find((item) => item.cik === normalizeCik(input))
      : directory.get(input.trim().toUpperCase());
    if (!company)
      throw new NotFoundException('Company not found in SEC directory');
    return company;
  }

  async getCompanyFacts(cik: string): Promise<unknown> {
    const expected = normalizeCik(cik);
    const data = await this.client.getJson(
      `https://data.sec.gov/api/xbrl/companyfacts/CIK${expected}.json`,
    );
    if (
      !object(data) ||
      normalizeCik(data.cik) !== expected ||
      !object(data.facts)
    )
      throw new BadGatewayException('SEC returned invalid company facts');
    return data;
  }

  /** One refresh batch, shared by financial normalization and valuation. No AI. */
  async getFinancialInputs(cik: string, refresh = false) {
    const expected = normalizeCik(cik);
    const submissions = await this.getSubmissions(expected, refresh);
    if (!object(submissions) || normalizeCik(submissions.cik) !== expected)
      throw Error('Submissions身份不匹配');
    this.profiles.delete(expected); // Future profile reads use this refreshed submissions snapshot.
    const facts = await this.getCompanyFacts(expected);
    let disclosures: DebtDisclosure[] = [],
      depreciationDisclosures: DepreciationDisclosure[] = [],
      diagnostics: string[] = [];
    if (hasDebtBalanceFacts(facts)) {
      try {
        const evidence = await this.getDebtDisclosures(expected, submissions);
        disclosures = evidence.disclosures;
        depreciationDisclosures = evidence.depreciationDisclosures ?? [];
        diagnostics = evidence.diagnostics;
      } catch {
        diagnostics = ['SEC债务及折旧补充暂不可用，保留CompanyFacts'];
      }
    }
    const inputIdentity = {
      companyFactsHash: createHash('sha256')
        .update(JSON.stringify(facts))
        .digest('hex'),
      submissionsHash: createHash('sha256')
        .update(JSON.stringify(submissions))
        .digest('hex'),
      acquiredAt: new Date().toISOString(),
    };
    const capital = {
      version: CAPITAL_OVERVIEW_POLICY,
      cik: expected,
      facts: [] as import('@company-research/shared').CapitalFlowFact[],
      periodEnd: null as string | null,
      diagnostics: [] as string[],
    };
    try {
      const f = discoverFilings(submissions, expected).annual;
      if (!f?.reportDate) throw Error('当前申报清单缺少正式年度基准');
      const filing: DebtFiling = {
        ...f,
        reportDate: f.reportDate!,
        filingType: '10-K',
      };
      capital.periodEnd = f.reportDate;
      capital.facts = companyFactsCapitalFlows(facts, filing);
      if (!this.filings) throw Error('统一财报原文缓存未配置');
      const doc = await this.filings.document(f);
      capital.facts.push(
        ...cachedCapitalFlowFacts(doc.html, filing).filter(
          (x) => x.end === f.reportDate,
        ),
      );
    } catch {
      capital.diagnostics.push(
        '当前年度现金流补充部分缺失或原文解析不支持；未补零',
      );
    }
    return {
      facts,
      submissions,
      disclosures,
      depreciationDisclosures,
      diagnostics,
      capital,
      inputIdentity,
      sic:
        typeof submissions.sic === 'number'
          ? String(submissions.sic)
          : text(submissions.sic),
      industry: text(submissions.sicDescription),
    };
  }

  /** Only missing annual ROIC dates and their comparative columns. */
  async historicalDebt(
    cik: string,
    submissions: unknown,
    ends: Set<string>,
    diagnostics: string[],
  ) {
    const docs: DebtDisclosure[] = [];
    if (
      !this.filings ||
      !object(submissions) ||
      normalizeCik(submissions.cik) !== cik ||
      !object(submissions.filings) ||
      !ends.size
    )
      return docs;
    const { recent, files } = submissions.filings;
    const earliest = [...ends].sort()[0];
    const seen = new Set<string>();
    const visit = async (index: unknown) => {
      if (
        !object(index) ||
        !Array.isArray(index.form) ||
        !Array.isArray(index.isInlineXBRL) ||
        !Array.isArray(index.accessionNumber)
      )
        return;
      const inline = new Set(
        index.accessionNumber.filter(
          (_, i) => Number((index.isInlineXBRL as unknown[])[i]) === 1,
        ),
      );
      for (const f of filingReferences({ cik, filings: { recent: index } }, cik)
        .filings) {
        if (
          f.formType !== '10-K' ||
          !f.reportDate ||
          !inline.has(f.accessionNumber) ||
          seen.has(f.accessionNumber) ||
          !ends.has(f.reportDate)
        )
          continue;
        seen.add(f.accessionNumber);
        try {
          const { html } = await this.filings!.document(f);
          const parsed = extractDebtDisclosures(html, {
            ...f,
            reportDate: f.reportDate,
            filingType: '10-K',
          });
          docs.push(...parsed);
          if (!parsed.length)
            diagnostics.push(f.accessionNumber + ': 历史债务报表未勾稽');
        } catch {
          diagnostics.push(f.accessionNumber + ': 历史债务原文或身份核对失败');
        }
      }
    };
    await visit(recent);
    for (const page of Array.isArray(files) ? files : []) {
      if (
        !object(page) ||
        typeof page.name !== 'string' ||
        !new RegExp('^CIK' + cik + '-submissions-[0-9]+[.]json$').test(
          page.name,
        ) ||
        typeof page.filingTo !== 'string' ||
        page.filingTo < earliest
      )
        continue;
      try {
        const index = await this.client.getJson(
          'https://data.sec.gov/submissions/' + page.name,
        );
        if (
          !object(index) ||
          (index.cik !== undefined && normalizeCik(index.cik) !== cik)
        )
          throw Error();
        await visit(index);
      } catch {
        diagnostics.push(page.name + ': 历史申报索引不可用');
      }
    }
    return docs;
  }

  /** Bounded single-company filings for debt and D&A; never used by directory/list reads. */
  async getDebtDisclosures(
    cik: string,
    submissions?: unknown,
  ): Promise<{
    disclosures: DebtDisclosure[];
    diagnostics: string[];
    depreciationDisclosures?: DepreciationDisclosure[];
    depreciationDiagnostics?: string[];
  }> {
    const expected = normalizeCik(cik);
    const sub = submissions ?? (await this.getSubmissions(expected));
    if (
      !object(sub) ||
      normalizeCik(sub.cik) !== expected ||
      !object(sub.filings) ||
      !object(sub.filings.recent)
    )
      throw new BadGatewayException('Invalid debt submissions identity');
    const r = sub.filings.recent;
    if (
      !Array.isArray(r.form) ||
      !Array.isArray(r.reportDate) ||
      !Array.isArray(r.filingDate) ||
      !Array.isArray(r.accessionNumber) ||
      !Array.isArray(r.primaryDocument)
    )
      return {
        disclosures: [],
        diagnostics: ['Submissions lacks document metadata'],
      };
    const filings: DebtFiling[] = [];
    let annual = 0,
      quarter = 0;
    for (let i = 0; i < r.form.length; i++) {
      const form = r.form[i];
      if (form === '10-K' ? annual >= 3 : form === '10-Q' ? quarter >= 1 : true)
        continue;
      const accn = r.accessionNumber[i],
        name = r.primaryDocument[i],
        report = r.reportDate[i],
        filed = r.filingDate[i];
      if (
        typeof accn !== 'string' ||
        !/^\d{10}-\d{2}-\d{6}$/.test(accn) ||
        typeof name !== 'string' ||
        !/^[\w.-]+\.html?$/i.test(name) ||
        typeof report !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(report) ||
        typeof filed !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(filed)
      )
        continue;
      if (form === '10-K') annual++;
      else quarter++;
      filings.push({
        cik: expected,
        filingType: form === '10-K' ? '10-K' : '10-Q',
        accessionNumber: accn,
        reportDate: report,
        filingDate: filed,
        sourceUrl: `https://www.sec.gov/Archives/edgar/data/${Number(expected)}/${accn.replaceAll('-', '')}/${name}`,
      });
    }
    const disclosures: DebtDisclosure[] = [],
      diagnostics: string[] = [],
      depreciationDisclosures: DepreciationDisclosure[] = [],
      depreciationDiagnostics: string[] = [];
    for (const filing of filings) {
      try {
        const html = this.filings
          ? (
              await this.filings.document(
                referenceFromSource(filing, filing.filingType ?? '10-K'),
              )
            ).html
          : await this.client.getText(filing.sourceUrl);
        try {
          depreciationDisclosures.push(
            ...extractDepreciationDisclosures(html, filing),
          );
        } catch {
          depreciationDiagnostics.push(
            `${filing.accessionNumber}: D&A disclosure unsupported`,
          );
        }
        const parsed = extractDebtDisclosures(html, filing);
        disclosures.push(...parsed);
        if (!parsed.length)
          diagnostics.push(
            `${filing.accessionNumber}: unsupported or unreconciled statement layout`,
          );
      } catch {
        diagnostics.push(
          `${filing.accessionNumber}: disclosure acquisition/identity/parse failed`,
        );
      }
    }
    return {
      disclosures,
      diagnostics,
      depreciationDisclosures,
      depreciationDiagnostics,
    };
  }

  private async getTickers(): Promise<Map<string, CompanyListItem>> {
    if (this.tickers && this.tickers.expires > Date.now())
      return this.tickers.value;
    if (!this.tickerRequest) {
      this.tickerRequest = this.loadTickers().finally(() => {
        this.tickerRequest = undefined;
      });
    }
    return this.tickerRequest;
  }

  private async loadTickers(): Promise<Map<string, CompanyListItem>> {
    const data = await this.client.getJson(
      'https://www.sec.gov/files/company_tickers.json',
    );
    if (!object(data) || Object.keys(data).length === 0)
      throw new BadGatewayException('SEC returned an invalid ticker mapping');
    const value = new Map<string, CompanyListItem>();
    for (const row of Object.values(data)) {
      if (!object(row) || typeof row.ticker !== 'string' || !row.ticker.trim())
        throw new BadGatewayException('SEC returned an invalid ticker entry');
      const ticker = row.ticker.toUpperCase();
      value.set(ticker, {
        ticker,
        cik: normalizeCik(row.cik_str),
        name: text(row.title),
      });
    }
    this.tickers = { value, expires: Date.now() + TICKER_TTL };
    return value;
  }

  async getValuationProfile(
    cik: string,
  ): Promise<{ sic: string | null; incorporation: string | null }> {
    const p = await this.getProfile(normalizeCik(cik));
    return { sic: p.sic, incorporation: p.incorporation };
  }

  private async getProfile(cik: string): Promise<Profile> {
    const cached = this.profiles.get(cik);
    if (cached && cached.expires > Date.now()) return cached.value;
    let request = this.inFlight.get(cik);
    if (!request) {
      request = this.loadProfile(cik).finally(() => {
        this.inFlight.delete(cik);
      });
      this.inFlight.set(cik, request);
    }
    return request;
  }

  private async loadProfile(cik: string): Promise<Profile> {
    const data = await this.getSubmissions(cik);
    if (!object(data) || normalizeCik(data.cik) !== cik)
      throw new BadGatewayException(
        'SEC returned an invalid submissions response',
      );
    const value: Profile = {
      cik,
      name: text(data.name),
      incorporation: text(data.stateOfIncorporation),
      sic:
        typeof data.sic === 'number' && Number.isFinite(data.sic)
          ? String(data.sic)
          : text(data.sic),
      industry: text(data.sicDescription),
      fiscalYearEnd: text(data.fiscalYearEnd),
      websites: {
        website: companyWebsite(data.website),
        investorWebsite: companyWebsite(data.investorWebsite),
      },
    };
    // Bound memory use; the least recently inserted profile is evicted first.
    this.profiles.delete(cik);
    if (this.profiles.size >= 500)
      this.profiles.delete(this.profiles.keys().next().value!);
    this.profiles.set(cik, { value, expires: Date.now() + PROFILE_TTL });
    return value;
  }
}
