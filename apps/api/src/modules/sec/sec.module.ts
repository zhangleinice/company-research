import { CurrentReportsService } from './current-reports.service';
import { PrismaModule } from '../prisma/prisma.module';
import { SecFilingsService } from './sec-filings.service';
import { Module } from '@nestjs/common';
import { SecClient } from './sec.client';
import { SecService } from './sec.service';

@Module({
  imports: [PrismaModule],
  providers: [SecClient, SecService, SecFilingsService, CurrentReportsService],
  exports: [SecService, SecClient, SecFilingsService, CurrentReportsService],
})
export class SecModule {}
