import { Card, Col, Empty, Row, Space, Table, Tooltip, Typography } from 'antd';
import type { QualityResource } from '../../hooks/useEnterpriseQuality.js';
import { FinancialTrendChart } from '../../components/financial/FinancialTrendChart.js';
import { formatAnalysisValue } from '../../utils/financial-analysis.js';
import {
  annualView,
  roaPointNote,
  statistics,
  yearLabel,
  type AnnualDetail,
  type Metric,
} from './annual-view.js';
import { metrics, metricTitle, cell, referenceValue } from './MetricSummary.js';

export interface ProfitabilityProps {
  detail: AnnualDetail;
  quality: QualityResource;
}
const charts: { title: string; keys: Metric[] }[] = [
  { title: '自由现金流（百万美元）', keys: ['fcf'] },
  { title: '自由现金流利润率', keys: ['fcfMargin'] },
  { title: '利润率', keys: ['grossMargin', 'netMargin'] },
  { title: '资本回报率', keys: ['roic', 'roe', 'roa'] },
];
const colors = ['#1677ff', '#389e6f', '#9254de'];

export function Profitability({ detail, quality }: ProfitabilityProps) {
  const rows = annualView(detail, quality.data);
  const latest = rows[0];
  if (!latest)
    return (
      <Card title="盈利能力">
        <Empty description="暂无完整财年数据，ROIC 暂无可用数据" />
      </Card>
    );
  const roicValues = new Map(rows.map((row) => [row.periodEnd, row.roic]));
  const hasRoaReference = rows.some(
    (row) => row.roa !== null && row.roaScope === 'parent_reference',
  );
  const qualityMessage = quality.loading ? '正在读取 ROIC…' : quality.error;
  return (
    <Card
      title="盈利能力"
      className="analysis-module"
      extra={
        <Typography.Text type="secondary">
          最近 {rows.length} 个完整财年
        </Typography.Text>
      }
    >
      <Row gutter={[24, 24]}>
        {charts.map(({ title, keys }) => {
          const money = keys[0] === 'fcf';
          const unit = money ? 'money' : 'percent';
          const summary = keys.map((key) => ({
            key,
            ...statistics(rows, key),
          }));
          return (
            <Col key={title} xs={24} lg={12}>
              <Typography.Title level={5}>{title}</Typography.Title>
              <FinancialTrendChart
                rows={rows}
                mode="annual"
                title={title}
                unit={unit}
                series={keys.map((key, i) => ({
                  key,
                  label: metrics[key],
                  color: colors[i],
                  pointNote: key === 'roa' ? roaPointNote : undefined,
                }))}
                bars={money}
                moneyMaximumFractionDigits={2}
                retainEmptyPeriods
                includeFiscalYear
                roicValues={roicValues}
              />
              <Table
                size="small"
                pagination={false}
                dataSource={summary}
                scroll={{ x: 350 }}
                columns={[
                  {
                    title: money ? '指标' : '指标（%）',
                    render: (_, s) => metricTitle(s.key),
                  },
                  {
                    title: yearLabel(latest),
                    align: 'right',
                    render: (_, s) => cell(latest, s.key, qualityMessage),
                  },
                  {
                    title: '历史平均',
                    align: 'right',
                    render: (_, s) => {
                      const value = formatAnalysisValue(s.mean, unit).replace(
                        '%',
                        '',
                      );
                      return s.key === 'roa' && hasRoaReference
                        ? referenceValue(value, true)
                        : value;
                    },
                  },
                  {
                    title: '有效样本',
                    align: 'right',
                    render: (_, s) => (
                      <Tooltip
                        title={
                          s.count === 1
                            ? '仅一个有效样本：' + s.periods
                            : s.periods || '暂无有效样本'
                        }
                      >
                        <span>
                          {s.count}/{rows.length}
                        </span>
                      </Tooltip>
                    ),
                  },
                ]}
              />
              {keys.includes('roic') && (
                <Space orientation="vertical" size={2}>
                  {qualityMessage ? (
                    <Typography.Text type="secondary">
                      {qualityMessage}
                    </Typography.Text>
                  ) : (
                    !rows.some((row) => row.roic !== null) && (
                      <Typography.Text type="secondary">
                        ROIC 暂无可用数据
                      </Typography.Text>
                    )
                  )}
                  {rows.some((row) => row.roaReason) && (
                    <Typography.Text type="secondary">
                      ROA：利润与总资产范围待核实的财年不显示数值。
                    </Typography.Text>
                  )}
                </Space>
              )}
            </Col>
          );
        })}
      </Row>
    </Card>
  );
}
