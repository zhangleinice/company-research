import { Body, Controller, Get, Module, Param, Put } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { ResearchReportsService } from './research-reports.service';

@Controller('companies/:cik/research-report')
export class ResearchReportsController {
  constructor(private readonly reports: ResearchReportsService) {}

  @Get()
  get(@Param('cik') cik: string) {
    return this.reports.get(cik);
  }

  @Put()
  save(@Param('cik') cik: string, @Body() body: unknown) {
    return this.reports.save(cik, body);
  }
}

@Module({
  imports: [PrismaModule],
  controllers: [ResearchReportsController],
  providers: [ResearchReportsService],
})
export class ResearchReportsModule {}
