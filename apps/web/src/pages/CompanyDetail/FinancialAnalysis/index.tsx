import { Card, Space } from 'antd';
import type { CompanyDetail } from '@company-research/shared';
import type { AnnualResource } from '../hooks/useAnnualResearch.js';
import { completeYears } from '../utils/financial-analysis.js';
import { Growth } from './Growth/index.js';
import { Profitability } from './Profitability/index.js';
import { FinancialHealthSection } from './FinancialHealth/index.js';
import { RiskAnalysis } from './RiskAnalysis/index.js';
import { PersonalReflection } from './PersonalReflection.js';

export function FinancialAnalysis({
  detail,
  revision,
  annual,
}: {
  detail: CompanyDetail;
  revision: number;
  annual: AnnualResource;
}) {
  const rows = completeYears(detail).filter((r) => r.currency === 'USD');
  const latest = rows[0];
  const research = { latest, cik: detail.cik, annual };
  return (
    <Space orientation="vertical" size={24} className="full-width">
      <Growth rows={rows} revision={revision} {...research} />
      <Profitability rows={rows} />
      <Card title="财务健康" extra={latest && 'FY' + latest.fiscalYear}>
        <Space orientation="vertical" size={24} className="full-width">
          <FinancialHealthSection rows={rows} latest={latest} mode="annual" />
        </Space>
      </Card>
      <RiskAnalysis {...research} />
      <PersonalReflection />
    </Space>
  );
}
