import { CompetitiveAdvantage } from '../CompetitiveAdvantage/index.js';
import { useEnterpriseQuality } from '../hooks/useEnterpriseQuality.js';
import { ResearchReport } from '../ResearchReport/index.js';
import { useState } from 'react';
import { IntrinsicValuation } from '../Valuation/index.js';
import { useCachedResearch } from '../hooks/useCachedResearch.js';
import { ResearchCard } from '../BusinessModel/index.js';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Space,
  Popconfirm,
  Tabs,
} from 'antd';
import type { CompanyDetail } from '@company-research/shared';
import { FinancialAnalysis } from '../FinancialAnalysis/index.js';
import { useAnnualResearch } from '../hooks/useAnnualResearch.js';
import { InvestorRelationsLink } from './InvestorRelationsLink.js';
import { ManagementAnalysis } from '../Management/index.js';

export function CompanyResearchSections({
  detail,
  investorWebsite = null,
  saving,
  onFavorite,
  onUpdate,
  updating = false,
  revision = 0,
}: {
  detail: CompanyDetail;
  investorWebsite?: string | null;
  saving: boolean;
  onFavorite: () => void;
  onReload: () => void;
  onUpdate?: () => void;
  updating?: boolean;
  revision?: number;
}) {
  const [activeTab, setActiveTab] = useState('business');
  const [qualityRequested, setQualityRequested] = useState(false);
  const [annualRequested, setAnnualRequested] = useState(false);
  const annual = useAnnualResearch(
    annualRequested ? detail.cik : undefined,
    revision,
  );
  const quality = useEnterpriseQuality(
    detail.ticker,
    detail.cik,
    revision,
    qualityRequested,
  );
  const managementResearch = useCachedResearch(
    detail.cik,
    'management',
    revision,
  );
  return (
    <Space orientation="vertical" size={24} className="full-width">
      <Card
        title="公司基本信息"
        extra={
          <Space>
            <Button loading={saving} onClick={onFavorite}>
              {detail.isFavorite ? '取消收藏' : '收藏公司'}
            </Button>
            <Popconfirm
              title="更新数据"
              description="将更新SEC财务及申报数据，复用有效研究，仅生成缺失研究，可能产生AI费用。失败或待核准任务不会自动重试。是否继续？"
              onConfirm={onUpdate}
              disabled={updating}
            >
              <Button type="primary" loading={updating} disabled={updating}>
                更新数据
              </Button>
            </Popconfirm>
          </Space>
        }
      >
        <Descriptions
          column={{ xs: 1, sm: 2, lg: 3 }}
          items={[
            {
              key: 'name',
              label: '公司名称',
              children: detail.name ?? detail.ticker,
            },
            { key: 'ticker', label: 'Ticker', children: detail.ticker },
            { key: 'cik', label: 'CIK', children: detail.cik },
            {
              key: 'industry',
              label: '行业',
              children: detail.industry ?? '—',
            },
            {
              key: 'investorWebsite',
              label: '投资者关系',
              children: <InvestorRelationsLink url={investorWebsite} />,
            },
            {
              key: 'updated',
              label: '财务数据更新时间',
              children: detail.lastFetchedAt
                ? new Date(detail.lastFetchedAt).toLocaleString('zh-CN')
                : '—',
            },
          ]}
        />
        {detail.financialStatus === 'FETCHING' && (
          <Alert
            type="info"
            title="该公司数据正在获取中"
            description="另一个请求正在获取数据，请稍后重新加载。"
          />
        )}
      </Card>
      <Tabs
        activeKey={activeTab}
        onChange={(key) => {
          if (key === 'financial-analysis') setAnnualRequested(true);
          if (key === 'competitive-advantage') setQualityRequested(true);
          setActiveTab(key);
        }}
        destroyOnHidden={false}
        items={[
          {
            key: 'business',
            label: '商业模式',
            children: (
              <ResearchCard
                cik={detail.cik}
                kind="business"
                revision={revision}
                updating={updating}
              />
            ),
          },
          {
            key: 'competitive-advantage',
            label: '竞争优势',
            children: (
              <CompetitiveAdvantage detail={detail} quality={quality} />
            ),
          },
          {
            key: 'financial-analysis',
            label: '财务分析',
            children: (
              <FinancialAnalysis
                key={detail.cik}
                detail={detail}
                annual={annual}
                revision={revision}
              />
            ),
          },
          {
            key: 'management',
            label: '管理层',
            children: (
              <ManagementAnalysis
                key={detail.cik}
                cik={detail.cik}
                revision={revision}
                detail={detail}
                research={managementResearch}
                updating={updating}
              />
            ),
          },
          {
            key: 'intrinsic',
            label: '内在价值',
            children: (
              <IntrinsicValuation
                key={detail.cik}
                ticker={detail.ticker}
                revision={revision}
              />
            ),
          },
          {
            key: 'research-report',
            label: '研究报告',
            children: <ResearchReport cik={detail.cik} />,
          },
        ]}
      />
    </Space>
  );
}
