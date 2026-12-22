import { Typography } from 'antd';
import type { FinancialMode, FinancialPeriod } from '@company-research/shared';
import {
  FinancialTrendChart,
  type TrendSeries,
} from '../../../components/financial/FinancialTrendChart.js';
export const healthSeries: TrendSeries[] = [
  {
    key: 'cashAndShortTermSecurities',
    label: 'Cash + Marketable Securities',
    color: '#1677ff',
  },
  { key: 'totalDebt', label: 'Total Debt', color: '#d89614' },
];
export function FinancialHealthChart({
  rows,
  mode,
}: {
  rows: FinancialPeriod[];
  mode: FinancialMode;
}) {
  const title = 'Cash & Debt Trends · 现金储备与有息债务历史趋势（百万美元）';
  return (
    <section className="analysis-chart-panel">
      <Typography.Title level={5}>{title}</Typography.Title>
      <FinancialTrendChart
        title={title}
        rows={rows}
        mode={mode}
        unit="money"
        periodKind="instant"
        retainEmptyPeriods
        series={healthSeries}
      />
    </section>
  );
}
