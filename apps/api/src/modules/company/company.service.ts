import { isObject } from '../financials/annual-financials';
import { annualAnalysis } from '../financials/annual-analysis';
import { annualRoaScope } from '../financials/roa-scope';
import { valuationBaseline } from '../valuation/baseline';
import { healthRatios } from '../financials/health-ratios';
import { verifiedLiquidity } from '../financials/financial-health';
import { annualCapitalAllocation } from '../financials/capital-allocation';
import {
  capitalOverview,
  readCapitalFlowCache,
} from '../financials/capital-overview';
import {
  cashFlowQualityMetrics,
  capexToOperatingCashFlow,
} from '../financials/cash-flow-calculations';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import {
  FINANCIAL_METRICS,
  type CompanyDetail,
  type CompanyListItem,
  type FinancialMode,
  type FinancialPeriod,
  type ResearchCompany,
  type ResearchListResponse,
} from '@company-research/shared';
import { SecService, normalizeCik } from '../sec/sec.service';
import { FinancialService } from '../financials/financial.service';
import { PrismaService } from '../prisma/prisma.service';
import { supplementAnnualCapital } from '../financials/annual-roic-capital';
import { hasDebtBalanceFacts } from '../financials/debt-disclosure';
import type { NormalizedPeriod } from '../financials/normalize-company-facts';

type Stored = Prisma.CompanyGetPayload<{
  include: { annualFinancials: true; quarterlyFinancials: true };
}>;
type StoredPeriod = Stored['annualFinancials'][number];
const financialRelations = {
  annualFinancials: { orderBy: { periodEnd: 'desc' as const }, take: 10 },
  quarterlyFinancials: { orderBy: { periodEnd: 'desc' as const }, take: 10 },
};
const listRelations = {
  annualFinancials: { orderBy: { periodEnd: 'desc' as const }, take: 1 },
  quarterlyFinancials: { orderBy: { periodEnd: 'desc' as const }, take: 1 },
};
function period(row: StoredPeriod, baseline?: unknown): FinancialPeriod {
  return {
    ...Object.fromEntries(
      FINANCIAL_METRICS.map((key) => [
        key,
        row[key] === null ? null : Number(row[key]),
      ]),
    ),
    ...verifiedLiquidity(
      row.cash === null ? null : Number(row.cash),
      row.marketableSecurities === null
        ? null
        : Number(row.marketableSecurities),
      row.totalDebt === null ? null : Number(row.totalDebt),
      row.sources,
    ),
    ...cashFlowQualityMetrics({
      fcf: row.fcf === null ? null : Number(row.fcf),
      revenue: row.revenue === null ? null : Number(row.revenue),
      operatingCashFlow:
        row.operatingCashFlow === null ? null : Number(row.operatingCashFlow),
      netIncome: row.netIncome === null ? null : Number(row.netIncome),
    }),
    capexToOcf: capexToOperatingCashFlow(
      row.capex === null ? null : Number(row.capex),
      row.operatingCashFlow === null ? null : Number(row.operatingCashFlow),
    ),
    ...healthRatios(
      {
        operatingIncome:
          row.operatingIncome === null ? null : Number(row.operatingIncome),
        totalDebt: row.totalDebt === null ? null : Number(row.totalDebt),
        cash: row.cash === null ? null : Number(row.cash),
        periodStart: row.periodStart.toISOString().slice(0, 10),
        periodEnd: row.periodEnd.toISOString().slice(0, 10),
        sources: row.sources,
      },
      baseline,
    ),
    fiscalYear: row.fiscalYear,
    fiscalQuarter: row.fiscalQuarter,
    periodStart: row.periodStart.toISOString().slice(0, 10),
    periodEnd: row.periodEnd.toISOString().slice(0, 10),
    currency: row.currency,
  } as FinancialPeriod;
}
function item(
  base: CompanyListItem,
  stored: Stored | undefined,
  mode: FinancialMode,
  baseline?: unknown,
): ResearchCompany {
  const data =
    mode === 'annual'
      ? stored?.annualFinancials[0]
      : stored?.quarterlyFinancials[0];
  return {
    ...base,
    id: stored?.id ?? null,
    industry: stored?.industry ?? null,
    isFavorite: stored?.isFavorite ?? false,
    financialStatus: stored?.financialStatus ?? 'NOT_FETCHED',
    lastFetchedAt: stored?.lastFetchedAt?.toISOString() ?? null,
    financial: data ? period(data, baseline) : null,
  };
}
function writePeriod(cik: string, row: NormalizedPeriod) {
  return {
    companyCik: cik,
    fiscalYear: row.fiscalYear,
    fiscalQuarter: row.fiscalQuarter,
    periodStart: new Date(row.periodStart),
    periodEnd: new Date(row.periodEnd),
    currency: row.currency,
    ...Object.fromEntries(FINANCIAL_METRICS.map((key) => [key, row[key]])),
    sources: JSON.parse(JSON.stringify(row.sources)) as Prisma.InputJsonValue,
  };
}

@Injectable()
export class CompanyService {
  private readonly pending = new Map<string, Promise<CompanyDetail>>();
  constructor(
    private readonly sec: SecService,
    private readonly financials: FinancialService,
    private readonly prisma: PrismaService,
  ) {}

  private pagination(page: number, limit: number) {
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new BadRequestException(
        'page must be positive; limit must be between 1 and 100',
      );
  }
  private query(value: string) {
    if (typeof value !== 'string' || value.length > 120)
      throw new BadRequestException('Search query is too long');
    return value.trim();
  }
  private mode(value: string): FinancialMode {
    if (value !== 'annual' && value !== 'quarterly')
      throw new BadRequestException('mode must be annual or quarterly');
    return value;
  }
  async search(query: string) {
    const term = this.query(query);
    return term ? (await this.sec.getCompanies(1, 20, term)).data : [];
  }
  async getCompanies(
    page = 1,
    limit = 10,
    query = '',
    selectedMode = 'annual',
    favorites = false,
  ): Promise<ResearchListResponse> {
    this.pagination(page, limit);
    const term = this.query(query);
    const mode = this.mode(selectedMode);
    if (favorites) {
      const where: Prisma.CompanyWhereInput = {
        isFavorite: true,
        ...(term
          ? {
              OR: [
                { ticker: { contains: term, mode: 'insensitive' } },
                { name: { contains: term, mode: 'insensitive' } },
              ],
            }
          : {}),
      };
      const [total, rows] = await this.prisma.$transaction([
        this.prisma.company.count({ where }),
        this.prisma.company.findMany({
          where,
          orderBy: { ticker: 'asc' },
          skip: (page - 1) * limit,
          take: limit,
          include: listRelations,
        }),
      ]);
      return {
        mode,
        total,
        page,
        limit,
        data: rows.map((row) => item(row, row, mode)),
      };
    }
    const directory = await this.sec.getCompanies(page, limit, term);
    const stored = await this.prisma.company.findMany({
      where: {
        cik: { in: [...new Set(directory.data.map((row) => row.cik))] },
      },
      include: listRelations,
    });
    const byCik = new Map(stored.map((row) => [row.cik, row]));
    return {
      mode,
      total: directory.total,
      page,
      limit,
      data: directory.data.map((row) => item(row, byCik.get(row.cik), mode)),
    };
  }
  async setFavorite(
    input: string,
    isFavorite: unknown,
  ): Promise<{ cik: string; isFavorite: boolean }> {
    if (typeof isFavorite !== 'boolean')
      throw new BadRequestException('isFavorite must be boolean');
    const company = await this.resolve(input);
    await this.prisma.company.upsert({
      where: { cik: company.cik },
      create: { ...company, isFavorite },
      update: { isFavorite },
    });
    return { cik: company.cik, isFavorite };
  }
  private async resolve(input: string): Promise<CompanyListItem> {
    if (!/^(?:\d{1,10}|[A-Z0-9][A-Z0-9.-]{0,19})$/i.test(input))
      throw new BadRequestException('Invalid company identifier');
    if (/^0+$/.test(input)) throw new BadRequestException('Invalid CIK');
    const identifier = input.toUpperCase();
    const stored = await this.prisma.company.findFirst({
      where: /^\d+$/.test(identifier)
        ? { cik: normalizeCik(identifier) }
        : { ticker: identifier },
    });
    if (stored)
      return { ticker: stored.ticker, cik: stored.cik, name: stored.name };
    return this.sec.resolveCompany(identifier);
  }
  async getCompany(input: string, refresh = false): Promise<CompanyDetail> {
    const company = await this.resolve(input);
    // INSERT ... ON CONFLICT DO NOTHING is safe even for the first simultaneous alias requests.
    await this.prisma.company.createMany({
      data: [company],
      skipDuplicates: true,
    });
    const stored = await this.prisma.company.findUniqueOrThrow({
      where: { cik: company.cik },
      include: financialRelations,
    });
    if (
      (stored.financialStatus === 'READY' || stored.lastFetchedAt !== null) &&
      !refresh
    )
      return this.detail(stored);
    const existing = this.pending.get(company.cik);
    if (existing) return existing;
    const request = this.fetchFinancials(
      company,
      refresh,
      stored.lastFetchedAt !== null,
    ).finally(() => this.pending.delete(company.cik));
    this.pending.set(company.cik, request);
    return request;
  }
  private async detail(stored: Stored): Promise<CompanyDetail> {
    const capitalCache = await readCapitalFlowCache(stored.cik);
    const baseline = (
      await this.prisma.valuationCache?.findUnique({
        where: { cik: stored.cik },
      })
    )?.data;
    const periods = stored.annualFinancials.map((row) => period(row, baseline));
    const history = stored.annualFinancials
      .map((row, i) => ({
        ...periods[i],
        sources: isObject(row.sources) ? row.sources : {},
      }))
      .reverse();
    return {
      ...item(stored, stored, 'annual', baseline),
      annual: stored.annualFinancials.map((row, index) => {
        const window = history.slice(0, history.length - index);
        const current = window[window.length - 1];
        const result = periods[index];
        result.annualAnalysis = annualAnalysis(current, window);
        result.roaScope = annualRoaScope(result, row.sources);
        if (result.roaScope === 'unconfirmed') result.roa = null;
        result.capitalAllocation = annualCapitalAllocation(
          result,
          row.sources,
          row.companyCik,
        );
        result.capitalAllocation.overview = capitalOverview(
          result,
          result.capitalAllocation,
          capitalCache,
          row.sources,
        );
        return result;
      }),
      quarterly: stored.quarterlyFinancials.map((row) => period(row, baseline)),
      lastError: stored.lastError,
    };
  }
  private async fetchFinancials(
    company: CompanyListItem,
    refresh = false,
    preserveCache = false,
  ): Promise<CompanyDetail> {
    const token = randomUUID();
    const claimed = await this.prisma.company.updateMany({
      where: {
        cik: company.cik,
        OR: [
          ...(refresh ? [{ financialStatus: 'READY' as const }] : []),
          { financialStatus: { in: ['NOT_FETCHED', 'FAILED'] } },
          {
            financialStatus: 'FETCHING',
            fetchStartedAt: { lt: new Date(Date.now() - 5 * 60 * 1000) },
          },
        ],
      },
      data: {
        financialStatus: 'FETCHING',
        fetchStartedAt: new Date(),
        fetchToken: token,
        lastError: null,
      },
    });
    if (!claimed.count) {
      const current = await this.prisma.company.findUniqueOrThrow({
        where: { cik: company.cik },
        include: financialRelations,
      });
      return this.detail(current);
    }
    try {
      const batch = await this.sec.getFinancialInputs(company.cik, refresh);
      const { facts, disclosures, depreciationDisclosures, diagnostics } =
        batch;
      const parsed = this.financials.normalize(
        facts,
        disclosures,
        batch.sic,
        depreciationDisclosures,
      );
      if (hasDebtBalanceFacts(facts))
        await supplementAnnualCapital(
          facts,
          parsed.annual,
          disclosures,
          (ends) =>
            this.sec.historicalDebt(
              company.cik,
              batch.submissions,
              ends,
              diagnostics,
            ),
        );
      for (const row of [...parsed.annual, ...parsed.quarterly])
        row.sources.debtDisclosureAcquisition = {
          version: 'debt-disclosure-v1',
          diagnostics,
        };
      for (const row of [...parsed.annual, ...parsed.quarterly])
        row.sources.financialInputIdentity = batch.inputIdentity;
      for (const row of parsed.annual)
        if (row.periodEnd === batch.capital.periodEnd) {
          row.sources.capitalFlowFacts = batch.capital;
        }
      if (!parsed.annual.length && !parsed.quarterly.length)
        throw new BadGatewayException(
          'SEC has no supported annual or independent quarterly data for this company',
        );
      // Basic submissions enrich industry when available; failure never invents or blocks financial data.
      await this.prisma.$transaction(
        async (tx) => {
          const owns = await tx.company.updateMany({
            where: {
              cik: company.cik,
              fetchToken: token,
              financialStatus: 'FETCHING',
            },
            data: {
              financialStatus: 'READY',
              lastFetchedAt: new Date(),
              fetchStartedAt: null,
              fetchToken: null,
              lastError: null,
              ...(batch.industry ? { industry: batch.industry } : {}),
            },
          });
          if (!owns.count)
            throw new ConflictException(
              'The data acquisition lease has changed; retry the detail request',
            );
          for (const row of parsed.annual) {
            const data = writePeriod(company.cik, row);
            await tx.annualFinancial.upsert({
              where: {
                companyCik_periodEnd: {
                  companyCik: company.cik,
                  periodEnd: data.periodEnd,
                },
              },
              create: data,
              update: data,
            });
          }
          for (const row of parsed.quarterly) {
            const data = writePeriod(company.cik, row);
            await tx.quarterlyFinancial.upsert({
              where: {
                companyCik_periodEnd: {
                  companyCik: company.cik,
                  periodEnd: data.periodEnd,
                },
              },
              create: data,
              update: data,
            });
          }
        },
        { timeout: 20000 },
      );
      let valuationRefresh: NonNullable<CompanyDetail['valuationRefresh']>;
      try {
        const data = {
          ...valuationBaseline(
            facts as Parameters<typeof valuationBaseline>[0],
            batch.submissions as unknown as Parameters<
              typeof valuationBaseline
            >[1],
            company.ticker,
            company.cik,
            disclosures,
            depreciationDisclosures,
          ),
          inputIdentity: batch.inputIdentity,
        };
        await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`valuation:${company.cik}`}))`;
          const old = await tx.valuationCache.findUnique({
            where: { cik: company.cik },
          });
          const oldData = old?.data as { asOf?: string } | undefined;
          if (oldData?.asOf && oldData.asOf > data.asOf)
            throw Error('估值缓存已有更新报告期，未覆盖');
          const stored = JSON.parse(
            JSON.stringify(data),
          ) as Prisma.InputJsonValue;
          await tx.valuationCache.upsert({
            where: { cik: company.cik },
            create: { cik: company.cik, data: stored },
            update: { data: stored },
          });
        });
        valuationRefresh = {
          status: 'READY',
          asOf: data.asOf,
          checkedAt: data.checkedAt,
          error: null,
        };
      } catch {
        const old = await this.prisma.valuationCache
          .findUnique({ where: { cik: company.cik } })
          .catch(() => null);
        const prior = old?.data as
          { asOf?: string; checkedAt?: string } | undefined;
        valuationRefresh = {
          status: 'FAILED',
          asOf: prior?.asOf ?? null,
          checkedAt: prior?.checkedAt ?? null,
          error: '财务数据已更新；估值缓存更新失败，保留旧有效数据',
        };
      }
      const detail = await this.detail(
        await this.prisma.company.findUniqueOrThrow({
          where: { cik: company.cik },
          include: financialRelations,
        }),
      );
      return { ...detail, valuationRefresh };
    } catch (error) {
      await this.prisma.company.updateMany({
        where: { cik: company.cik, fetchToken: token },
        data: {
          financialStatus: preserveCache ? 'READY' : 'FAILED',
          fetchToken: null,
          fetchStartedAt: null,
          lastError: '财务数据获取失败，请重试；详情见服务端安全错误日志',
        },
      });
      throw error;
    }
  }
}
