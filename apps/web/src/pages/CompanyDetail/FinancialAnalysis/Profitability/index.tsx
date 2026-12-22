import { useState } from 'react';
import { Card, Segmented, Table, Tooltip, Typography } from 'antd';
import type {
  FinancialPeriod,
  StatementMetric,
} from '@company-research/shared';

const lines: { key: StatementMetric; label: string; strong?: boolean }[] = [
  { key: 'revenue', label: 'Revenue' },
  { key: 'costOfRevenue', label: 'Cost of Revenue' },
  { key: 'grossProfit', label: 'Gross Profit', strong: true },
  { key: 'sga', label: 'SG&A' },
  { key: 'researchAndDevelopment', label: 'R&D' },
  { key: 'otherOperatingExpenses', label: 'Other Operating Expenses' },
  { key: 'operatingIncome', label: 'Operating Income', strong: true },
  { key: 'netIncome', label: 'Net Income', strong: true },
];
export function Profitability({ rows }: { rows: FinancialPeriod[] }) {
  const [percent, setPercent] = useState(true);
  return (
    <Card
      title="收益性"
      extra={
        <Segmented
          options={['金额', '百分比']}
          value={percent ? '百分比' : '金额'}
          onChange={(v) => setPercent(v === '百分比')}
        />
      }
    >
      <Typography.Paragraph type="secondary">
        {percent ? '营业收入为 100%，单位 %' : '单位：百万美元'} ·
        费用按支出展示，未单列或无法核准的项目显示 —
      </Typography.Paragraph>
      <Table
        size="small"
        pagination={false}
        scroll={{ x: 'max-content' }}
        rowKey="key"
        dataSource={lines}
        columns={[
          {
            title: '利润表',
            key: 'label',
            fixed: 'start',
            render: (_, line) => (
              <Typography.Text strong={line.strong}>
                {line.label}
              </Typography.Text>
            ),
          },
          ...[...rows].reverse().map((row) => ({
            title: (
              <Tooltip title={row.periodStart + ' 至 ' + row.periodEnd}>
                FY{row.fiscalYear}
              </Tooltip>
            ),
            key: row.periodEnd,
            align: 'right' as const,
            render: (_: unknown, line: (typeof lines)[number]) => {
              const field = row.annualAnalysis?.incomeStatement[line.key];
              const value = percent ? field?.percent : field?.amount;
              const tip =
                percent && field?.amount != null && field.percent == null
                  ? '营业收入非正或缺失，无法计算占比'
                  : (field?.source ?? '旧缓存尚未补充');
              return (
                <Tooltip title={tip}>
                  <Typography.Text strong={line.strong}>
                    {value == null
                      ? '—'
                      : percent
                        ? value.toFixed(2)
                        : (value / 1e6).toLocaleString('zh-CN', {
                            maximumFractionDigits: 2,
                          })}
                  </Typography.Text>
                </Tooltip>
              );
            },
          })),
        ]}
      />
    </Card>
  );
}
