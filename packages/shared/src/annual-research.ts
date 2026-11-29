import type { AiResearchSummary } from './index.js';
import type { CapitalAllocationInformation } from './capital-information.js';
export const ANNUAL_RESEARCH_PROMPT_VERSION = 'annual-research-v2-basic';
export const ANNUAL_RESEARCH_SCHEMA_VERSION = 'annual-research-schema-v1';
export const ANNUAL_RESEARCH_ITEMS = ['Item 1', 'Item 1A', 'Item 7'] as const;
export const ANNUAL_RESEARCH_BLOCKS = [
  'businessModel',
  'reinvestment',
  'acquisitions',
  'debtFinancing',
  'performance',
  'outlook',
  'risks',
] as const;
export type AnnualResearchBlock = (typeof ANNUAL_RESEARCH_BLOCKS)[number];
export interface OperatingFinding {
  kind: 'fact' | 'plan' | 'expectation';
  text: string;
  evidence: { paragraphId: string; quote: string }[];
}
type ResearchFinding =
  AiResearchSummary['summaryJson']['groups'][number]['findings'][number];
export type AnnualBusinessFinding = Omit<
  ResearchFinding,
  'kind' | 'riskType' | 'impact'
> & { kind: '公司披露的事实' | '管理层观点' };
export interface AnnualRiskFinding {
  kind: '公司披露的事实' | '管理层观点';
  riskType: string;
  text: string;
  impact: string | null;
  evidence: ResearchFinding['evidence'];
}
export interface AnnualResearch {
  businessModel: {
    groups: { topic: string; findings: AnnualBusinessFinding[] }[];
  };
  capitalAllocation: {
    reinvestment: CapitalAllocationInformation['reinvestment'];
    acquisitions: CapitalAllocationInformation['acquisitions'];
    debtFinancing: CapitalAllocationInformation['debtAndFinancing'];
  };
  operatingAnalysis: {
    performance: OperatingFinding[];
    outlook: OperatingFinding[];
  };
  risks: { groups: { topic: '重大风险'; findings: AnnualRiskFinding[] }[] };
}
export interface AnnualResearchIdentity {
  cik: string;
  accessionNumber: string;
  formType: '10-K';
  reportDate: string;
  filingDate: string;
  primaryDocument: string;
  sourceUrl: string;
  sourceHash: string;
  parserVersion: string;
  promptVersion: string;
  schemaVersion: string;
  validationHash: string;
  validationVersion?: string;
  promptHash: string;
  model: string;
  provider: string;
}
export type AnnualBlockData<K extends AnnualResearchBlock> = K extends
  'businessModel' | 'risks'
  ? AnnualResearch[K]
  : K extends 'performance' | 'outlook'
    ? AnnualResearch['operatingAnalysis'][K]
    : K extends keyof AnnualResearch['capitalAllocation']
      ? AnnualResearch['capitalAllocation'][K]
      : never;
export type AnnualResearchBlocks = {
  [K in AnnualResearchBlock]: {
    status: 'VALID' | 'INVALID' | 'MISSING';
    data: AnnualBlockData<K> | null;
    errors: string[];
  };
};
export interface AnnualResearchRecord {
  version: 1;
  identity: AnnualResearchIdentity;
  cacheKey: string;
  status: 'READY' | 'PARTIAL' | 'FAILED';
  scope: {
    items: readonly string[];
    coverage: 'INPUT_SECTIONS_ONLY';
    note: string;
  };
  blocks: AnnualResearchBlocks;
  revalidation?: AnnualResearchRevalidation;
}

export interface AnnualEvidenceAddition {
  block: 'performance' | 'outlook' | 'risks';
  findingIndex: number;
  evidence: { paragraphId: string; quote: string };
  reason: string;
}
export interface AnnualResearchRevalidation {
  method: 'LOCAL_REVALIDATION';
  sourceSummaryId: string;
  sourceTaskId: string;
  sourceCacheKey: string;
  sourceOutputHash: string;
  publishedOutputHash: string;
  generatedIdentity: AnnualResearchIdentity;
  originalGeneratedAt: string;
  validatedAt: string;
  validationVersion: string;
  newAIRequests: 0;
  evidenceAdditions: AnnualEvidenceAddition[];
  shortTableEvidence: AnnualShortTableProof[];
  reviewNotes: string[];
}
export interface AnnualShortTableProof {
  paragraphId: string;
  sourceHash: string;
  cik: string;
  accessionNumber: string;
  section: 'Item 7';
  tableIndex: number;
  rowIndex: number;
  rowLabel: string;
  rowLabelParagraphId: string;
  captionParagraphId: string;
  group: string | null;
  groupParagraphId: string | null;
  unit: '%';
  valueText: string;
  quote: string;
  fromFiscalYear: number;
  toFiscalYear: number;
  reportDate: string;
}
