export type SecFormType = '10-K' | '10-Q' | '8-K' | 'DEF 14A';
export interface SecFilingReference {
  cik: string;
  accessionNumber: string;
  formType: SecFormType;
  reportDate: string | null;
  filingDate: string;
  primaryDocument: string;
  sourceUrl: string;
  /** null means the submissions index did not supply Item metadata. */
  items: string[] | null;
}
export interface FilingDiscovery {
  cik: string;
  annual: SecFilingReference | null;
  quarterlies: SecFilingReference[];
  events: SecFilingReference[];
  filings: SecFilingReference[];
  coverage: 'COMPLETE' | 'INCOMPLETE';
  scope: 'recent' | 'recent+historical';
  checkedAt: string;
  diagnostics: string[];
}
export const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const filingDateValid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
export function filingIdentity(f: SecFilingReference) {
  return {
    cik: f.cik,
    accessionNumber: f.accessionNumber,
    formType: f.formType,
    reportDate: f.reportDate,
    filingDate: f.filingDate,
    primaryDocument: f.primaryDocument,
    sourceUrl: f.sourceUrl,
  };
}
export function validateFilingReference(f: SecFilingReference) {
  const expected = `https://www.sec.gov/Archives/edgar/data/${Number(f.cik)}/${f.accessionNumber.replaceAll('-', '')}/${f.primaryDocument}`;
  if (
    !/^\d{10}$/.test(f.cik) ||
    /^0+$/.test(f.cik) ||
    !/^\d{10}-\d{2}-\d{6}$/.test(f.accessionNumber) ||
    !['10-K', '10-Q', '8-K', 'DEF 14A'].includes(f.formType) ||
    !/^[\w.-]{1,200}\.html?$/i.test(f.primaryDocument) ||
    !filingDateValid(f.filingDate) ||
    (f.reportDate !== null &&
      (!filingDateValid(f.reportDate) ||
        (f.formType !== 'DEF 14A' && f.reportDate > f.filingDate))) ||
    (f.formType !== '8-K' &&
      f.formType !== 'DEF 14A' &&
      f.reportDate === null) ||
    f.sourceUrl !== expected
  )
    throw Error('SEC申报身份或来源路径无效');
}
export function referenceFromSource(
  metadata: {
    accessionNumber: string;
    reportDate: string | null;
    filingDate: string;
    sourceUrl: string;
  },
  formType: SecFormType,
): SecFilingReference {
  const match =
    /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/(\d{1,10})\/\d{18}\/([\w.-]+\.html?)$/i.exec(
      metadata.sourceUrl,
    );
  if (!match) throw Error('无法识别SEC申报来源');
  const f = {
    ...metadata,
    cik: match[1].padStart(10, '0'),
    formType,
    primaryDocument: match[2],
    items: null,
  };
  validateFilingReference(f);
  return f;
}
/** Index normalization only. It never downloads documents or interprets amendment contents. */
export function filingReferences(
  raw: unknown,
  cik: string,
): { filings: SecFilingReference[]; diagnostics: string[] } {
  if (
    !record(raw) ||
    String(raw.cik).padStart(10, '0') !== cik ||
    !record(raw.filings) ||
    !record(raw.filings.recent) ||
    !Array.isArray(raw.filings.recent.form)
  )
    throw Error('Submissions公司身份或申报清单无效');
  const r = raw.filings.recent;
  const column = (key: string, i: number) =>
    Array.isArray(r[key]) ? r[key][i] : undefined;
  const filings: SecFilingReference[] = [],
    diagnostics: string[] = [];
  for (let i = 0; i < (r.form as unknown[]).length; i++) {
    const formType = column('form', i);
    if (!['10-K', '10-Q', '8-K'].includes(String(formType))) continue;
    const accessionNumber = column('accessionNumber', i),
      primaryDocument = column('primaryDocument', i),
      reportDate = column('reportDate', i),
      filingDate = column('filingDate', i),
      items = column('items', i);
    if (
      typeof accessionNumber !== 'string' ||
      typeof primaryDocument !== 'string' ||
      typeof filingDate !== 'string'
    ) {
      diagnostics.push(`row ${i}: 申报身份字段缺失`);
      continue;
    }
    const f: SecFilingReference = {
      cik,
      accessionNumber,
      formType: formType as SecFormType,
      reportDate:
        typeof reportDate === 'string' && reportDate ? reportDate : null,
      filingDate,
      primaryDocument,
      sourceUrl: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accessionNumber.replaceAll('-', '')}/${primaryDocument}`,
      items:
        typeof items === 'string' && items.trim()
          ? [...new Set(items.match(/\b\d\.\d{2}\b/g) ?? [])]
          : null,
    };
    try {
      validateFilingReference(f);
      filings.push(f);
    } catch {
      diagnostics.push(`row ${i}: 申报身份、日期或文档路径未核准`);
    }
  }
  return { filings, diagnostics };
}
export function discoverFilings(
  raw: unknown,
  cik: string,
  asOf = new Date().toISOString().slice(0, 10),
): FilingDiscovery {
  if (!filingDateValid(asOf)) throw Error('无效申报检查日期');
  const parsed = filingReferences(raw, cik);
  const unique = new Map<string, SecFilingReference>();
  const conflicts = new Set<string>();
  for (const f of parsed.filings) {
    if (f.filingDate > asOf || (f.reportDate && f.reportDate > asOf)) continue;
    const previous = unique.get(f.accessionNumber);
    if (
      previous &&
      JSON.stringify(filingIdentity(previous)) !==
        JSON.stringify(filingIdentity(f))
    ) {
      conflicts.add(f.accessionNumber);
      parsed.diagnostics.push(`${f.accessionNumber}: 同一申报编号存在身份冲突`);
    } else
      unique.set(
        f.accessionNumber,
        previous?.items
          ? {
              ...f,
              items: [...new Set([...previous.items, ...(f.items ?? [])])],
            }
          : f,
      );
  }
  const filings = [...unique.values()].filter(
    (f) => !conflicts.has(f.accessionNumber),
  );
  const sorted = [...filings].sort(
    (a, b) =>
      (b.reportDate ?? '').localeCompare(a.reportDate ?? '') ||
      b.filingDate.localeCompare(a.filingDate),
  );
  const annual = sorted.find((f) => f.formType === '10-K') ?? null;
  const quarterlies = annual
    ? sorted.filter(
        (f) => f.formType === '10-Q' && f.reportDate! > annual.reportDate!,
      )
    : [];
  const events = filings
    .filter((f) => f.formType === '8-K')
    .sort((a, b) => b.filingDate.localeCompare(a.filingDate));
  const recent = (raw as { filings: { recent: { filingDate?: unknown } } })
    .filings.recent;
  const oldest = (Array.isArray(recent.filingDate) ? recent.filingDate : [])
    .filter(filingDateValid)
    .filter((d) => d <= asOf)
    .sort()[0];
  const coverage =
    annual && oldest <= annual.reportDate! && parsed.diagnostics.length === 0
      ? 'COMPLETE'
      : 'INCOMPLETE';
  return {
    cik,
    annual,
    quarterlies,
    events,
    filings,
    coverage,
    scope: 'recent',
    checkedAt: asOf,
    diagnostics: [
      ...parsed.diagnostics,
      ...(!annual ? ['未找到正式10-K年度基准，季度窗口尚未确定'] : []),
      ...(coverage === 'INCOMPLETE'
        ? ['当前索引不能证明年度基准之后的申报窗口完整']
        : []),
    ],
  };
}
