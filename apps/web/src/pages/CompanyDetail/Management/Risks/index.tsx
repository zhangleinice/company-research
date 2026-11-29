import { Card, Space, Tag, Typography } from 'antd';
import type { QuarterlyRisks } from '@company-research/shared';
import type { FilingResearch } from '../hooks/useFilingResearch.js';
import {
  Block,
  LoadingState,
  SecLink,
  Status,
} from '../components/FilingResearch.js';
const disclosure = {
  disclosed: '已披露季度风险',
  noMaterialChanges: '明确无重大变化',
  referenceOnly: '仅引用年报',
  notDisclosed: '确认未披露',
};
const changes = {
  new: '明确新增',
  changed: '明确变化',
  restated: '重新披露',
  unspecified: '变化未明确',
};
export function QuarterlyRiskContent({ risks }: { risks: QuarterlyRisks }) {
  return (
    <>
      <Tag>{disclosure[risks.disclosure]}</Tag>
      <Typography.Paragraph type="secondary">
        以下为披露的潜在风险，不表示风险已经发生。
      </Typography.Paragraph>
      {risks.sectionChange === 'materialChanges' && (
        <Typography.Paragraph>
          章节披露存在重大变化，不代表每条风险均新增或变化。
        </Typography.Paragraph>
      )}
      {risks.statement && (
        <>
          <Typography.Paragraph>{risks.statement.text}</Typography.Paragraph>
        </>
      )}
      {risks.findings.map((f, n) => (
        <div key={n}>
          <Tag>{f.riskType}</Tag>
          <Tag>
            {
              {
                fact: '公司披露',
                plan: '管理层计划',
                expectation: '管理层预期',
              }[f.kind]
            }
          </Tag>
          <Tag>{changes[f.change]}</Tag>
          <Typography.Paragraph>{f.text}</Typography.Paragraph>
          {f.impact && (
            <Typography.Paragraph>潜在影响：{f.impact}</Typography.Paragraph>
          )}
        </div>
      ))}
    </>
  );
}
export function Risks({ data }: { data: FilingResearch }) {
  const a = data.annual.data,
    r = a?.record;
  return (
    <Space orientation="vertical" size={16} className="full-width">
      <Card title="年度风险">
        <LoadingState {...data.annual} />
        {a && <Status status={a.status} error={a.error} />}{' '}
        {r && (
          <>
            <Typography.Paragraph>
              报告期截至 {r.identity.reportDate} ·{' '}
              <SecLink url={r.identity.sourceUrl} />
            </Typography.Paragraph>
            <Typography.Paragraph type="secondary">
              仅覆盖已输入的年度章节，风险为潜在影响，不代表已发生。
            </Typography.Paragraph>
            <Block title="年度风险" block={r.blocks.risks}>
              {r.blocks.risks.data?.groups.map((g, n) => (
                <section key={n}>
                  {g.findings.map((f, j) => (
                    <div key={j}>
                      <Tag>{f.riskType}</Tag>
                      <Tag>{f.kind}</Tag>
                      <Typography.Paragraph>{f.text}</Typography.Paragraph>
                      {f.impact && (
                        <Typography.Paragraph>
                          潜在影响：{f.impact}
                        </Typography.Paragraph>
                      )}
                    </div>
                  ))}
                </section>
              ))}
            </Block>
          </>
        )}
      </Card>
      <Card title="季度风险更新">
        <LoadingState {...data.quarterly} />
        {data.quarterly.data?.coverage === 'INCOMPLETE' && (
          <Status
            status="COVERAGE_INCOMPLETE"
            error={data.quarterly.data.diagnostics.join('；')}
          />
        )}{' '}
        {data.quarterly.data?.quarters.length === 0 && (
          <Typography.Paragraph>
            年度基准后暂无已发现季报，不代表没有风险。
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
                {q.record && (
                  <>
                    <Typography.Paragraph>
                      风险章节：
                      {
                        {
                          AVAILABLE: '章节可用',
                          NOT_DISCLOSED: '确认未披露',
                          PARSE_FAILED: '解析失败',
                        }[q.record.sections['Part II Item 1A'].status]
                      }{' '}
                      {q.record.sections['Part II Item 1A'].reason}
                    </Typography.Paragraph>
                    <Block title="季度风险披露" block={q.record.blocks.risks}>
                      {q.record.blocks.risks.data && (
                        <QuarterlyRiskContent
                          risks={q.record.blocks.risks.data}
                        />
                      )}
                    </Block>
                  </>
                )}
              </Card>
            ))}
        </Space>
      </Card>
    </Space>
  );
}
