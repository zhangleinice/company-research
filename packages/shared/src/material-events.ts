import type { AnnualResearchIdentity } from './annual-research.js';
import type { SecEvidence } from './index.js';
export interface MaterialEvent {
  eventType: string;
  title: string;
  summary: string;
  nature: 'fact' | 'plan' | 'expectation' | 'conditional';
  eventDate: {
    value: string | null;
    precision: 'day' | 'month' | 'year' | 'unspecified';
    description: string | null;
    evidence: SecEvidence[];
  };
  parties: string[];
  financialTerms: {
    amount: string | null;
    currency: string | null;
    description: string;
    evidence: SecEvidence[];
  }[];
  purpose: string | null;
  status:
    | 'signed'
    | 'completed'
    | 'announced'
    | 'effective'
    | 'terminated'
    | 'pending'
    | 'other'
    | 'notDisclosed';
  conditions: string[];
  evidence: SecEvidence[];
}
export interface MaterialEventResult {
  eventId: string;
  status: 'VALID' | 'INVALID' | 'MISSING' | 'OMITTED';
  category?: string;
  data: MaterialEvent | null;
  errors: string[];
  draft: unknown;
}
export interface MaterialEventBatch {
  outcome: 'events' | 'noResearchEvents';
  noEventsReason: string | null;
  noEventsEvidence: SecEvidence[];
  events: MaterialEventResult[];
}
export interface MaterialEventsIdentity extends Omit<
  AnnualResearchIdentity,
  'formType' | 'reportDate'
> {
  formType: '8-K';
  reportDate: string | null;
  attachmentManifestHash: string;
}
export interface MaterialEventsRecord {
  version: 1;
  identity: MaterialEventsIdentity;
  cacheKey: string;
  status: 'READY' | 'PARTIAL' | 'FAILED';
  blocks: {
    events: {
      status: 'VALID' | 'INVALID' | 'PARTIAL' | 'MISSING';
      data: MaterialEventBatch | null;
      errors: string[];
    };
  };
  coverage: { status: 'COMPLETE' | 'INCOMPLETE'; reasons: string[] };
  scope: {
    items: string[];
    attachments: {
      filename: string;
      url: string;
      hash: string | null;
      status: string;
      reason: string | null;
    }[];
    note: string;
  };
}
export interface MaterialFilingReference {
  cik: string;
  accessionNumber: string;
  formType: '8-K';
  reportDate: string | null;
  filingDate: string;
  primaryDocument: string;
  sourceUrl: string;
  items: string[] | null;
}
export interface MaterialEventsWindow {
  annualBaseline: {
    accessionNumber: string;
    reportDate: string;
    filingDate: string;
    sourceUrl: string;
  } | null;
  coverage: 'COMPLETE' | 'INCOMPLETE';
  checkedAt: string | null;
  diagnostics: string[];
  amendments: 'NOT_MERGED';
  filings: {
    filing: MaterialFilingReference;
    selection:
      | 'RELEVANT'
      | 'BODY_REVIEW'
      | 'UNKNOWN'
      | 'SKIPPED_EARNINGS'
      | 'EXHIBITS_ONLY';
    status:
      | 'NOT_GENERATED'
      | 'GENERATING'
      | 'FAILED'
      | 'STALE'
      | 'READY'
      | 'PARTIAL'
      | 'PARSE_FAILED'
      | 'COVERAGE_INCOMPLETE'
      | 'NO_RESEARCH_EVENTS'
      | 'SKIPPED';
    error: string | null;
    record: MaterialEventsRecord | null;
    usageOwnerId: string | null;
    usage: unknown;
  }[];
  events: {
    eventId: string;
    event: MaterialEvent;
    filing: MaterialFilingReference;
    cacheKey: string;
    coverage: 'COMPLETE' | 'INCOMPLETE';
  }[];
}
