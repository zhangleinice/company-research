/** User-authored Markdown; independent of financial and AI caches. */
export interface ResearchReport {
  id: string;
  companyId: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchReportResponse {
  cik: string;
  companyId: string;
  /** null means not created; an existing empty report retains its timestamps. */
  report: ResearchReport | null;
}

export interface SaveResearchReportRequest {
  content: string;
}
