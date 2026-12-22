import { Card, Col, Row, Space, Table, Tooltip, Typography } from 'antd';
import type { FinancialPeriod, GrowthMetric } from '@company-research/shared';
import { AnnualBlock, type AnnualProps } from '../AnnualBlock.js';
import { Findings } from '../../components/FilingResearch.js';
import { FinancialTrendChart } from '../../components/financial/FinancialTrendChart.js';
import { RevenueBreakdown } from './components/RevenueBreakdown.js';

const metrics = [
  { key: 'revenue', label: 'Revenue', color: '#1677ff' },
  { key: 'netIncome', label: 'Net Income', color: '#389e6f' },
] as const;
export function Growth({
  rows,
  revision,
  ...props
}: AnnualProps & { rows: FinancialPeriod[]; revision: number }) {
  const latest = props.latest;
  function note(row: FinancialPeriod, key: GrowthMetric) {
    const prior = rows[rows.indexOf(row) + 1];
    if (key === 'netIncome' && row.netIncome !== null && row.netIncome < 0)
      return ' · 本期亏损';
    if (prior && prior[key] !== null && prior[key] <= 0)
      return ' · 基期非正，不适用';
    return '';
  }
  return (
    <Card title="成长性">
      <Space orientation="vertical" size={20} className="full-width">
        <Row gutter={[24, 24]}>
          {[false, true].map((yoy) => {
            const title = yoy
              ? '营业收入与净利润同比增长率（%）'
              : '营业收入与净利润（百万美元）';
            return (
              <Col xs={24} xl={12} key={title}>
                <section className="analysis-chart-panel">
                  <Typography.Title level={5}>{title}</Typography.Title>
                  <FinancialTrendChart
                    title={title}
                    rows={rows}
                    mode="annual"
                    unit={yoy ? 'percent' : 'money'}
                    retainEmptyPeriods
                    series={metrics.map((m) => ({
                      ...m,
                      key: yoy
                        ? m.key === 'revenue'
                          ? 'revenueGrowth'
                          : 'netIncomeGrowth'
                        : m.key,
                      pointNote: (r) => note(r, m.key),
                    }))}
                  />
                </section>
              </Col>
            );
          })}
        </Row>
        {rows.some((r) => r.netIncome !== null && r.netIncome <= 0) && (
          <Typography.Text type="secondary">
            净利润非正的财年不作为同比基期。由正转亏保留负增长，扭亏为盈不计算常规同比。
          </Typography.Text>
        )}
        <div>
          <Typography.Title level={5}>
            复合年增长率（%）{latest && ' · FY' + latest.fiscalYear}
          </Typography.Title>
          <Table<(typeof metrics)[number]>
            size="small"
            pagination={false}
            rowKey="key"
            dataSource={metrics}
            columns={[
              { title: '指标', dataIndex: 'label' },
              ...([3, 5, 10] as const).map((n) => ({
                title: n + 'Y',
                key: n,
                align: 'right' as const,
                render: (_: unknown, m: (typeof metrics)[number]) => {
                  const rate = latest?.annualAnalysis?.growth[m.key][n];
                  return (
                    <Tooltip
                      title={
                        rate?.reason ||
                        (rate?.baseEnd
                          ? rate.baseEnd + ' 至 ' + latest?.periodEnd
                          : '缺少完整计算窗口')
                      }
                    >
                      <span>
                        {rate?.value != null
                          ? rate.value.toFixed(2)
                          : rate?.reason.startsWith('不适用')
                            ? '不适用'
                            : '—'}
                      </span>
                    </Tooltip>
                  );
                },
              })),
            ]}
          />
        </div>
        <RevenueBreakdown key={props.cik} cik={props.cik} revision={revision} />
        <div>
          <Typography.Title level={5}>成长来源</Typography.Title>
          <AnnualBlock {...props} name="performance">
            {(r) => (
              <>
                <Typography.Paragraph type="secondary">
                  <strong>收入增长</strong> ·
                  关注销量、价格、产品组合、新市场、并购与汇率。
                  <br />
                  <strong>利润增长</strong> ·
                  对照收入与成本费用变化。下列年报回顾保留综合披露，未单列的贡献无法确认。
                </Typography.Paragraph>
                <Findings items={r.blocks.performance.data ?? []} />
              </>
            )}
          </AnnualBlock>
        </div>
      </Space>
    </Card>
  );
}
