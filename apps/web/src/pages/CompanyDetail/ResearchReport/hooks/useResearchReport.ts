import { useEffect, useReducer, useRef, useState } from 'react';
import type { ResearchReport } from '@company-research/shared';
import {
  fetchResearchReport,
  saveResearchReport,
} from '../../../../services/api.js';

interface ReportState {
  cik: string;
  report: ResearchReport | null;
  draft: string;
  editing: boolean;
  loading: boolean;
  saving: boolean;
  error: string;
}
type ReportAction = { cik: string } & (
  | { type: 'load' | 'edit' | 'cancel' | 'saving' }
  | { type: 'loaded' | 'saved'; report: ResearchReport | null }
  | { type: 'change'; content: string }
  | { type: 'failed'; message: string }
);
export const initialReportState = (cik: string): ReportState => ({
  cik,
  report: null,
  draft: '',
  editing: false,
  loading: true,
  saving: false,
  error: '',
});

export function reportReducer(
  state: ReportState,
  action: ReportAction,
): ReportState {
  // No late response may enter a different company's editor.
  if (action.cik !== state.cik) return state;
  switch (action.type) {
    case 'load':
      return { ...state, loading: true, error: '' };
    case 'loaded':
    case 'saved':
      return {
        ...state,
        report: action.report,
        draft: action.report?.content ?? '',
        editing: false,
        loading: false,
        saving: false,
        error: '',
      };
    case 'edit':
      return {
        ...state,
        draft: state.report?.content ?? '',
        editing: true,
        error: '',
      };
    case 'change':
      return state.saving ? state : { ...state, draft: action.content };
    case 'cancel':
      return state.saving
        ? state
        : {
            ...state,
            draft: state.report?.content ?? '',
            editing: false,
            error: '',
          };
    case 'saving':
      return { ...state, saving: true, error: '' };
    case 'failed':
      return { ...state, loading: false, saving: false, error: action.message };
  }
}

export function useResearchReport(cik: string) {
  const [state, dispatch] = useReducer(reportReducer, cik, initialReportState);
  const [revision, retry] = useState(0);
  const saveRequest = useRef<AbortController | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    dispatch({ cik, type: 'load' });
    void fetchResearchReport(cik, controller.signal)
      .then((data) => {
        if (data.cik !== cik) throw new Error('报告所属公司不匹配，请重试');
        if (!controller.signal.aborted)
          dispatch({ cik, type: 'loaded', report: data.report });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          dispatch({
            cik,
            type: 'failed',
            message:
              error instanceof Error ? error.message : '研究报告读取失败',
          });
      });
    return () => {
      alive.current = false;
      controller.abort();
      saveRequest.current?.abort();
    };
  }, [cik, revision]);

  async function save() {
    if (saveRequest.current || !state.editing || state.loading) return;
    const controller = new AbortController();
    saveRequest.current = controller;
    dispatch({ cik, type: 'saving' });
    try {
      const data = await saveResearchReport(
        cik,
        { content: state.draft },
        controller.signal,
      );
      if (data.cik !== cik || !data.report)
        throw new Error('保存结果无效，编辑内容已保留，请重试');
      if (alive.current && !controller.signal.aborted)
        dispatch({ cik, type: 'saved', report: data.report });
    } catch (error) {
      if (alive.current && !controller.signal.aborted)
        dispatch({
          cik,
          type: 'failed',
          message:
            error instanceof Error ? error.message : '保存失败，编辑内容已保留',
        });
    } finally {
      if (saveRequest.current === controller) saveRequest.current = null;
    }
  }
  return {
    state,
    edit: () => dispatch({ cik, type: 'edit' }),
    change: (content: string) => dispatch({ cik, type: 'change', content }),
    cancel: () => dispatch({ cik, type: 'cancel' }),
    retry: () => retry((x) => x + 1),
    save,
  };
}
