import type {
  AnnualResearchIdentity,
  OperatingFinding,
} from './annual-research.js';
export const QUARTERLY_RESEARCH_BLOCKS = [
  'performance',
  'outlookUpdate',
  'risks',
] as const;
export const QUARTERLY_RESEARCH_ITEMS = [
  'Part I Item 2',
  'Part II Item 1A',
] as const;
export type QuarterlyResearchBlock = (typeof QUARTERLY_RESEARCH_BLOCKS)[number];
export interface QuarterlyPeriod {
  basis: 'quarter' | 'yearToDate' | 'other' | 'asOf' | 'event' | 'mixed';
  startDate: string | null;
  endDate: string | null;
  label: string;
  evidence?: OperatingFinding['evidence'];
  components?: (Omit<QuarterlyPeriod, 'components'> & { text: string })[];
  support?: {
    evidence: OperatingFinding['evidence'][number];
    subject: string;
    value: string;
    text: string;
  }[];
}
export interface QuarterlyOperatingFinding extends OperatingFinding {
  period: QuarterlyPeriod;
}
export interface QuarterlyRiskFinding {
  kind: 'fact' | 'plan' | 'expectation';
  text: string;
  change: 'new' | 'changed' | 'restated' | 'unspecified';
  changeEvidence?: OperatingFinding['evidence'];
  riskType: string;
  impact: string | null;
  evidence: OperatingFinding['evidence'];
}
export interface QuarterlyRisks {
  sectionChange?: 'materialChanges' | 'noMaterialChanges' | 'unspecified';
  disclosure:
    'disclosed' | 'noMaterialChanges' | 'notDisclosed' | 'referenceOnly';
  statement: { text: string; evidence: OperatingFinding['evidence'] } | null;
  findings: QuarterlyRiskFinding[];
}
export interface QuarterlyResearch {
  performance: QuarterlyOperatingFinding[];
  outlookUpdate: QuarterlyOperatingFinding[];
  risks: QuarterlyRisks;
}
export type QuarterlyResearchIdentity = Omit<
  AnnualResearchIdentity,
  'formType'
> & { formType: '10-Q' };
export type QuarterlyResearchBlocks = {
  [K in QuarterlyResearchBlock]: {
    status: 'VALID' | 'INVALID' | 'MISSING' | 'PARTIAL';
    data: QuarterlyResearch[K] | null;
    errors: string[];
  };
};
export type QuarterlySectionState =
  'AVAILABLE' | 'NOT_DISCLOSED' | 'PARSE_FAILED';
export interface QuarterlyResearchRecord {
  version: 1;
  revalidation?: QuarterlyRevalidation;
  identity: QuarterlyResearchIdentity;
  cacheKey: string;
  status: 'READY' | 'PARTIAL' | 'FAILED';
  blocks: QuarterlyResearchBlocks;
  scope: {
    items: readonly string[];
    coverage: 'INPUT_SECTIONS_ONLY';
    note: string;
  };
  sections: Record<
    (typeof QUARTERLY_RESEARCH_ITEMS)[number],
    { status: QuarterlySectionState; reason: string | null }
  >;
}
export interface ResearchFilingReference {
  cik: string;
  accessionNumber: string;
  formType: '10-K' | '10-Q';
  reportDate: string;
  filingDate: string;
  primaryDocument: string;
  sourceUrl: string;
}
export interface QuarterlyResearchState {
  filing: ResearchFilingReference;
  status:
    'NOT_GENERATED' | 'STALE' | 'GENERATING' | 'FAILED' | 'PARTIAL' | 'READY';
  error: string | null;
  record: QuarterlyResearchRecord | null;
  taskId: string | null;
  usageOwnerId: string | null;
  usage: unknown;
}
export interface QuarterlyResearchWindow {
  annualBaseline: ResearchFilingReference | null;
  coverage: 'COMPLETE' | 'INCOMPLETE';
  diagnostics: string[];
  quarters: QuarterlyResearchState[];
}

export interface QuarterlyLocalEdit {
  block: QuarterlyResearchBlock;
  index: number;
  beforeHash: string;
  operation:
    'period' | 'riskChange' | 'text' | 'omit' | 'riskSection' | 'evidence';
  value: unknown;
  reason: string;
  evidence: OperatingFinding['evidence'];
}
export interface QuarterlyRevalidation {
  method: 'LOCAL_REVALIDATION';
  publishedSchemaVersion:
    'quarterly-research-schema-v2' | 'quarterly-research-schema-v3';
  revisionPolicyVersion:
    'quarterly-local-revision-v1' | 'quarterly-local-revision-v2';
  sourceSummaryId: string;
  sourceTaskId: string;
  sourceCacheKey: string;
  generatedIdentity: QuarterlyResearchIdentity;
  sourceOutputHash: string;
  publishedOutputHash: string;
  originalGeneratedAt: string;
  validatedAt: string;
  validationVersion: string;
  newAIRequests: 0;
  edits: QuarterlyLocalEdit[];
  reviewNotes: string[];
}
