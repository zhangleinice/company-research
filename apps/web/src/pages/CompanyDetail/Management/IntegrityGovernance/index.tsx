import { Card, Space, Typography } from 'antd';
import type { ProxyStatement } from '@company-research/shared';
import { SecLink } from '../../components/FilingResearch.js';
const prompts = [
  [
    '诚信与透明度',
    '管理层是否坦诚披露经营困难、失败和风险？是否通过不合理的调整指标美化经营表现？',
  ],
  [
    '承诺与执行',
    '过去提出的目标、经营计划是否兑现？是否经常改变战略或作出不切实际的承诺？',
  ],
  ['利益冲突', '是否存在不合理的关联交易？是否将个人利益置于股东利益之上？'],
  [
    '公司治理',
    '董事会是否能够独立、有效监督管理层？普通股东权益是否得到合理保护？',
  ],
];
export function IntegrityGovernance({ data }: { data: ProxyStatement | null }) {
  return (
    <Card title="个人思考">
      <Space orientation="vertical" size={16} className="full-width">
        {prompts.map(([title, question]) => (
          <Typography key={title}>
            <Typography.Title level={5}>{title}</Typography.Title>
            {question}
          </Typography>
        ))}
        <Space>
          {data?.annualUrl ? (
            <SecLink url={data.annualUrl} label="10-K 原文" />
          ) : (
            '暂无 10-K 原文'
          )}
          {data?.filing ? (
            <SecLink url={data.filing.sourceUrl} label="DEF 14A 原文" />
          ) : (
            '暂无 DEF 14A 原文'
          )}
        </Space>
      </Space>
    </Card>
  );
}
