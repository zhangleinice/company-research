import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  BadRequestException,
} from '@nestjs/common';
import { z } from 'zod';
import { ANNUAL_RESEARCH_BLOCKS } from '@company-research/shared';
import { AnnualResearchService } from './annual-research.service';
const supplementSchema = z
  .object({
    cacheKey: z.string().regex(/^[a-f0-9]{64}$/),
    blocks: z.array(z.enum(ANNUAL_RESEARCH_BLOCKS)).min(1),
  })
  .strict();
/** Explicit generation and read endpoints; FULL reuses the service, ordinary GET never generates. */
@Controller('companies/:cik/annual-research')
export class AnnualResearchController {
  constructor(private readonly research: AnnualResearchService) {}
  private cik(value: string) {
    if (!/^\d{10}$/.test(value) || /^0+$/.test(value))
      throw new BadRequestException('请使用有效10位CIK');
    return value;
  }
  @Get() state(@Param('cik') cik: string) {
    return this.research.state(this.cik(cik));
  }
  @Post() generate(@Param('cik') cik: string) {
    return this.research.generate(this.cik(cik));
  }
  @Post('supplement') supplement(
    @Param('cik') cik: string,
    @Body() body: unknown,
  ) {
    const input = supplementSchema.safeParse(body);
    if (!input.success)
      throw new BadRequestException('局部补充需要当前cacheKey及明确业务块');
    return this.research.generate(this.cik(cik), input.data);
  }
}
