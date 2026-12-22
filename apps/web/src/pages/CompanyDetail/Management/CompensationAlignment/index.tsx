import type { ProxyStatement } from '@company-research/shared';
import { Card, Space, Typography, Alert, Spin } from 'antd';
import { SecLink } from '../../components/FilingResearch.js';
import { ProxyDisclosureTable } from './components/ProxyDisclosureTable.js';
const titles = { compensation: '高管薪酬表', ownership: '管理层实益持股表' };
const labels = {
  MISSING: '未找到目标表格',
  UNRECOGNIZED: '无法可靠识别',
  FAILED: '解析失败',
  NOT_APPLICABLE: '不适用',
  NOT_FETCHED: '尚未采集',
  READY: '已解析',
};
export function CompensationAlignment({
  data,
  error,
  loading,
}: {
  data: ProxyStatement | null;
  error: string;
  loading: boolean;
}) {
  const filing = data?.filing;
  return (
    <Space orientation="vertical" size={16} className="full-width">
      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" title={error} />
      ) : (
        <>
          {(!data || data.status !== 'READY') && (
            <Alert
              type={data?.status === 'FAILED' ? 'error' : 'warning'}
              title={data?.reason ?? '尚未采集代理声明，请更新数据。'}
            />
          )}
          {filing && (
            <Space wrap>
              <SecLink url={filing.sourceUrl} label="DEF 14A 原文" />
              <Typography.Text type="secondary">
                申报日期 {filing.filingDate}
              </Typography.Text>
              {filing.meetingDate && (
                <Typography.Text type="secondary">
                  股东大会 {filing.meetingDate}
                </Typography.Text>
              )}
            </Space>
          )}
          {data &&
            (['compensation', 'ownership'] as const).map((key) => {
              const { table, status, reason } = data[key];
              if (status === 'NOT_FETCHED') return null;
              return (
                <Card
                  key={key}
                  title={titles[key]}
                  extra={key === 'ownership' ? table?.asOf : null}
                >
                  {table ? (
                    <ProxyDisclosureTable table={table} />
                  ) : (
                    <Typography.Text type="secondary">
                      {labels[status]}。{reason}
                    </Typography.Text>
                  )}
                </Card>
              );
            })}
        </>
      )}
      <Card title="个人思考">
        <Typography>
          <ol style={{ margin: 0 }}>
            <li>
              管理层薪酬是否合理？薪酬结构主要依靠固定工资还是股权及绩效奖励？
            </li>
            <li>管理层的利益是否与普通股东一致？是否拥有足够的公司股份？</li>
            <li>股权激励是否鼓励长期价值创造，而非仅追求短期业绩？</li>
          </ol>
        </Typography>
      </Card>
    </Space>
  );
}
