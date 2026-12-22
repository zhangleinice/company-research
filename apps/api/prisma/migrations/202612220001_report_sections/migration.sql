ALTER TABLE "research_reports"
    ADD COLUMN "businessModel" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "businessModelUpdatedAt" TIMESTAMP(3),
    ADD COLUMN "competitiveAdvantage" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "competitiveAdvantageUpdatedAt" TIMESTAMP(3),
    ADD COLUMN "financialAnalysis" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "financialAnalysisUpdatedAt" TIMESTAMP(3),
    ADD COLUMN "management" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "managementUpdatedAt" TIMESTAMP(3),
    ADD COLUMN "valuation" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "valuationUpdatedAt" TIMESTAMP(3);
