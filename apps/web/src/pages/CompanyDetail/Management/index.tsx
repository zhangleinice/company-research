import { useRead } from '../hooks/useAnnualResearch.js';
import { fetchProxyStatement } from '../../../services/api.js';
import { CompensationAlignment } from './CompensationAlignment/index.js';
import { IntegrityGovernance } from './IntegrityGovernance/index.js';
import { Tabs } from 'antd';
import type { CompanyDetail } from '@company-research/shared';
import type { CachedResearch } from '../hooks/useCachedResearch.js';
import { CapitalAllocationContent } from './CapitalAllocationContent.js';
export function ManagementAnalysis({
  detail,
  research,
  updating = false,
  cik,
  revision = 0,
}: {
  detail: Pick<CompanyDetail, 'annual'>;
  research?: CachedResearch;
  updating?: boolean;
  cik?: string;
  revision?: number;
}) {
  const proxy = useRead(cik, revision, fetchProxyStatement);
  return (
    <Tabs
      defaultActiveKey="alignment"
      destroyOnHidden={false}
      items={[
        {
          key: 'alignment',
          label: '薪酬与利益一致性',
          children: <CompensationAlignment {...proxy} />,
        },
        {
          key: 'capital',
          label: '资本配置',
          children: (
            <CapitalAllocationContent
              detail={detail}
              research={research}
              updating={updating}
            />
          ),
        },
        {
          key: 'integrity',
          label: '诚信与公司治理',
          children: <IntegrityGovernance data={proxy.data} />,
        },
      ]}
    />
  );
}
