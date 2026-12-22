import { Card, Space, Typography } from 'antd';
const prompts = [
  {
    title: '成长性',
    questions: [
      '营收增长主要来自提价、销量、新业务还是并购？',
      '净利润增长与营收增长是否匹配？',
      '增长是否具有可持续性？',
      '未来合理的增长率是多少？',
    ],
  },
  {
    title: '收益性',
    questions: [
      '毛利率、营业利润率和净利率是否稳定？',
      '利润率变化的原因是什么？',
      '成本及经营费用结构如何变化？',
      '当前利润率是否能够长期维持？',
    ],
  },
  {
    title: '财务健康',
    questions: [
      '企业的现金储备和偿债能力如何？',
      '是否过度依赖债务融资？',
      '债务规模与盈利能力是否匹配？',
      '经营环境恶化时，企业能否继续正常经营？',
    ],
  },
  {
    title: '风险分析',
    questions: [
      '企业面临的核心风险是什么？',
      '风险发生的可能性及潜在影响有多大？',
      '哪些风险可能损害长期盈利能力？',
      '如何在估值参数和安全边际中体现这些风险？',
    ],
  },
];
export function PersonalReflection() {
  return (
    <Card title="个人思考">
      <Space orientation="vertical" size={16} className="full-width">
        {prompts.map(({ title, questions }) => (
          <Typography key={title}>
            <Typography.Title level={5}>{title}</Typography.Title>
            <ol style={{ margin: 0 }}>
              {questions.map((question) => (
                <li key={question}>{question}</li>
              ))}
            </ol>
          </Typography>
        ))}
      </Space>
    </Card>
  );
}
