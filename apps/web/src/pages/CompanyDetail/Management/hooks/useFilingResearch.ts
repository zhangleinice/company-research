import { useRead, type AnnualResource } from '../../hooks/useAnnualResearch.js';
import {
  fetchQuarterlyResearch,
  fetchMaterialEvents,
} from '../../../../services/api.js';
export function useFilingResearch(
  cik: string | undefined,
  revision = 0,
  annual?: AnnualResource,
) {
  return {
    annual: annual ?? { loading: false, error: '', data: null },
    quarterly: useRead(cik, revision, fetchQuarterlyResearch),
    events: useRead(cik, revision, fetchMaterialEvents),
  };
}
export type FilingResearch = ReturnType<typeof useFilingResearch>;
