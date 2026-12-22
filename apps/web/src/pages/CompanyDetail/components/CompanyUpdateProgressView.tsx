import { Alert, Space, Typography } from 'antd';
import type { CompanyUpdateState } from '@company-research/shared';
export function CompanyUpdateProgressView({
  update,
  updating,
}: {
  update: CompanyUpdateState | null;
  updating: boolean;
}) {
  if (!update?.progress || (!updating && update.status === 'READY'))
    return null;
  return (
    <Alert
      type={updating ? 'info' : 'warning'}
      title={
        updating
          ? '正在更新，继续展示已保存的数据'
          : '更新未全部完成，已有有效数据保留'
      }
      description={
        update?.progress && (
          <Space wrap>
            {update.progress.research && (
              <Typography.Text>
                研究任务：已完成{' '}
                {
                  update.progress.research.filter((j) =>
                    ['SUCCESS', 'REUSED', 'SKIPPED'].includes(j.status),
                  ).length
                }{' '}
                / {update.progress.research.length}，待生成{' '}
                {
                  update.progress.research.filter((j) =>
                    ['PENDING', 'RUNNING'].includes(j.status),
                  ).length
                }
                ，待处理{' '}
                {
                  update.progress.research.filter((j) =>
                    ['BLOCKED', 'FAILED'].includes(j.status),
                  ).length
                }
              </Typography.Text>
            )}

            {(
              [
                'financials',
                'proxy',
                'filing',
                'business',
                'management',
              ] as const
            )
              .map((stage) => [stage, update.progress!.stages[stage]] as const)
              .map(
                ([stage, result]) =>
                  result && (
                    <Typography.Text key={stage}>
                      {
                        (
                          {
                            financials: '财务数据',
                            proxy: '代理声明',
                            filing: '检查申报及研究缓存',
                            business: '收入原表及财报补充',
                            management: '生成缺失研究',
                          } as Record<string, string>
                        )[stage]
                      }
                      ：
                      {
                        (
                          {
                            PENDING: '等待',
                            RUNNING: '更新中',
                            SUCCESS: '成功',
                            FAILED: '失败',
                            SKIPPED: '跳过',
                          } as Record<string, string>
                        )[result.status]
                      }
                      {result.error ? `（${result.error}）` : ''}
                    </Typography.Text>
                  ),
              )}
          </Space>
        )
      }
    />
  );
}
