import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ResearchReportResponse } from '@company-research/shared';
import { PrismaService } from '../prisma/prisma.service';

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
      report: report
        ? {
            ...report,
            createdAt: report.createdAt.toISOString(),
            updatedAt: report.updatedAt.toISOString(),
          }
        : null,
    };
  }

  async save(cik: string, body: unknown): Promise<ResearchReportResponse> {
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !('content' in body) ||
      typeof body.content !== 'string'
    )
      throw new BadRequestException(
        'content必须为Markdown字符串，可使用空字符串清空',
      );
    const content = body.content;
    const company = await this.company(cik);
    const report = await this.db.researchReport.upsert({
      where: { companyId: company.id },
      create: { companyId: company.id, content },
      update: { content },
    });
    return {
      cik: company.cik,
      companyId: company.id,
      report: {
        ...report,
        createdAt: report.createdAt.toISOString(),
        updatedAt: report.updatedAt.toISOString(),
      },
    };
  }
}
