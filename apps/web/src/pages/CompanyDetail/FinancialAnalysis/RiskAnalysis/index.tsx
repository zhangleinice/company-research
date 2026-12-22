import { Card, Typography } from 'antd';
import {
  AnnualBlock,
  EmptyDisclosure,
  type AnnualProps,
} from '../AnnualBlock.js';
export function RiskAnalysis(props: AnnualProps) {
  return (
    <Card title="风险分析">
      <Typography.Title level={5}>企业披露的风险</Typography.Title>
      <AnnualBlock {...props} name="risks">
        {(record) => {
          const items = record.blocks.risks.data!.groups.flatMap(
            (g) => g.findings,
          );
          const unique = new Map(
            items.map((f) => [JSON.stringify([f.kind, f.text, f.impact]), f]),
          );
          return unique.size ? (
            <ul>
              {[...unique].map(([key, f]) => (
                <li key={key}>
                  <Typography.Paragraph>
                    {f.text}
                    {f.impact && <> 潜在影响：{f.impact}</>}
                  </Typography.Paragraph>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyDisclosure />
          );
        }}
      </AnnualBlock>
    </Card>
  );
}
