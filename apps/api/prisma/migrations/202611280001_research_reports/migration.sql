CREATE TABLE "research_reports" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "research_reports_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "research_reports_companyId_key" ON "research_reports"("companyId");
ALTER TABLE "research_reports" ADD CONSTRAINT "research_reports_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
