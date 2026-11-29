import { ResearchReportsModule } from './modules/research-reports/research-reports.module';
import { ValuationModule } from './modules/valuation/valuation.module';
import { OwnerEarningsModule } from './modules/valuation/owner-earnings.module';
import { MergersModule } from './modules/mergers/mergers.module';
import { AiResearchModule } from './modules/ai-research/ai-research.module';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { AppController, RootController } from './app.controller';
import { ConfigModule } from '@nestjs/config';
import { CompanyModule } from './modules/company/company.module';

@Module({
  controllers: [AppController, RootController],
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: join(__dirname, '..', '.env'),
    }),
    CompanyModule,
    ResearchReportsModule,
    ValuationModule,
    OwnerEarningsModule,
    MergersModule,
    AiResearchModule,
  ],
})
export class AppModule {}
