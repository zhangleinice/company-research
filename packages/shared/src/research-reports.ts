export const REPORT_SECTIONS = [
  'businessModel',
  'competitiveAdvantage',
  'financialAnalysis',
  'management',
  'valuation',
] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

export interface ReportEntry {
  content: string;
  updatedAt: string | null;
}

export interface ResearchReport {
  id: string;
  companyId: string;
  /** V1 source text. Section saves never overwrite it. */
  readonly content: string;
  sections: Record<ReportSection, ReportEntry>;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchReportResponse {
  cik: string;
  companyId: string;
  report: ResearchReport | null;
}

export interface SaveResearchReportRequest {
  section: ReportSection;
  content: string;
}
