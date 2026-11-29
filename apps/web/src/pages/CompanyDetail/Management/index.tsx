import { useState } from 'react';
import { Tabs } from 'antd';
import type { CompanyDetail } from '@company-research/shared';
import type { CachedResearch } from '../hooks/useCachedResearch.js';
import { CapitalAllocationContent } from './CapitalAllocationContent.js';
import { useFilingResearch } from './hooks/useFilingResearch.js';
import { OperatingAnalysis } from './OperatingAnalysis/index.js';
import { Risks } from './Risks/index.js';
import { MaterialEvents } from './MaterialEvents/index.js';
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
  const [active, setActive] = useState('capital');
  const data = useFilingResearch(cik, revision);
  return (
    <Tabs
      activeKey={active}
      onChange={setActive}
      destroyOnHidden={false}
      items={[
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
          key: 'operating',
          label: '经营分析',
          children: <OperatingAnalysis data={data} />,
        },
        { key: 'risks', label: '风险分析', children: <Risks data={data} /> },
        {
          key: 'events',
          label: '重大事项',
          children: <MaterialEvents data={data.events} />,
        },
      ]}
    />
  );
}
