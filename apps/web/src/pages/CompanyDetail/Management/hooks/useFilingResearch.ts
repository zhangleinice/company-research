import { acquireRead } from './read-request.js';
import { useEffect, useState } from 'react';
import {
  fetchAnnualResearch,
  fetchQuarterlyResearch,
  fetchMaterialEvents,
} from '../../../../services/api.js';
type Load<T> = { data: T | null; error: string; loading: boolean };
function useRead<T>(
  cik: string | undefined,
  revision: number,
  read: (cik: string, signal: AbortSignal) => Promise<T>,
): Load<T> {
  const [value, setValue] = useState<Load<T> & { owner: string }>({
    data: null,
    error: '',
    loading: true,
    owner: '',
  });
  useEffect(() => {
    if (!cik) return;
    let active = true;
    const request = acquireRead(read, cik, revision);
    setValue({ data: null, error: '', loading: true, owner: cik });
    request.promise
      .then((data) => {
        if (active) setValue({ data, error: '', loading: false, owner: cik });
      })
      .catch((e) => {
        if (active)
          setValue({
            data: null,
            error: e instanceof Error ? e.message : '缓存读取失败',
            loading: false,
            owner: cik,
          });
      });
    return () => {
      active = false;
      request.release();
    };
  }, [cik, revision, read]);
  return value.owner === cik
    ? value
    : { data: null, error: '', loading: !!cik };
}
export function useFilingResearch(cik: string | undefined, revision = 0) {
  return {
    annual: useRead(cik, revision, fetchAnnualResearch),
    quarterly: useRead(cik, revision, fetchQuarterlyResearch),
    events: useRead(cik, revision, fetchMaterialEvents),
  };
}
export type FilingResearch = ReturnType<typeof useFilingResearch>;
