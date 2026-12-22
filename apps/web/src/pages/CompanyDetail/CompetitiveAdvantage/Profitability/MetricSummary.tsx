import { MetricTitle } from '../../components/financial/Metrics.js';
import { Tooltip } from 'antd';
import {
  formatAnalysisValue,
  METRICS,
} from '../../utils/financial-analysis.js';
import {
  roaReferenceNote,
  type AnnualRow,
  type Metric,
} from './annual-view.js';

export const metrics = {
  fcf: 'FCF',
  fcfMargin: 'FCF Margin',
  grossMargin: 'Gross Margin',
  netMargin: 'Net Margin',
  roic: 'ROIC',
  roe: 'ROE',
  roa: 'ROA',
};
export function metricTitle(key: Metric) {
  if (key !== 'roic')
    return <MetricTitle metric={{ ...METRICS[key], label: metrics[key] }} />;
  const description =
    '投入资本回报率 = NOPAT ÷ 平均投入资本。仅使用核准的年度报表口径。';
  return (
    <Tooltip title={description}>
      <span className="analysis-metric-title">
        {metrics[key]}
        <span className="metric-help" aria-label={metrics[key] + ' 指标说明'}>
          ⓘ
        </span>
      </span>
    </Tooltip>
  );
}
export function referenceValue(value: string, average = false) {
  const note = (average ? '历史平均值包含参考口径。' : '') + roaReferenceNote;
  return (
    <Tooltip title={note}>
      <span aria-label={value + ' ' + note}>
        {value} <span className="metric-help">ⓘ</span>
      </span>
    </Tooltip>
  );
}

export function cell(row: AnnualRow, key: Metric, qualityMessage: string) {
  const reason =
    key === 'roic'
      ? qualityMessage || row.roicReason
      : key === 'roa'
        ? row.roaReason
        : '';
  if (reason)
    return (
      <Tooltip title={reason}>
        <span aria-label={reason}>—</span>
      </Tooltip>
    );
  const value = formatAnalysisValue(
    row[key],
    key === 'fcf' ? 'money' : 'percent',
  ).replace('%', '');
  return key === 'roa' &&
    row.roa !== null &&
    row.roaScope === 'parent_reference'
    ? referenceValue(value)
    : value;
}
