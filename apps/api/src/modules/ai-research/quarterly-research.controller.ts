import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  BadRequestException,
} from '@nestjs/common';
import { z } from 'zod';
import { QUARTERLY_RESEARCH_BLOCKS } from '@company-research/shared';
import { QuarterlyResearchService } from './quarterly-research.service';
const supplementSchema = z
  .object({
    cacheKey: z.string().regex(/^[a-f0-9]{64}$/),
    blocks: z.array(z.enum(QUARTERLY_RESEARCH_BLOCKS)).min(1),
  })
  .strict();
@Controller('companies/:cik/quarterly-research')
export class QuarterlyResearchController {
  constructor(private readonly research: QuarterlyResearchService) {}
  private cik(value: string) {
    if (!/^\d{10}$/.test(value) || /^0+$/.test(value))
      throw new BadRequestException('请使用有效10位CIK');
    return value;
  }
  private accession(value: string) {
    if (!/^\d{10}-\d{2}-\d{6}$/.test(value))
      throw new BadRequestException('无效申报编号');
    return value;
  }
  @Get() state(@Param('cik') cik: string) {
    return this.research.state(this.cik(cik));
  }
  @Post(':accession') generate(
    @Param('cik') cik: string,
    @Param('accession') accession: string,
  ) {
    return this.research.generate(this.cik(cik), this.accession(accession));
  }
  @Post(':accession/supplement') supplement(
    @Param('cik') cik: string,
    @Param('accession') accession: string,
    @Body() body: unknown,
  ) {
    const v = supplementSchema.safeParse(body);
    if (!v.success)
      throw new BadRequestException('局部补充需要当前cacheKey及明确业务块');
    return this.research.generate(
      this.cik(cik),
      this.accession(accession),
      v.data,
    );
  }
}
