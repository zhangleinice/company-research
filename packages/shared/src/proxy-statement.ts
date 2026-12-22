export interface ProxyCell {
  column: number;
  rowSpan: number;
  colSpan: number;
  header: boolean;
  parts: { text: string; sup?: boolean }[];
}
export interface ProxyTable {
  title: string;
  introduction: string;
  tableIndex: number;
  years: string[];
  asOf: string | null;
  rows: ProxyCell[][];
  notes: {
    label: string;
    text: string;
    sourceBlock: number;
    rows?: ProxyCell[][];
  }[];
  warnings: string[];
}
export interface ProxySection {
  status:
    | 'READY'
    | 'MISSING'
    | 'UNRECOGNIZED'
    | 'NOT_APPLICABLE'
    | 'FAILED'
    | 'NOT_FETCHED';
  reason: string | null;
  table: ProxyTable | null;
}
export interface ProxyStatement {
  cik: string;
  status: ProxySection['status'] | 'PARTIAL' | 'STALE' | 'UNAVAILABLE';
  checkedAt: string | null;
  reason: string | null;
  filing: {
    accessionNumber: string;
    formType: 'DEF 14A';
    primaryDocument: string;
    filingDate: string;
    reportDate: string | null;
    sourceUrl: string;
    meetingDate: string | null;
  } | null;
  annualUrl: string | null;
  sourceHash: string | null;
  parserVersion: string;
  compensation: ProxySection;
  ownership: ProxySection;
}
