import { Empty, Typography } from 'antd';
import type {
  AnnualResearchRecord,
  FinancialPeriod,
} from '@company-research/shared';
import type { AnnualResource } from '../hooks/useAnnualResearch.js';
import { LoadingState, SecLink, Status } from '../components/FilingResearch.js';
export type AnnualProps = {
  annual: AnnualResource;
  cik: string;
  latest?: FinancialPeriod;
};
export function AnnualBlock({
  annual,
  cik,
  latest,
  name,
  children,
}: AnnualProps & {
  name: 'performance' | 'risks';
  children: (r: AnnualResearchRecord) => React.ReactNode;
}) {
  const a = annual.data,
    r = a?.record;
  if (annual.loading || annual.error) return <LoadingState {...annual} />;
  if (!r)
    return <Status status={a?.status ?? 'NOT_GENERATED'} error={a?.error} />;
  const id = r.identity;
  if (
    id.cik !== cik ||
    id.formType !== '10-K' ||
    !id.accessionNumber ||
    !latest ||
    id.reportDate !== latest.periodEnd
  )
    return (
      <Status
        status="STALE"
        error="无法确认与最新完整财年一致，暂不展示年度摘要。"
      />
    );
  const block = r.blocks[name];
  return (
    <>
      <Typography.Paragraph type="secondary">
        FY{latest.fiscalYear} · 10-K{' '}
        {name === 'performance' ? 'Item 7' : 'Item 1A'} · 截至 {id.reportDate} ·
        申报日 {id.filingDate} · <SecLink url={id.sourceUrl} />
      </Typography.Paragraph>
      {block.status === 'VALID' && block.data ? (
        <>
          {r.status === 'PARTIAL' && <Status status="PARTIAL" />}
          {children(r)}
        </>
      ) : (
        <Status
          status={block.status === 'INVALID' ? 'FAILED' : 'MISSING'}
          error={block.errors.join('；')}
        />
      )}
    </>
  );
}
export function EmptyDisclosure() {
  return <Empty description="该章节未提取到明确内容，请参考财报原文" />;
}
