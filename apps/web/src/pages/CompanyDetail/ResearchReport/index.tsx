import { Alert, Button, Card, Input, Space, Spin, Typography } from 'antd';
import { useState } from 'react';
import {
  REPORT_SECTIONS,
  type ReportEntry,
  type ReportSection,
} from '@company-research/shared';
import { fetchResearchReport } from '../../../services/api.js';
import { useRead } from '../hooks/useAnnualResearch.js';
import { useReportSection } from './hooks/useResearchReport.js';

const titles: Record<ReportSection, string> = {
  businessModel: '商业模式',
  competitiveAdvantage: '竞争优势',
  financialAnalysis: '财务分析',
  management: '管理层',
  valuation: '估值',
};
const blank: ReportEntry = { content: '', updatedAt: null };

export function ResearchReport({ cik }: { cik: string }) {
  const [attempt, retry] = useState(0);
  const { loading, data, error } = useRead(cik, attempt, fetchResearchReport);
  if (loading) return <Spin />;
  if (error || data?.cik !== cik || (data.report && !data.report.sections))
    return (
      <Alert
        type="error"
        title="研究报告读取失败"
        description={error || '报告所属公司或格式不匹配'}
        action={<Button onClick={() => retry((n) => n + 1)}>重试</Button>}
      />
    );
  const report = data.report;
  return (
    <Space orientation="vertical" size={16} className="full-width">
      {REPORT_SECTIONS.map((section) => (
        <ReportCard
          key={cik + section}
          cik={cik}
          section={section}
          initial={report?.sections[section] ?? blank}
        />
      ))}
      {report?.content && (
        <details>
          <summary style={{ cursor: 'pointer' }}>
            查看 V1 研究报告原文（只读）
          </summary>
          <div className="research-report-text">{report.content}</div>
        </details>
      )}
    </Space>
  );
}

export function ReportCard({
  cik,
  section,
  initial,
}: {
  cik: string;
  section: ReportSection;
  initial: ReportEntry;
}) {
  const { state, dispatch, save } = useReportSection(cik, section, initial);
  const { saved, editing, saving, error, draft } = state;
  const title = titles[section];
  return (
    <Card
      title={title}
      extra={
        !editing && (
          <Button onClick={() => dispatch({ type: 'edit' })}>编辑</Button>
        )
      }
    >
      <Space orientation="vertical" size={12} className="full-width">
        {editing ? (
          <>
            <Input.TextArea
              aria-label={title}
              value={draft}
              onChange={(e) =>
                dispatch({ type: 'change', content: e.target.value })
              }
              disabled={saving}
              autoSize={{ minRows: 4 }}
            />
            {error && (
              <Alert
                type="error"
                title="保存失败，编辑内容已保留"
                description={error}
              />
            )}
            <Space>
              <Button
                type="primary"
                onClick={() => void save()}
                loading={saving}
              >
                保存
              </Button>
              {saved.content && (
                <Button
                  disabled={saving}
                  onClick={() => dispatch({ type: 'cancel' })}
                >
                  取消
                </Button>
              )}
            </Space>
          </>
        ) : (
          <div className="research-report-text">{saved.content}</div>
        )}
        {saved.updatedAt && (
          <Typography.Text type="secondary">
            最后修改：{new Date(saved.updatedAt).toLocaleString('zh-CN')}
          </Typography.Text>
        )}
      </Space>
    </Card>
  );
}
