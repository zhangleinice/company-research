import { Card, Collapse, Empty, Space, Tag, Typography } from 'antd';
import type { FilingResearch } from '../hooks/useFilingResearch.js';
import { LoadingState, SecLink, Status } from '../../components/FilingResearch.js';
const types: Record<string, string> = {
  acquisition: '收购',
  financing: '融资',
  restructuring: '重组',
  legalRegulatory: '法律及监管',
  cybersecurity: '网络安全',
  managementGovernance: '管理层及治理',
  listingSecurities: '上市及证券',
  accounting: '会计事项',
  other: '其他',
};
const states = {
  signed: '已签署',
  completed: '已完成',
  announced: '已宣布',
  effective: '已生效',
  terminated: '已终止',
  pending: '待完成／附条件',
  other: '其他披露状态',
  notDisclosed: '状态未披露',
};
export function MaterialEvents({ data }: { data: FilingResearch['events'] }) {
  const window = data.data;
  return (
    <Card title="重大事项">
      <LoadingState {...data} />
      {window && (
        <>
          <Typography.Paragraph type="secondary">
            年度基准报告期：{window.annualBaseline?.reportDate ?? '缺失'}
            。按SEC披露日排序，事件日期另列。
          </Typography.Paragraph>
          {window.coverage === 'INCOMPLETE' && (
            <Status
              status="COVERAGE_INCOMPLETE"
              error={window.diagnostics.join('；')}
            />
          )}
          <Space orientation="vertical" size={16} className="full-width">
            {window.events
              .slice()
              .sort((a, b) =>
                b.filing.filingDate.localeCompare(a.filing.filingDate),
              )
              .map((row) => {
                const e = row.event;
                return (
                  <Card
                    key={row.eventId}
                    title={e.title}
                    extra={<SecLink url={row.filing.sourceUrl} />}
                  >
                    <Space wrap>
                      <Typography.Text>
                        披露日 {row.filing.filingDate}
                      </Typography.Text>
                      <Tag>{types[e.eventType] ?? e.eventType}</Tag>
                      <Tag>{states[e.status]}</Tag>
                      <Tag>
                        {
                          {
                            fact: '事实',
                            plan: '计划',
                            expectation: '预期',
                            conditional: '附条件',
                          }[e.nature]
                        }
                      </Tag>
                    </Space>
                    {row.coverage === 'INCOMPLETE' && (
                      <Status status="COVERAGE_INCOMPLETE" />
                    )}
                    <Typography.Paragraph
                      ellipsis={{
                        rows: 4,
                        expandable: true,
                        symbol: '展开完整摘要',
                      }}
                    >
                      {e.summary}
                    </Typography.Paragraph>
                    {e.financialTerms
                      .filter((t) => t.amount !== null)
                      .map((t, n) => (
                        <Typography.Paragraph key={n}>
                          {t.amount} {t.currency ?? ''} · {t.description}
                        </Typography.Paragraph>
                      ))}
                    <Collapse
                      size="small"
                      items={[
                        {
                          key: 'details',
                          label: '详细条款及补充信息',
                          children: (
                            <>
                              <Typography.Paragraph>
                                事件日期：{e.eventDate.value ?? '未披露'}（
                                {e.eventDate.precision}）{' '}
                                {e.eventDate.description}
                              </Typography.Paragraph>
                              <Typography.Paragraph>
                                涉及对象：{e.parties.join('、') || '未披露'}
                              </Typography.Paragraph>
                              <Typography.Paragraph>
                                披露目的：{e.purpose ?? '未披露'}
                              </Typography.Paragraph>
                              {e.conditions.map((c, n) => (
                                <Typography.Paragraph key={n}>
                                  {c}
                                </Typography.Paragraph>
                              ))}
                              {e.financialTerms.map((t, n) => (
                                <div key={n}>
                                  <Typography.Paragraph>
                                    {t.description}
                                  </Typography.Paragraph>
                                </div>
                              ))}
                              {window.filings
                                .find(
                                  (f) =>
                                    f.filing.accessionNumber ===
                                    row.filing.accessionNumber,
                                )
                                ?.record?.scope.attachments.filter(
                                  (a) => a.status === 'AVAILABLE',
                                )
                                .map((a) => (
                                  <div key={a.url}>
                                    <SecLink
                                      url={a.url}
                                      label={`附件 ${a.filename}`}
                                    />
                                  </div>
                                ))}
                            </>
                          ),
                        },
                      ]}
                    />
                  </Card>
                );
              })}
            {window.events.length === 0 && (
              <Empty description="当前没有可展示的有效研究事件；未生成或失败不代表没有重大事项" />
            )}
            <Collapse
              items={[
                {
                  key: 'filings',
                  label: '申报提取状态',
                  children: window.filings.map((f) => (
                    <div key={f.filing.accessionNumber}>
                      <Typography.Text>
                        {f.filing.filingDate} · {f.filing.accessionNumber}{' '}
                      </Typography.Text>
                      <SecLink url={f.filing.sourceUrl} />
                      <Status status={f.status} error={f.error} />
                      {f.record?.blocks.events.errors.length ? (
                        <Typography.Paragraph>
                          {f.record.blocks.events.errors.join('；')}
                        </Typography.Paragraph>
                      ) : null}
                    </div>
                  )),
                },
              ]}
            />
          </Space>
        </>
      )}
    </Card>
  );
}
