import { Card, Space, Typography } from 'antd';
import type { FilingResearch } from '../hooks/useFilingResearch.js';
import {
  Block,
  Findings,
  LoadingState,
  SecLink,
  Status,
} from '../components/FilingResearch.js';
export function OperatingAnalysis({ data }: { data: FilingResearch }) {
  const a = data.annual.data,
    r = a?.record;
  return (
    <Space orientation="vertical" size={16} className="full-width">
      <Card title="年度分析">
        <LoadingState {...data.annual} />
        {a && <Status status={a.status} error={a.error} />}{' '}
        {r && (
          <>
            <Typography.Paragraph>
              报告期截至 {r.identity.reportDate} · 申报日{' '}
              {r.identity.filingDate} · <SecLink url={r.identity.sourceUrl} />
            </Typography.Paragraph>
            <Space orientation="vertical" size={16} className="full-width">
              <Block title="经营表现" block={r.blocks.performance}>
                <Findings items={r.blocks.performance.data ?? []} />
              </Block>
              <Block title="经营展望" block={r.blocks.outlook}>
                <Findings items={r.blocks.outlook.data ?? []} />
              </Block>
            </Space>
          </>
        )}
      </Card>
      <Card title="季度分析">
        <LoadingState {...data.quarterly} />
        {data.quarterly.data?.coverage === 'INCOMPLETE' && (
          <Status
            status="COVERAGE_INCOMPLETE"
            error={data.quarterly.data.diagnostics.join('；')}
          />
        )}{' '}
        {data.quarterly.data?.quarters.length === 0 && (
          <Typography.Paragraph>
            年度基准后暂无已发现季报，不代表没有经营变化。
          </Typography.Paragraph>
        )}
        <Space orientation="vertical" size={16} className="full-width">
          {data.quarterly.data?.quarters
            .slice()
            .sort((a, b) =>
              b.filing.reportDate.localeCompare(a.filing.reportDate),
            )
            .map((q) => (
              <Card
                key={q.filing.accessionNumber}
                title={`报告期截至 ${q.filing.reportDate}`}
                extra={<SecLink url={q.filing.sourceUrl} />}
              >
                <Status status={q.status} error={q.error} />
                <Typography.Paragraph>
                  申报日 {q.filing.filingDate}
                </Typography.Paragraph>
                {q.record && (
                  <Space
                    orientation="vertical"
                    size={16}
                    className="full-width"
                  >
                    <Block title="经营表现" block={q.record.blocks.performance}>
                      <Findings
                        items={q.record.blocks.performance.data ?? []}
                      />
                    </Block>
                    <Block
                      title="经营展望更新"
                      block={q.record.blocks.outlookUpdate}
                    >
                      <Findings
                        items={q.record.blocks.outlookUpdate.data ?? []}
                      />
                    </Block>
                  </Space>
                )}
              </Card>
            ))}
        </Space>
      </Card>
    </Space>
  );
}
