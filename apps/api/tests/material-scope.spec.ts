import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseCurrentReport,
  validateCurrentReportHeader,
} from '../src/modules/sec/current-report-parser';
import {
  attachmentResearchPlan,
  currentReportResearchScope,
} from '../src/modules/sec/material-research-scope';
const body = readFileSync(
  join(__dirname, 'fixtures/material-events/googl-20261124-8k.htm'),
  'utf8',
);
const f = {
  cik: '0001652044',
  accessionNumber: '0001193125-26-475973',
  formType: '8-K' as const,
  reportDate: '2026-11-24',
  filingDate: '2026-11-24',
  primaryDocument: 'd91615d8k.htm',
  sourceUrl:
    'https://www.sec.gov/Archives/edgar/data/1652044/000119312526475973/d91615d8k.htm',
  items: ['8.01', '9.01'],
};
it('retains financing while leaving referenced full contracts outside default input', () => {
  const p = parseCurrentReport(body);
  expect(currentReportResearchScope(p).status).toBe('RETAIN');
  expect(attachmentResearchPlan(p).every((r) => !r.selected)).toBe(true);
});
it('accepts the explicitly namespaced older Inline transform without weakening identity checks', () => {
  const old = body.replaceAll(
    'date-monthname-day-year-en',
    'datemonthdayyearen',
  );
  expect(validateCurrentReportHeader(old, f).reportedPeriod).toBe(f.reportDate);
  expect(() =>
    validateCurrentReportHeader(old, { ...f, reportDate: '2026-11-23' }),
  ).toThrow();
});
it('recognizes Item subclauses and retains important officer appointments', () => {
  const p = parseCurrentReport(
    '<body><p>FORM 8-K</p><p>Item 5.02(c) Appointment of Principal Officer</p><p>The company announced the appointment of a new chief accounting officer.</p><p>SIGNATURE</p></body>',
  );
  expect(p.status).toBe('PARSED');
  expect(p.sections[0].item).toBe('5.02');
  expect(currentReportResearchScope(p).status).toBe('RETAIN');
});
it('skips only clearly routine annual awards while preserving uncertain and strategic incentive disclosures', () => {
  const p = (t: string) =>
    parseCurrentReport(
      `<body><p>Item 5.02</p><p>${t}</p><p>SIGNATURE</p></body>`,
    );
  expect(
    currentReportResearchScope(
      p('The annual equity awards include transitional awards.'),
    ).status,
  ).toBe('SKIPPED_ROUTINE');
  for (const t of [
    'Equity awards were approved.',
    'The CEO received new subsidiary equity awards.',
    'Annual equity awards accompany the appointment of a chief financial officer.',
  ])
    expect(currentReportResearchScope(p(t)).status).toBe('RETAIN');
});
it('does not treat unresolved reference-only disclosures as complete research', () => {
  const p = parseCurrentReport(
    '<body><p>Item 7.01 Regulation FD Disclosure</p><p>A copy of the press release is attached as Exhibit 99.1.</p><p>SIGNATURE</p></body>',
  );
  expect(attachmentResearchPlan(p)[0].selected).toBe(true);
});
