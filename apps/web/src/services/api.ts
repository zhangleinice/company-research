import type { ApiErrorResponse } from '@company-research/shared';

async function requestJson<T>(
  url: string,
  signal?: AbortSignal,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(
    url,
    init
      ? { ...init, ...(signal ? { signal } : {}) }
      : signal
        ? { signal }
        : undefined,
  );
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(
      `API 返回了无效 JSON（HTTP ${response.status}），请检查后端服务及代理配置`,
    );
  }
  if (!response.ok) {
    const error = body as Partial<ApiErrorResponse> | null;
    const message = error?.message;
    throw new Error(
      Array.isArray(message)
        ? message.join('; ')
        : typeof message === 'string'
          ? message
          : `请求失败（HTTP ${response.status}）`,
    );
  }
  return body as T;
}

export async function fetchResearchList(
  options: {
    page: number;
    q: string;
    mode: import('@company-research/shared').FinancialMode;
    favorites: boolean;
  },
  signal?: AbortSignal,
): Promise<import('@company-research/shared').ResearchListResponse> {
  const query = new URLSearchParams({
    page: String(options.page),
    limit: '10',
    q: options.q,
    mode: options.mode,
  });
  return requestJson(
    `/api/companies${options.favorites ? '/favorites' : ''}?${query}`,
    signal,
  );
}

export function fetchCompanyDetail(
  identifier: string,
  signal?: AbortSignal,
): Promise<import('@company-research/shared').CompanyDetail> {
  return requestJson(
    `/api/companies/${encodeURIComponent(identifier)}`,
    signal,
  );
}

export async function setCompanyFavorite(
  cik: string,
  isFavorite: boolean,
): Promise<void> {
  const response = await fetch(
    `/api/companies/${encodeURIComponent(cik)}/favorite`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isFavorite }),
    },
  );
  if (!response.ok) {
    const body = (await response
      .json()
      .catch(() => null)) as Partial<ApiErrorResponse> | null;
    throw new Error(
      typeof body?.message === 'string'
        ? body.message
        : `收藏操作失败（HTTP ${response.status}）`,
    );
  }
}

export async function fetchAiResearch(
  cik: string,
  kind: import('@company-research/shared').AiResearchKind,
  signal?: AbortSignal,
): Promise<import('@company-research/shared').AiResearchState> {
  return requestJson(
    `/api/companies/${encodeURIComponent(cik)}/ai/${kind}`,
    signal,
  );
}
export async function companyUpdate(
  cik: string,
  action: 'status' | 'initialize' | 'start',
  signal?: AbortSignal,
): Promise<import('@company-research/shared').CompanyUpdateState> {
  const url = `/api/companies/${encodeURIComponent(cik)}/updates${action === 'initialize' ? '/initialize' : ''}`;
  const response = await fetch(url, {
    method: action === 'status' ? 'GET' : 'POST',
    signal,
  });
  const body =
    (await response.json()) as import('@company-research/shared').CompanyUpdateState & {
      message?: string;
    };
  if (!response.ok)
    throw new Error(body.message ?? `更新请求失败 HTTP ${response.status}`);
  return body;
}

export function fetchRevenueBreakdown(
  cik: string,
  signal?: AbortSignal,
): Promise<import('@company-research/shared').RevenueBreakdownResponse> {
  return requestJson(
    `/api/companies/${encodeURIComponent(cik)}/revenue-breakdown`,
    signal,
  );
}

export function fetchMergers(
  page: number,
  signal?: AbortSignal,
): Promise<import('@company-research/shared').MergerListResponse> {
  return requestJson(`/api/mergers?page=${page}&limit=10`, signal);
}

export function fetchValuation(
  ticker: string,
  signal?: AbortSignal,
): Promise<import('@company-research/shared').ValuationBaseline> {
  return requestJson(
    `/api/companies/${encodeURIComponent(ticker)}/valuation`,
    signal,
  );
}

export function fetchValuationReferences(
  ticker: string,
  signal?: AbortSignal,
): Promise<import('@company-research/shared').ValuationReferences> {
  return requestJson(
    `/api/companies/${encodeURIComponent(ticker)}/valuation/references`,
    signal,
  );
}

export function fetchCompanyWebsites(
  cik: string,
  signal?: AbortSignal,
): Promise<import('@company-research/shared').CompanyWebsites> {
  return requestJson(`/api/companies/${encodeURIComponent(cik)}/links`, signal);
}

/** Existing database cache only; does not acquire CompanyFacts or start AI tasks. */
export function fetchEnterpriseQuality(ticker: string, signal?: AbortSignal) {
  return requestJson<import('@company-research/shared').EnterpriseQuality>(
    `/api/companies/${encodeURIComponent(ticker)}/valuation/quality`,
    signal,
  );
}

export function fetchSimpleValuationInputs(
  ticker: string,
  signal?: AbortSignal,
): Promise<import('@company-research/shared').SimpleValuationData> {
  return requestJson(
    `/api/companies/${encodeURIComponent(ticker)}/valuation/simple-inputs`,
    signal,
  );
}

export function fetchMultipleInputs(
  ticker: string,
  signal?: AbortSignal,
): Promise<import('@company-research/shared').MultipleInputs> {
  return requestJson(
    `/api/companies/${encodeURIComponent(ticker)}/valuation/multiple-inputs`,
    signal,
  );
}

export function fetchResearchReport(cik: string, signal?: AbortSignal) {
  return requestJson<import('@company-research/shared').ResearchReportResponse>(
    `/api/companies/${encodeURIComponent(cik)}/research-report`,
    signal,
  );
}

export function saveResearchReport(
  cik: string,
  body: import('@company-research/shared').SaveResearchReportRequest,
  signal?: AbortSignal,
) {
  return requestJson<import('@company-research/shared').ResearchReportResponse>(
    `/api/companies/${encodeURIComponent(cik)}/research-report`,
    signal,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
}

export interface AnnualResearchState {
  status: string;
  error: string | null;
  record: import('@company-research/shared').AnnualResearchRecord | null;
}
export function fetchAnnualResearch(cik: string, signal?: AbortSignal) {
  return requestJson<AnnualResearchState>(
    `/api/companies/${encodeURIComponent(cik)}/annual-research`,
    signal,
  );
}
export function fetchQuarterlyResearch(cik: string, signal?: AbortSignal) {
  return requestJson<
    import('@company-research/shared').QuarterlyResearchWindow
  >(`/api/companies/${encodeURIComponent(cik)}/quarterly-research`, signal);
}
export function fetchMaterialEvents(cik: string, signal?: AbortSignal) {
  return requestJson<import('@company-research/shared').MaterialEventsWindow>(
    `/api/companies/${encodeURIComponent(cik)}/material-events`,
    signal,
  );
}

export function fetchProxyStatement(cik: string, signal?: AbortSignal) {
  return requestJson<import('@company-research/shared').ProxyStatement>(
    `/api/companies/${encodeURIComponent(cik)}/proxy-statement`,
    signal,
  );
}
