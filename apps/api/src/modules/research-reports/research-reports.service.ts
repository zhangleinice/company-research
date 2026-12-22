import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ResearchReport } from '@prisma/client';
import {
  REPORT_SECTIONS,
  type ReportSection,
  type ResearchReportResponse,
} from '@company-research/shared';
import { PrismaService } from '../prisma/prisma.service';

function serialize(row: ResearchReport) {
  const entry = (key: ReportSection) => ({
    content: row[key],
    updatedAt: row[`${key}UpdatedAt`]?.toISOString() ?? null,
  });
  return {
    id: row.id,
    companyId: row.companyId,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    sections: {
      businessModel: entry('businessModel'),
      competitiveAdvantage: entry('competitiveAdvantage'),
      financialAnalysis: entry('financialAnalysis'),
      management: entry('management'),
      valuation: entry('valuation'),
    },
  };
}

@Injectable()
export class ResearchReportsService {
  constructor(private readonly db: PrismaService) {}

  private async company(cik: string) {
    if (!/^\d{10}$/.test(cik) || /^0+$/.test(cik))
      throw new BadRequestException('请使用有效的10位CIK');
    const company = await this.db.company.findUnique({
      where: { cik },
      select: { id: true, cik: true },
    });
    if (!company)
      throw new NotFoundException('公司尚无本地记录，请先打开公司详情');
    return company;
  }

  async get(cik: string): Promise<ResearchReportResponse> {
    const company = await this.company(cik);
    const report = await this.db.researchReport.findUnique({
      where: { companyId: company.id },
    });
    return {
      cik: company.cik,
      companyId: company.id,
      report: report ? serialize(report) : null,
    };
  }

  async save(cik: string, body: unknown): Promise<ResearchReportResponse> {
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !('content' in body) ||
      typeof body.content !== 'string' ||
      !('section' in body) ||
      Object.keys(body).length !== 2
    )
      throw new BadRequestException('请提交研究部分和纯文本正文');
    const key = REPORT_SECTIONS.find((section) => section === body.section);
    if (!key) throw new BadRequestException('研究部分无效');
    const company = await this.company(cik);
    const changes = { [key]: body.content, [`${key}UpdatedAt`]: new Date() };
    const report = await this.db.researchReport.upsert({
      where: { companyId: company.id },
      create: { companyId: company.id, content: '', ...changes },
      update: changes,
    });
    return {
      cik: company.cik,
      companyId: company.id,
      report: serialize(report),
    };
  }
}
