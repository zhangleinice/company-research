import { Alert, Card, Empty, Space, Tag, Tooltip, Typography } from 'antd';
import type {
  OperatingFinding,
  QuarterlyOperatingFinding,
} from '@company-research/shared';
export const statusLabels: Record<string, string> = {
  READY: '已就绪',
  PARTIAL: '部分有效',
  NOT_GENERATED: '尚未生成',
  MISSING: '业务块尚未提取或缺失',
  FAILED: '解析或生成失败',
  PARSE_FAILED: '解析失败',
  COVERAGE_INCOMPLETE: '覆盖不足',
  STALE: '旧缓存待更新',
  GENERATING: '正在生成',
  SKIPPED: '研究范围跳过',
  NO_RESEARCH_EVENTS: '已提取：未识别研究范围内事项',
};
export function Status({
  status,
  error,
}: {
  status: string;
  error?: string | null;
}) {
  return (
    <Space orientation="vertical">
      <Tooltip
        title={
          ['READY', 'PARTIAL'].includes(status)
            ? 'AI结构化总结；技术检查不代表事实认证或完整覆盖，请结合SEC原文判断。'
            : undefined
        }
      >
        <Tag>{statusLabels[status] ?? status}</Tag>
      </Tooltip>
      {error && <Alert type="warning" title={error} />}
    </Space>
  );
}
export function SecLink({
  url,
  label = 'SEC原文',
}: {
  url: string;
  label?: string;
}) {
  return /^https:\/\/www\.sec\.gov\/Archives\//.test(url) ? (
    <Typography.Link href={url} target="_blank" rel="noopener noreferrer">
      {label}
    </Typography.Link>
  ) : null;
}
const kinds = {
  fact: '已发生事实',
  plan: '管理层计划',
  expectation: '管理层预期',
};
const periods = {
  quarter: '单季度',
  yearToDate: 'YTD累计',
  asOf: '时点',
  event: '具体事件',
  mixed: '混合期间',
  other: '其他／未明确期间',
};
export function Findings({
  items,
}: {
  items: (OperatingFinding | QuarterlyOperatingFinding)[];
}) {
  return items.length ? (
    <Space orientation="vertical" size={16} className="full-width">
      {items.map((f, n) => (
        <div key={n}>
          <Tag>{kinds[f.kind]}</Tag>
          {'period' in f && (
            <>
              <Tag>{periods[f.period.basis]}</Tag>
              <Typography.Text type="secondary">
                {f.period.label} {f.period.startDate ?? ''}{' '}
                {f.period.endDate ?? ''}
              </Typography.Text>
              {f.period.components?.map((p, j) => (
                <div key={j}>
                  <Typography.Text type="secondary">
                    {periods[p.basis]} · {p.text} {p.startDate ?? ''}{' '}
                    {p.endDate ?? ''}
                  </Typography.Text>
                </div>
              ))}
            </>
          )}
          <Typography.Paragraph>{f.text}</Typography.Paragraph>
        </div>
      ))}
    </Space>
  ) : (
    <Empty description="本业务块未提取到明确披露内容" />
  );
}
export function Block({
  title,
  block,
  children,
}: {
  title: string;
  block?: { status: string; errors: string[] } | null;
  children: React.ReactNode;
}) {
  return (
    <Card title={title}>
      {block?.status === 'VALID' || block?.status === 'PARTIAL' ? (
        <>
          {block.status === 'PARTIAL' && (
            <Status status="PARTIAL" error={block.errors.join('；')} />
          )}
          {children}
        </>
      ) : (
        <Status
          status={
            block?.status === 'INVALID'
              ? 'FAILED'
              : (block?.status ?? 'NOT_GENERATED')
          }
          error={block?.errors.join('；')}
        />
      )}
    </Card>
  );
}
export function LoadingState({
  loading,
  error,
}: {
  loading: boolean;
  error: string;
}) {
  return error ? (
    <Alert type="error" title={error} />
  ) : loading ? (
    <Typography.Text>正在读取研究缓存…</Typography.Text>
  ) : null;
}
