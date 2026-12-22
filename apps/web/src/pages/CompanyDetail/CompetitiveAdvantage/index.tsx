import { Card, Space, Typography } from 'antd';
import {
  Profitability,
  type ProfitabilityProps,
} from './Profitability/index.js';
import { researchPrompts } from './research-prompts.js';

export function CompetitiveAdvantage(props: ProfitabilityProps) {
  return (
    <Space orientation="vertical" size={24} className="full-width">
      <Profitability {...props} />
      {researchPrompts.map(({ title, questions }) => (
        <Card key={title} title={title}>
          <Typography>
            <ol style={{ margin: 0 }}>
              {questions.map((question) => (
                <li key={question}>{question}</li>
              ))}
            </ol>
          </Typography>
        </Card>
      ))}
    </Space>
  );
}
