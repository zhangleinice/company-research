import type {
  CompanyDetail,
  EnterpriseQuality,
  FinancialPeriod,
} from '@company-research/shared';
import { completeYears } from '../../utils/financial-analysis.js';
import {
  matchRoic,
  roicPercent,
  roicReasons,
  roicStatus,
} from '../../utils/roic-presentation.js';

export type Metric =
  'fcf' | 'fcfMargin' | 'grossMargin' | 'netMargin' | 'roic' | 'roe' | 'roa';
export type AnnualRow = FinancialPeriod & {
  roic: number | null;
  roicReason: string;
  roaReason: string;
};
export type AnnualDetail = Pick<CompanyDetail, 'cik' | 'ticker' | 'annual'>;

export function annualView(
  detail: AnnualDetail,
  quality: EnterpriseQuality | null,
): AnnualRow[] {
  const history =
    quality &&
    (quality.cik
      ? quality.cik === detail.cik
      : quality.ticker === detail.ticker)
      ? quality.annualRoic
      : undefined;
  return completeYears(detail).map((row) => {
    if (row.currency !== 'USD')
      return {
        ...row,
        fcf: null,
        fcfMargin: null,
        grossMargin: null,
        netMargin: null,
        roe: null,
        roa: null,
        roic: null,
        roaReason: '',
        roicReason: '币种无法匹配',
      };
    const result = matchRoic(row, history, 'annual');
    const cik = result?.incomeInputs?.cik;
    const mismatch =
      (cik && cik !== detail.cik) ||
      (quality?.cik && quality.cik !== detail.cik);
    const roic = mismatch ? null : roicPercent(result);
    const roa =
      (row.roaScope === 'matched' || row.roaScope === 'parent_reference') &&
      Number.isFinite(row.roa)
        ? row.roa
        : null;
    return {
      ...row,
      fcf: row.currency === 'USD' ? row.fcf : null,
      roa,
      roic,
      roaReason:
        roa === null && row.roa !== null ? '利润与总资产范围待核实' : '',
      roicReason:
        roic !== null
          ? ''
          : mismatch
            ? '公司身份不匹配'
            : [
                roicStatus(result, history),
                ...roicReasons(result, history).map((r) => r.message),
              ].join(' · '),
    };
  });
}
export const roaReferenceNote =
  '采用归母净利润计算，可能与严格合并口径存在差异。';
export const roaPointNote = (row: FinancialPeriod) =>
  row.roaScope === 'parent_reference' ? ' · ' + roaReferenceNote : '';

export const yearLabel = (row: FinancialPeriod) =>
  row.fiscalYear === null ? row.periodEnd : 'FY' + row.fiscalYear;

export function statistics(rows: AnnualRow[], key: Metric) {
  const valid = rows.filter((row) => Number.isFinite(row[key]));
  const count = valid.length;
  return {
    mean: count ? valid.reduce((sum, row) => sum + row[key]!, 0) / count : null,
    count,
    periods: valid.map(yearLabel).reverse().join('、'),
  };
}
