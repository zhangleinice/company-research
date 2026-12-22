import { acquireRead } from './read-request.js';
import { useEffect, useState } from 'react';
import { fetchAnnualResearch } from '../../../services/api.js';
type Load<T> = { data: T | null; error: string; loading: boolean };
export function useRead<T>(
  cik: string | undefined,
  revision: number,
  read: (cik: string, signal: AbortSignal) => Promise<T>,
): Load<T> {
  const key = JSON.stringify([cik, revision]);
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
    setValue({ data: null, error: '', loading: true, owner: key });
    request.promise
      .then((data) => {
        if (active) setValue({ data, error: '', loading: false, owner: key });
      })
      .catch((e) => {
        if (active)
          setValue({
            data: null,
            error: e instanceof Error ? e.message : '缓存读取失败',
            loading: false,
            owner: key,
          });
      });
    return () => {
      active = false;
      request.release();
    };
  }, [cik, revision, read, key]);
  return value.owner === key
    ? value
    : { data: null, error: '', loading: !!cik };
}

export function useAnnualResearch(cik: string | undefined, revision: number) {
  return useRead(cik, revision, fetchAnnualResearch);
}
export type AnnualResource = ReturnType<typeof useAnnualResearch>;
