import { useEffect, useReducer, useRef } from 'react';
import type { ReportEntry, ReportSection } from '@company-research/shared';
import { saveResearchReport } from '../../../../services/api.js';

export function initialReportState(saved: ReportEntry) {
  return {
    saved,
    draft: saved.content,
    editing: !saved.content,
    saving: false,
    error: '',
  };
}

type Action =
  | { type: 'edit' | 'cancel' | 'saving' }
  | { type: 'change'; content: string }
  | { type: 'saved'; entry: ReportEntry }
  | { type: 'failed'; message: string };

export function reportReducer(
  state: ReturnType<typeof initialReportState>,
  action: Action,
) {
  if (state.saving && action.type !== 'failed' && action.type !== 'saved')
    return state;
  switch (action.type) {
    case 'edit':
      return { ...state, editing: true };
    case 'change':
      return { ...state, draft: action.content };
    case 'cancel':
      return initialReportState(state.saved);
    case 'saving':
      return { ...state, saving: true, error: '' };
    case 'saved':
      return initialReportState(action.entry);
    case 'failed':
      return { ...state, saving: false, error: action.message };
  }
}

export function useReportSection(
  cik: string,
  section: ReportSection,
  initial: ReportEntry,
) {
  const [state, dispatch] = useReducer(
    reportReducer,
    initial,
    initialReportState,
  );
  const request = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );
  async function save() {
    if (!state.editing || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    dispatch({ type: 'saving' });
    try {
      const data = await saveResearchReport(
        cik,
        { section, content: state.draft },
        controller.signal,
      );
      // Responses from concurrent cards can contain older values for other sections.
      const entry = data.report?.sections?.[section];
      if (data.cik !== cik || !entry || entry.content !== state.draft)
        throw Error('保存结果不匹配，请重试');
      if (!controller.signal.aborted) dispatch({ type: 'saved', entry });
    } catch (error) {
      if (!controller.signal.aborted)
        dispatch({
          type: 'failed',
          message: error instanceof Error ? error.message : '请重试',
        });
    } finally {
      request.current = null;
    }
  }
  return { state, dispatch, save };
}
