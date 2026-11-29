import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Space,
  Spin,
  Typography,
} from 'antd';
import { ReportMarkdown } from './components/ReportMarkdown.js';
import { useResearchReport } from './hooks/useResearchReport.js';

export function ResearchReport({ cik }: { cik: string }) {
  return <ResearchReportSession key={cik} cik={cik} />;
}

function ResearchReportSession({ cik }: { cik: string }) {
  const { state, edit, change, cancel, save, retry } = useResearchReport(cik);
  return (
    <Card
      title="研究报告"
      extra={
        !state.loading &&
        !state.editing &&
        !state.error && <Button onClick={edit}>编辑</Button>
      }
    >
      <Space orientation="vertical" size={16} className="full-width">
        {state.report && (
          <Typography.Text type="secondary">
            最后修改：{new Date(state.report.updatedAt).toLocaleString('zh-CN')}
          </Typography.Text>
        )}
        {state.error && (
          <Alert
            type="error"
            title={
              state.editing ? '保存失败，编辑内容已保留' : '研究报告读取失败'
            }
            description={state.error}
            action={!state.editing && <Button onClick={retry}>重试</Button>}
          />
        )}
        {state.loading ? (
          <Spin />
        ) : state.editing ? (
          <>
            <Input.TextArea
              aria-label="研究报告Markdown正文"
              value={state.draft}
              onChange={(event) => change(event.target.value)}
              autoSize={{ minRows: 16 }}
              disabled={state.saving}
              placeholder="使用Markdown自由记录你的企业研究与投资判断"
            />
            <Space>
              <Button
                type="primary"
                onClick={() => void save()}
                loading={state.saving}
              >
                保存
              </Button>
              <Button onClick={cancel} disabled={state.saving}>
                取消
              </Button>
            </Space>
          </>
        ) : (
          !state.error &&
          (state.report?.content.trim() ? (
            <ReportMarkdown content={state.report.content} />
          ) : (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={state.report ? '报告内容为空' : '尚未创建研究报告'}
            >
              <Button type="primary" onClick={edit}>
                编写报告
              </Button>
            </Empty>
          ))
        )}
      </Space>
    </Card>
  );
}
