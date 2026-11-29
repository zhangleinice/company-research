import type { ParsedCurrentReport } from './current-report-parser';
/** Skip only an explicitly routine annual award; uncertain disclosures remain in scope. */
export function currentReportResearchScope(parsed: ParsedCurrentReport) {
  const text = parsed.sections
    .filter((s) => !['9.01', '2.02'].includes(s.item))
    .flatMap((s) => s.paragraphs)
    .map((p) => p.text)
    .join(' ');
  const routine =
    parsed.sections.every((s) => s.item === '5.02') &&
    /annual target|annual.*equity|equity awards/i.test(text) &&
    /transitional|annual/i.test(text) &&
    !/appointed|appointment|resign|chief executive|\bCEO\b|subsidiar|change in control|new[^.]{0,100}plan/i.test(
      text,
    );
  return {
    status: routine ? ('SKIPPED_ROUTINE' as const) : ('RETAIN' as const),
    reason: routine
      ? '普通年度权益授予；保留原文供薪酬治理研究'
      : '重大或不确定事项保守保留',
  };
}
export function attachmentResearchPlan(parsed: ParsedCurrentReport) {
  const text = parsed.sections
    .filter((s) => !['9.01', '2.02'].includes(s.item))
    .flatMap((s) => s.paragraphs)
    .map((p) => p.text)
    .join(' ');
  const descriptive =
    /\b(closed|completed|entered into|agreed to|approved|appointed|appointment|resign|announced)\b/i.test(
      text,
    ) &&
    !(
      /press release/i.test(text) &&
      !/[$€£¥]|billion|million|entered into|agreed to|appointed|resign|approved/i.test(
        text,
      )
    );
  return parsed.references.map((ref) => ({
    ...ref,
    selected: !descriptive,
    reason: descriptive
      ? 'NOT_SELECTED：主文已描述事件；法律引用不构成全文必读要求'
      : '主文核心信息不足，优先定位事件新闻稿',
  }));
}
