import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  BadRequestException,
} from '@nestjs/common';
import { z } from 'zod';
import { MaterialEventsService } from './material-events.service';
const supplement = z
  .object({
    cacheKey: z.string().regex(/^[a-f0-9]{64}$/),
    eventIds: z.array(z.string().regex(/^[a-f0-9]{64}:[1-9]\d*$/)).min(1),
  })
  .strict();
@Controller('companies/:cik/material-events')
export class MaterialEventsController {
  constructor(private readonly service: MaterialEventsService) {}
  private cik(v: string) {
    if (!/^\d{10}$/.test(v) || /^0+$/.test(v))
      throw new BadRequestException('请使用有效10位CIK');
    return v;
  }
  private accession(v: string) {
    if (!/^\d{10}-\d{2}-\d{6}$/.test(v))
      throw new BadRequestException('无效申报编号');
    return v;
  }
  @Get() state(@Param('cik') cik: string) {
    return this.service.state(this.cik(cik));
  }
  @Post(':accession') generate(
    @Param('cik') cik: string,
    @Param('accession') acc: string,
  ) {
    return this.service.generate(this.cik(cik), this.accession(acc));
  }
  @Post(':accession/supplement') repair(
    @Param('cik') cik: string,
    @Param('accession') acc: string,
    @Body() body: unknown,
  ) {
    const r = supplement.safeParse(body);
    if (!r.success)
      throw new BadRequestException('需要当前cacheKey和明确失败事件ID');
    return this.service.generate(this.cik(cik), this.accession(acc), r.data);
  }
}
