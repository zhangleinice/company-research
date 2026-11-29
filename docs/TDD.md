# V1 技术设计文档（TDD）

本文以当前仓库的实际实现为基准，与 [PRD](PRD.md) 共同构成 V1 核心设计文档。PRD 规定产品行为、指标定义与估值政策；本文说明系统如何获取、核准、计算、保存和展示这些数据。代码定位链接用于追溯，不表示相关模块的所有能力都已接入正式页面。

## 1. 系统概述与设计边界

### 1.1 技术栈与部署单元

| 单元 | 当前技术 | 职责 |
|---|---|---|
| Web | React 19、TypeScript、Vite 6、React Router 7、Ant Design 6、Ant Design Charts 2 | 路由、研究页面、图表、参数交互和共享引擎的本地估值预览 |
| API | Node.js ≥22.12、NestJS 11、TypeScript | 外部数据访问、SEC解析、财务归一化、核准、持久化和AI任务 |
| Shared | 无框架依赖的TypeScript包 | API契约、财务与估值计算函数、版本及数据状态 |
| 数据库 | PostgreSQL、Prisma 6.19 | 公司、年度／季度财务、独立估值缓存、收入原表、AI研究和保留的个人研究记录 |
| 外部数据 | SEC、Damodaran、FMP；配置的OpenAI-compatible模型服务 | 财务事实、行业参数、并购记录及限定章节的文本提取 |

采用 npm workspaces，只有根 `package-lock.json`。Web 与 API 分别构建、分别部署，共享包必须先构建。浏览器通过同源 `/api` 访问后端，不直接访问 SEC、FMP 或模型服务。

### 1.2 不可混淆的边界

- **目录与财务采集分离**：公司列表、搜索、收藏只读完整公司目录与数据库；禁止触发 CompanyFacts 获取或全市场财务预取。
- **公司身份与别名分离**：以10位CIK作为持久身份，Ticker用于路由和检索；同CIK别名共享财务记录及收藏状态。
- **事实与研究假设分离**：SEC原始值、核准输入、系统估值默认值、用户覆盖值与计算结果分别保存于相应数据结构中。
- **财务计算与AI分离**：金额和指标由确定性程序取得与计算。AI只解释提供的财报文本，不能产生财务基准或替代缺失值。
- **共享计算与数据访问分离**：Shared不得引入NestJS、Prisma、网络访问或凭据。Web调用共享估值函数不等于在前端重新实现SEC归一化。
- **缺失与零分离**：`null`、未核准、不适用、异常、真实零有不同含义；不以显示数字为目的放宽核准。

### 1.3 总体运行架构

```mermaid
flowchart TD
  U["浏览器：公司研究页面"] --> API["NestJS API"]
  U --> PURE["Shared：本地估值预览"]
  API --> DB[("PostgreSQL")]
  API --> SEC["SEC：目录、事实、申报文件"]
  API --> AI["限定章节的AI提取"]
  API --> FMP["FMP并购记录"]
  API --> FILE["SEC原文缓存／历史补充文件"]
  PURE --> INDUSTRY["随Web构建发布的行业JSON"]
  UPDATE["显式行业更新脚本"] --> INDUSTRY
```

此图为运行依赖，不是完整请求时序。行业脚本访问Damodaran；AI请求由API发出。未引入Redis、独立队列服务、微服务或专门的前端状态管理框架。

## 2. 总体系统数据逻辑

下面整合原总体系统数据逻辑图，保留两条主线和辅助来源；不展开计算公式与逐字段依赖。

```mermaid
flowchart TD
  ROOT["公司研究系统"]
  subgraph FIN["财务指标系统"]
    direction TB
    F["确定性获取与处理"]
    F --> CF["CompanyFacts API"]
    F --> DOC["10-K／10-Q原始财报<br/>Inline XBRL与附注"]
    F --> SUP["已有申报现金流补充"]
    CF --> IS["利润表"]
    CF --> BS["资产负债表"]
    CF --> CS["现金流量表"]
    DOC --> TABLE["财务原表"]
    DOC --> NOTE["附注补充"]
    SUP --> CS
    IS --> IF["收入／毛利／营业利润<br/>净利润／税费／利息<br/>EPS／平均股数"]
    BS --> BF["现金／投资／资产负债<br/>权益／债务／租赁／股数"]
    CS --> CFF["OCF／CapEx／分红／回购<br/>投融资／营运资金变动"]
    TABLE --> TF["收入动态行项目<br/>金额／期间／维度"]
    NOTE --> NF["债务／租赁范围<br/>完整D&A／估值补充"]
    IF --> OUT["标准化财务数据／衍生指标<br/>财务分析／资本配置／估值"]
    BF --> OUT
    CFF --> OUT
    TF --> OUT
    NF --> OUT
  end
  subgraph RES["AI信息提取系统"]
    direction TB
    A["按申报结构化总结"] --> K["10-K：Item 1／1A／7"]
    A --> Q["10-Q：Part I Item 2<br/>Part II Item 1A"]
    A --> E["相关8-K：Item正文<br/>必要附件补充"]
    K --> AN["商业模式／资本配置<br/>经营表现／展望／年度风险"]
    Q --> QU["季度经营表现／展望更新<br/>季度风险披露"]
    E --> EV["重大事项／金额／日期／状态"]
    AN --> R["基础JSON检查及存储<br/>业务块独立展示"]
    QU --> R
    EV --> R
  end
  ROOT --> F
  ROOT --> A
  subgraph AUX["独立辅助来源"]
    X["SEC目录／Submissions<br/>公司身份与申报定位<br/>Damodaran：PE／WACC／Ke<br/>FMP：并购记录"]
  end
  OUT ~~~ X
  R ~~~ X
  classDef fin fill:#edf4fc,stroke:#7b9bbd,color:#20364a;
  classDef ai fill:#eef6ef,stroke:#82a487,color:#24432b;
  class F,CF,DOC,SUP,IS,BS,CS,TABLE,NOTE,IF,BF,CFF,TF,NF,OUT fin;
  class A,K,Q,E,AN,QU,EV,R ai;
  style FIN fill:#f8fbff,stroke:#9db4cd
  style RES fill:#f8fcf8,stroke:#a5bea9
  style AUX fill:#fafafa,stroke:#c5cbd1
```

**范围说明：** 财务指标由确定性代码处理，AI仅总结实际输入的申报正文。10-K不默认输入整份年报或Item 8；10-Q保留Part身份；8-K主文优先，必要时补充直接相关附件。旧Management & Risks聚合能力保留作兼容，不作为正式视图。FMP并购线索与8-K重大事项属于独立来源。部分基础读取器接受20-F／40-F事实，不代表这些文件已有完整AI研究。财务补充字段不承诺每家公司完整覆盖。

## 3. 代码组织与模块职责

```text
apps/web/src/
  App.tsx、main.tsx              路由和应用启动
  layouts/AppLayout/            全局导航与布局
  components/CompanyList/       公司列表／收藏共用实现
  pages/
    CompanyList/、Favorites/、MergerArbitrage/
    CompanyDetail/
      index.tsx                 详情数据、期间及更新状态
      components/               研究卡片、页面组合、公共财务图表
      hooks/                    已保存AI研究读取
      utils/                    详情公共财务展示工具
      ResearchReport/           个人报告、Markdown渲染和编辑状态
      BusinessModel/
      EnterpriseQuality/        公共期间和数据组织
        Growth/、Profitability/、CashFlow/、FinancialHealth/
        components/、hooks/、types.ts
      Management/               各模块组合
        CapitalAllocation/、Dividends/、Buybacks/
        Reinvestment/、Acquisitions/、DebtFinancing/
        OperatingAnalysis/、Risks/、MaterialEvents/
        components/、hooks/、utils/、types.ts
      Valuation/
        DCF/、MultipleValuation/
        components/             共用安全边际
        utils/                  共用格式化
  services/api.ts               浏览器API客户端
  data/                         行业WACC／Ke与PE JSON
  styles/                       全局样式
  utils/                        全局路由工具
apps/api/
  src/modules/
    sec/                        SEC HTTP、目录与有限申报补充
    company/                    列表、收藏、详情和常规财务获取
    financials/                 归一化、来源与确定性财务处理
    valuation/                  TTM／年度估值输入、质量接口及保留的OE后台
    revenue/                    原始收入表确定性解析
    ai-research/                申报研究、基础JSON检查及增量任务
    research-reports/           本地公司报告读取与Upsert
    mergers/                    FMP导入与只读分页
    prisma/                     数据访问基础设施
  prisma/schema.prisma、migrations/
  tests/                        Jest、离线事实与申报夹具
packages/shared/src/            契约及纯计算模块
scripts/
  maintenance/、audit/、repair/、history/
```

页面入口组织子模块；专属组件／工具留在业务目录，跨模块图表放在CompanyDetail共同父级。公司列表与收藏复用同一个列表，不复制采集或分页逻辑。Shared提供普通指标契约、ROIC、资本配置、DCF、股权桥接、PE／PEG和安全边际等独立模块。

当前保留的旧类型、后台研究与Detailed Forecast／CAPM能力不应仅因存在导出就描述为已接入页面。旧批量摘要服务和ZIP读取器已退役，`sync-sec.ts`只保留禁用提示。

## 4. 数据源、获取与归一化

### 4.1 外部来源与获取边界

| 来源 | 实际用途 | 主要入口及限制 |
|---|---|---|
| SEC `files/company_tickers.json` | 全量基础目录、Ticker→CIK | 内存24小时缓存；列表不获取CompanyFacts |
| SEC `submissions/CIK{cik}.json` | 申报定位、SIC、公司资料及网址 | Profile内存1小时，最多500项；原始Submissions统一经过SecFilingsService，进程／磁盘短时复用60秒 |
| SEC `api/xbrl/companyfacts/CIK{cik}.json` | 标准XBRL事实 | 单公司详情首次采集／显式刷新；原始响应不是通用持久文件缓存 |
| SEC `Archives/edgar/data/...` | 原始10-K／10-Q、Inline XBRL及附注 | 原始HTML统一按申报身份和SHA-256压缩保存；债务／D&A补充仍最多3份10-K和1份10-Q，不下载全历史 |
| 已有申报的离线派生数据 | 年度投资、融资现金流与资本配置主表 | 正常刷新解析统一原文并存年度sources，旧本地文件兼容；缺失不补零 |
| Damodaran美国行业Excel | Cost of Capital、Cost of Equity、盈利企业整体Trailing PE | 显式更新脚本写入本地JSON，页面不实时联网获取 |
| FMP latest mergers | 并购候选记录及SEC链接 | 首次导入最多5条，数据库持久化，统一UNVERIFIED |

`SecClient`将请求串行排队，派发间隔至少210ms，待处理上限100。普通超时默认15秒；HTML最多20MB，禁止重定向。429进入至少60秒冷却，403、超时、无效JSON和网络异常分别转为安全错误，不自动循环重试。该限速为**单进程**规则，不是集群共享限速。

### 4.2 期间模型

事实选择依据实际 `start/end/filed/accn/form/unit`，不能把比较披露中的`fy`当成事实所属年份。完整年度识别使用年度申报与约330—400天期间，独立季度约60—110天；实际财年和53周差异由日期规则处理，不假定自然年。

1. 流量优先使用直接披露的同期间事实；Q2／Q3在满足期间、标签、范围及申报一致性时用累计端点差分。
2. Q4允许全年减前三季度累计流量；**EPS、基本／稀释加权平均股数不进行累计差分**。独立Q4股数缺失时保持缺失。
3. 资产负债表只取对应报告日快照。重述比较事实允许参与选择，但核准组合输入优先使用同申报、可勾稽快照，不能任意跨accession拼接。
4. TTM采用完整财年，或完整财年＋本年累计−上年可比累计；保留每一条计算腿的来源和权重，不把累计直接当单季度。
5. 普通详情返回最近10年／10季度。ROIC的期初数据以`roicBeginningCapital`嵌入来源，可在10个展示期间之外保留第11个端点，无须为期初虚构损益记录。
6. TTM稀释EPS走独立验证：使用连续、可比的独立季度EPS与拆股信息，不直接将累计EPS相减。不能可靠形成TTM时，由前端默认策略选择最新完整财年。

### 4.3 字段映射与来源契约

以下是主要映射，标签优先级与经济范围以相应处理器为准；同组候选不代表全部相加。

| 财务范围 | 典型标准概念 | 处理策略 |
|---|---|---|
| 营收／营业利润 | RevenueFromContractWithCustomerExcludingAssessedTax、Revenues、OperatingIncomeLoss | 营收候选按顺序选择；不合计重叠营收标签 |
| 净利润／EPS | NetIncomeLoss、ProfitLoss、EarningsPerShareDiluted | 保留归属范围与期间，不能将归母利润等同合并现金流 |
| 税费／税前利润／利息 | IncomeTaxExpenseBenefit、适用Pretax Income概念、Interest Expense候选 | 利息费用、净利息和现金付息不能互替；异常有效税率不截断 |
| 现金／投资 | CashAndCashEquivalentsAtCarryingValue、MarketableSecuritiesCurrent、ShortTermInvestments及经核准候选 | 现金投资组合不能直接与分项重复相加；未分类证券单独保留 |
| 债务／租赁 | DebtCurrent、LongTermDebtNoncurrent、商业票据、OtherShortTermBorrowings、债务租赁组合及FinanceLeaseLiability系列 | 汇总与分项勾稽，票面本金不直接替代账面债务 |
| 现金流 | NetCashProvidedByUsedInOperatingActivities、PaymentsToAcquirePropertyPlantAndEquipment、回购及股息支付 | CapEx为现金PP&E口径；付款优先普通股专属标签，混合披露标注范围 |
| D&A | DepreciationDepletionAndAmortization、DepreciationAndAmortization；Depreciation＋AmortizationOfIntangibleAssets | 合计优先，分项须范围完整且不重叠；不采用含Other的混合值 |
| 特殊索偿 | LossContingencyAccrualCarryingValueCurrent、AccruedIncomeTaxesNoncurrent | 同日同申报、已识别符合范围的小计；UnrecognizedTaxBenefits不重复加入 |

来源信息包含原始concept、unit、start/end、accn、filed、form、原值与SEC链接；计算字段增加method、输入items、policyVersion及原因。不同契约的状态字段并未统一为单一枚举：例如资本输入为`VERIFIED/REVIEW_REQUIRED`，资本配置勾稽为`MATCHED/INCOMPLETE/CONFLICT`，ROIC另有逐项issue。

**单位约定：** 普通数据库金额保存原始美元量级，股数保存股数；金额列为`Decimal(32,8)`。API／Shared纯函数主要使用JavaScript `number`，不会获得任意精度十进制能力。估值输入、金额与股数必须按契约同步换算（展示通常为百万美元、百万股；EPS和每股价值为美元）；百分比字段需区分百分数与小数比例。显示格式化不得反馈到计算输入。

### 4.4 资产负债表核准

`balance-sheet-inputs` version 2独立记录合并权益、现金、核准流动金融投资、未分类投资、融资债务、融资租赁、债务组成及包含关系。

- 普通财务健康`totalDebt`保留已有政策：排除可明确识别的融资租赁；`Net Debt = totalDebt − cash`，不扣流动金融投资。
- ROIC／DCF使用核准`financingDebt`，包含融资租赁。不能用旧`totalDebt`替代未核准的融资债务。
- 完整汇总披露可核准覆盖范围，不要求所有可能分项同时出现；有分项则检查合计和重复覆盖。其他短期借款、商业票据、一年内到期债务与长期债务按实际范围纳入。
- `consolidatedEquity`包含少数股东权益，不能简单用归母权益替代；合并标签与分项须检查包含关系。
- 流动金融投资只能采用核准口径。待售处置组、重叠投资标签或债务完整性无法确定时保留原因，不补零。
- 债务附注补充读取实际表格／Inline事实及范围关系，不采用公司名称或固定金额兜底；复杂布局仍可能不支持。

### 4.5 D&A、ΔNWC与其他研究输入

**D&A**：与OCF计算腿匹配公司、期间、accession、申报日、表单与单位。完整合计优先；缺少合计时只允许核准完整且不重叠的折旧与摊销分项。附注舍入金额可以作为近似来源；仅PP&E折旧及`Depreciation, Amortization and Other`不能作为完整D&A。组件或任一TTM腿缺失则不拼出完整结果。

**经营营运资金变化**：`operating-working-capital.ts`按标签配置现金影响方向和可纳入范围。应收／存货增加作为现金流出，应付／递延收入增加作为现金流入。已识别现金影响取负后，加上对应收入变化×2%的必要经营现金增量，允许增量为负。所得税、有息债务、融资租赁、资本支出应付款、投资及单独估值索偿不机械纳入。混合项保留原金额、排除原因和覆盖状态；部分小计不能标为完整ΔNWC。

**其他重大索偿**：同报告日与申报范围读取已确认诉讼和非流动应计所得税等候选；在范围符合时形成调整后账面价值小计。不把未确认税收利益及其组成再次加入，不机械汇总所有候选，不将缺少养老金数据当零。默认小计不是完整经济索偿总额；冲突继续阻止适用计算。

**ROIC**：年度和季度分别由已保存的损益输入与version 2资本快照计算。最新TTM独立缓存不能替代历史年度输入。期初严格匹配报告起始日前一天；版本不符、未核准债务或异常税率逐期返回缺失。普通亏损允许负ROIC，非正投入资本与金融企业不计算；完整公式见PRD。

## 5. 持久化、缓存与一致性

### 5.1 数据关系

```mermaid
erDiagram
  COMPANY ||--o{ ANNUAL_FINANCIAL : "CIK"
  COMPANY ||--o{ QUARTERLY_FINANCIAL : "CIK"
  COMPANY ||--o| REVENUE_CACHE : "CIK"
  COMPANY ||--o{ AI_FILING : "CIK"
  COMPANY ||--o{ AI_SUMMARY : "CIK"
  COMPANY ||--o{ AI_TASK : "CIK"
  COMPANY ||--o{ OWNER_ESTIMATE : "CIK与期间"
  COMPANY ||--o| RESEARCH_REPORT : "companyId"
  RESEARCH_REPORT {
    string id PK
    string companyId UK
    text content
    datetime createdAt
    datetime updatedAt
  }
  COMPANY {
    string cik UK
    string ticker
    boolean isFavorite
    string financialStatus
  }
  ANNUAL_FINANCIAL {
    string companyCik
    date periodEnd
    json sources
  }
  QUARTERLY_FINANCIAL {
    string companyCik
    date periodEnd
    json sources
  }
  VALUATION_CACHE {
    string cik PK
    json data
  }
  MERGER_DEAL {
    string id PK
    string status
  }
  MERGER_IMPORT {
    string id PK
    datetime checkedAt
  }
```

图中`ValuationCache`以CIK逻辑关联公司，**Schema没有声明Company外键关系**；MergerDeal也不强制建立公司关联。AI数据、收入缓存及个人记录与Company有受限删除外键。ER图省略金额列和其他属性，完整结构以 [Prisma Schema](../apps/api/prisma/schema.prisma) 为准。

| 表／持久化对象 | 唯一键与核心内容 | 生命周期 |
|---|---|---|
| companies | 唯一CIK；Ticker、收藏、采集状态／token／时间 | 取消收藏只改标记，不删除数据 |
| annual_financials／quarterly_financials | 各自唯一`companyCik + periodEnd`；期间、金额、比率和sources JSON | 两表分离；采集按期间upsert，不全表重建 |
| valuation_cache | CIK主键，完整估值基准JSON | 正常财务刷新共用SEC批次重建；保留独立刷新入口 |
| revenue_breakdown_cache | 公司CIK主键；原表groups、parserVersion、状态与lease | READY／EMPTY都可缓存；失败不覆盖有效旧表 |
| ai_filings | `companyCik + accessionNumber + parserVersion` | 保存解析后的章节，不是全量申报HTML仓库 |
| ai_summaries | `companyCik + accessionNumber + section + promptVersion` | 新版本与旧成功记录可并存；模型字段不是唯一键的一部分 |
| ai_tasks | 任务ID主键，section／token／lease／progress | 更新任务、分Item任务和checkpoint状态 |
| merger_deals／merger_imports | 确定性hash ID／导入标记ID | 初次成功空结果也写导入标记；无自动完整历史同步 |
| research_reports | 唯一companyId外键指向companies.id；Markdown正文、createdAt、updatedAt | 独立于财务／AI缓存；每公司一份，允许空正文，Upsert覆盖 |
| owner_earnings_estimates | `companyCik + periodEnd`；用户假设JSON及时间 | 前端已退役，后台和记录保留，财务刷新不覆盖 |

### 5.2 缓存层级与读取副作用

| 层级 | 当前载体 | 读取行为及注意事项 |
|---|---|---|
| SEC公司目录／profile | API进程内Map与in-flight Promise | 到期请求对应SEC基础接口；不是全量财务缓存 |
| 普通财务 | PostgreSQL年度／季度表 | 成功记录优先复用；没有自动按天过期刷新 |
| 独立估值基准 | valuation_cache.data | GET存在即复用；首次缺失GET可获取SEC并写库 |
| 企业质量 | 年度／季度sources及估值缓存的适用旧字段 | quality只读数据库；ROIC从年度／季度源读取，旧版本保持缺失 |
| 收入明细 | PostgreSQL；原始HTML复用统一文件缓存 | GET首次可获取年报；checkedAt已有时不自动重新采集 |
| 年度资本配置补充 | `apps/api/data/capital-allocation/{CIK}.json` | 读取本地文件，无网络；不存在或版本不符即部分缺失 |
| AI摘要 | PostgreSQL已成功总结 | GET只读，不触发付费生成 |
| 行业数据 | Web `src/data/industry-*.json` | 需更新脚本后重新构建Web，不是运行时行情接口 |
| 原始SEC申报 | `apps/api/data/sec-filings/{CIK}/{accession}/{primaryDocument}/` | SHA-256命名的`.html.gz`原文和`current.json`身份指针；缺失才获取，显式revalidate可复核原文 |
| Submissions及发现清单 | 同一CIK目录下`submissions.json.gz`、`discovery.json` | 索引60秒复用；发现清单是诊断快照，不代替新索引检查 |
| 离线历史资料 | fixtures、操作者指定目录或`/tmp` | 测试／审计输入，不作为运行时原文缓存兜底 |

**当前刷新边界：** FULL同时更新普通财务表、现有valuation_cache及最新完整财年的可解析资本配置补充。旧离线文件不重写，缺失字段与历史覆盖不足不自动补齐。`simple-inputs`／`multiple-inputs`不采集CompanyFacts，但公司解析或profile缓存未命中时仍可能访问SEC目录／Submissions，不能统称“绝无外部请求”。

原文缓存根目录可通过服务端`SEC_FILINGS_DIR`配置（相对路径基于apps/api），默认目录已被Git忽略。生产需可写持久卷；多实例优先共享该目录，否则各实例仍可能重复下载。文件临时写入后原子替换，单进程in-flight合并并发；未引入跨进程下载租约。失败不覆盖成功指针、不删除旧hash文件；同一身份内容视为稳定，不按时间自动重下载。损坏或身份不符的缓存拒绝复用；显式`document(reference, true)`重新获取后检查hash。没有后台清理或原文全量补采任务。磁盘不可写会报告获取失败，不伪装成功缓存。

申报身份统一为CIK、accessionNumber、formType、reportDate、filingDate、primaryDocument和规范SEC URL。正式10-K作为年度基准，选择报告期在其之后的全部正式10-Q，不以申报日期代替报告期、不限定三份；8-K保留Submissions的Item元数据，缺失仍为null。排除修订表单，未来日期不进入当前清单，同编号身份冲突明确诊断。recent索引不足时仅补充必要历史索引页（单次最多10页），不批量下载正文；无法证明窗口完整时标记INCOMPLETE。8-K重大事项的显式后端流程见7.5；正文优先用Inline身份校验，缺少Inline字段时依靠同accession SEC文件索引核实主文档，不能仅凭Form名称确认身份。

解析结果仍写入`AiFiling.sections`，各章节保留段落数组，并附`_filingCache`元数据记录完整身份、原文hash、items-v3及章节边界／状态／段落hash。缓存命中需这些信息一致；旧三Item JSON或仅具有新版标签的行会真实重解析，不能重新贴标签。原始HTML不进入该表，AI结果仍属于AiSummary、执行与租约仍属于AiTask。所有成功摘要保留，不因源缓存变化自动付费重生成；同解析版本的当前解析行可以更新，旧原文hash文件保留。

### 5.3 版本与旧数据策略

| 对象 | 当前版本标识 |
|---|---|
| 合并权益／债务／投资核准输入 | `balanceSheetInputs.version = 2` |
| 年度／季度ROIC政策 | `annual-roic-v1`／`quarterly-roic-v1` |
| 年度／季度ROIC损益输入 | `annual-roic-inputs-v1`／`quarterly-roic-inputs-v1` |
| 期初资本快照 | `roic-capital-snapshot-v1` |
| 完整D&A | `depreciation-amortization-v1` |
| 经营营运资金 | `cashflow-operating-nwc-v1` |
| 简单估值默认政策／股权默认政策 | `simple-valuation-defaults-v2`／`equity-defaults-v3` |
| 资本配置补充 | `capital-allocation-overview-v1` |
| 收入原表／AI章节解析 | `original-rows-v1`／`items-v3` |
| AI业务／Item 7／Item 1A | `business-model-v4`／`item7-management-v3`／`item1a-risks-v1` |
| 管理层组合／保留OE政策 | `management-insights-v4`／`owner-earnings-ocf-v1` |

部分外层JSON仍为`version: 1`，不代表其嵌套核准输入也是旧版；应校验消费字段自己的版本与来源。版本号不是自动迁移机制。读取兼容层不应把缺少的新字段补成有效零值；需要更新的金融数据走显式单公司刷新或受控离线回填，用户研究记录独立保存。

## 6. 核心业务流程与并发控制

### 6.1 公司详情首次采集与重读

```mermaid
sequenceDiagram
  participant W as Web
  participant C as CompanyService
  participant D as PostgreSQL
  participant S as SEC
  W->>C: GET 公司详情
  C->>D: 解析CIK、读取已有财务
  alt 已有成功数据
    D-->>C: 年度／季度与来源
    C-->>W: 返回缓存和派生读取结果
  else 尚未采集或明确刷新
    C->>D: 条件获取5分钟采集租约
    alt 已由其他请求持有
      C-->>W: 当前数据与FETCHING状态
    else 获得租约
      C->>S: 单公司CompanyFacts与有限补充
      S-->>C: 原始事实与申报证据
      C->>C: 期间归一化及确定性核准
      C->>D: 事务核对token、upsert两类期间、标记READY
      C-->>W: 最近10年／10季度
    end
  end
```

- 进程内`pending Map<CIK, Promise>`合并同公司请求；数据库条件更新控制跨进程租约；unique约束保证别名并发不会重复建公司。
- 财务数据与READY状态在同一事务提交，提交前核对token；失败回滚，保留收藏和旧财务行。
- 首次失败为FAILED，可重试；刷新已有成功缓存失败则恢复READY并记录安全错误，不覆盖旧成功数据。超时FETCHING租约可被后续请求重新获取。
- 独立估值首次获取另用PostgreSQL事务级advisory lock按CIK串行化，事务超时60秒；该事务内包含外部请求，部署时需要考虑连接占用，当前并非独立异步估值队列。

### 6.2 显式统一增量更新

```mermaid
flowchart TD
  CLICK["确认现有更新按钮"] --> Q["公司持久任务QUEUED／租约"]
  Q --> S["刷新Submissions"]
  S --> F["同批CompanyFacts／原文补充 → 财务、估值及资本配置"]
  F --> D["使用已刷新申报清单确定研究窗口"]
  D --> C["准备原文，检查研究缓存和既有执行记录"]
  C --> R["有效结果复用；业务跳过不调用AI"]
  C --> N["仅缺失研究顺序调用统一提取"]
  C --> B["失败／部分成功／未知执行／身份冲突：保留待处理"]
  D --> T["复用年度HTML更新收入原表"]
  R --> END["READY／PARTIAL／FAILED与逐申报进度"]
  N --> END
  B --> END
  T --> END
  END --> UI["刷新财务与研究读取结果"]
```

`CompanyUpdateService`保留同公司的`${cik}:update`任务和原有API进程worker。FULL不再调用旧Business／Management强制生成；通过`IncrementalResearchService`计划并执行Annual、Quarterly、Material Events。兼容INITIAL入口仅返回状态，不排队、不调用AI。旧版未执行队列缺少`filing-incremental-v1`标识时拒绝自动执行，需用户显式更新。浏览详情、切Tab及GET都不生成付费研究。

财务阶段通过`SecService.getFinancialInputs`首先刷新Submissions，再获取CompanyFacts；现有债务／D&A补充显式复用这份Submissions，原文统一使用SecFilingsService文件缓存。CompanyService使用本批输入归一化并事务更新普通财务表，同一CompanyFacts／Submissions／补充披露交给原valuationBaseline，使用现有估值锁更新valuation_cache。来源指纹分别写入财务sources.financialInputIdentity和估值inputIdentity。估值失败不覆盖旧缓存或回滚已成功普通财务，通过valuationRefresh返回FAILED、实际asOf及checkedAt，FULL记录阶段失败和PARTIAL，不冒充最新结果。申报发现随后使用刷新后的缓存（plan refresh=false），收入原表及AI研究保持既有增量流程；流程不是跨外部数据和数据库的整体事务。

**增量判定：** 每份申报先复核身份和原文，再调用既有只读研究适配层。READY结果，包括有审计来源的本地重验结果，按原生成身份重新校验并复用，不改写Prompt、Schema、模型和附件策略身份。升级版本本身不构成自动重生成理由。旧原文SHA-256文件仍保留；若当前hash不同，仅在可见正文／表格及顺序一致（忽略脚本、样式与导航）时允许用归档原文复核旧结果。正文变化或身份冲突不复用。该比较偏保守，不承诺识别所有语义等价排版变化；旧版本若无法通过当前读取契约验证，保留并待显式处理，不自动付费重生成。

缺失研究只有在没有既有申报摘要、执行中／失败／未知执行记录、部分有效记录时才列为PENDING。已知失败、部分成功、过期或未知执行结果，以及输入准备失败记为BLOCKED，原因随公司任务progress持久化；不将其改写成成功。普通业绩发布和明确例行薪酬等沿用已验收8-K规则SKIPPED，不调用AI。每份申报独立执行，局部失败不阻止后续独立申报。

**任务和费用保护：** 公司重复点击返回同一活跃任务。统一研究执行器在原版本任务／checkpoint租约之外复用AiTask增加申报级互斥键`${cik}:${section}:filing:${accession}`，防止同申报跨版本并发。两层均续租并围栏发布；自动编排仅能首次领取该申报互斥任务，失败或未知结果不得自动重领；显式单份／补充入口继续保留人工处理能力。Usage仍只归一次原始模型调用，不重复分摊为业务块费用。每个worker顺序处理申报，复用现有SEC限流和模型配置，无新队列、定时采集或监控功能。

公司租约5分钟、30秒心跳，progress记录阶段、`research[]`各申报身份／状态／原因及编排版本。生成前后均保存进度；进程中断后已发布块和子任务checkpoint保留。过期公司任务标FAILED，显式重新更新重新规划、跳过已完成研究，未知付费结果等待处理，不自动重放。前端运行中约2秒轮询、读取失败约5秒重试；阶段和研究完成集合变化后重读详情及研究接口，终态显示完成／部分成功／失败与完成、待生成、待处理数量。公司路由key和AbortController隔离过期响应；不每次心跳刷新所有接口。

**更新边界：** FULL不是全市场扫描或历史数据全量补齐。新公司当前年度补充可由CompanyFacts及缓存原文自动生成；缺失输入保持缺失。行业静态参考、FMP、收藏及个人研究不随单公司FULL覆盖。测试中的零付费保护仅属于验收进程，不改变生产增量生成政策。

## 7. AI提取、证据与失败保护

### 7.1 章节及输出

| 章节 | 提取任务 | 产出与正式使用 |
|---|---|---|
| Item 1 | business | 中文业务／盈利模式／增长机会，业务名、offering、monetization、事实类型及Evidence；Business Model |
| Item 7 | mda | 经营摘要与资本配置结构；业务投资、收购、融资信息供Management使用 |
| Item 1A | risks | 风险类别、内容、影响与Evidence；旧Item接口保留；当前正式风险视图读取Annual／Quarterly统一研究 |
| Management组合 | composeManagement | 合并适用Item结果与资本配置信息；旧摘要读取兼容仍存在 |

章节基础设施现使用`items-v3`：10-K支持Item 1、1A、1C、3、7、7A、8；10-Q支持Part I Item 1—4及Part II Item 1、1A。按完整标题、Part、顺序及导航／分页信号确定范围，重复页眉不作为新边界；各章节独立返回FOUND、MISSING、AMBIGUOUS、UNBOUNDED或EMPTY。未核准边界不返回可用正文，非必要章节缺失不丢弃其他有效章节。输出保留输入SHA-256、清洗正文行范围、稳定段落ID；提供申报身份时校验CIK、文件类型、报告日和SEC URL对应关系，调用方可额外提供可信原文hash。正文无Inline DEI时不能完成此严格身份验证；没有提供身份的纯解析结果明确标记未验证。来源URL绑定accession不等于已从HTML独立证明accession，可信原文hash仍由获取／fixture清单提供。

旧三Item接口继续投影相同的id／text结构，目标章节缺失时在AI调用前拒绝该任务，不阻断其他有效Item。新解析版本不复用旧AiFiling行；已成功AiSummary继续只读展示，不删除、不自动付费重生成。items-v1／v2记录需在后续明确更新时按新解析器重新核准，不能只改版本号；旧Evidence只关联其原解析版本及段落。新输入hash和parserVersion会隔离旧checkpoint。通用章节解析升级本身不修改既有业务Prompt及Schema，Annual新增契约见7.3。

段落由确定性章节解析器编号，例如`Item 7:p1`。抽取器避免目录／错误章节干扰；输入原文按不可信数据处理。AI数值性叙述必须来自原文证据，不能成为确定性财务字段的采集来源。

### 7.2 AI结果基础处理与发布

```mermaid
flowchart TD
  SOURCE["SEC申报及原始文件身份核对"] --> PARSE["相关章节解析"]
  PARSE --> AI["一次AI结构化总结"]
  AI --> JSON["完整JSON、必要字段与类型检查"]
  JSON --> SAVE["租约与事务保护下保存"]
  SAVE --> VIEW["按业务模块展示"]
  JSON --> ERR["技术失败保留原始响应与checkpoint"]
```

Annual、Quarterly及Material Events共用基础结构检查。AI负责理解原文；Prompt要求忠于原文、不编造、不猜测未披露内容、不计算财务指标或提供投资建议。程序不使用金额、币种、日期、状态、期间、中文与英文的语义匹配作为发布条件；没有Evidence最小长度或逐字段支持关系检查。

`basic-research-validation.ts`从现有字段契约保留对象、数组、必要字段、类型及枚举，移除文字长度、正则及数量等内容门槛。普通引用只查询允许输入中的paragraphId和逐字quote，标记AVAILABLE／UNAVAILABLE，不伪造引用，也不因单个无法定位引用拒绝总结。引用可用仅代表找到该段文字，READY／VALID仅代表技术结构可用，不认证事实、因果、日期、期间或覆盖完整性。已确认的实际事实错误应另行明确修订或排除，不能以基础检查通过冒充纠错。

仍严格保留CIK、accession、form、报告期间、SEC来源、原文／附件hash及解析身份检查；JSON截断、未正常结束、无法解析、根对象错误、必要字段类型错误仍阻止相应结果发布。独立业务块或单条事件的结构错误不撤销有效兄弟结果。模型配置、最大容量、超时、lease／心跳、checkpoint、事务fence、Usage、失败保护和增量更新保持不变；同一响应的费用只归原调用。

本地重验统一使用`basic-research-review.ts`，只读既有原文及完整checkpoint，不请求SEC或AI。它核对原生成身份、原始响应hash及源摘要，在独立`{researchType}.basic-review`记录保存发布副本；保留原生成版本、原父／子记录、历史修订及Usage。记录新的基础检查政策`research-json-v1`、源记录与输出hash、显式修订或排除理由及零新增请求；不把本地发布冒充新模型生成。事务内复查源记录及活动任务，重复发布同一内容幂等。读取复查来源及hash并引用原Usage。旧已验收修订继续可读，不运行已退役的语义证明流程。旧Item显式入口的新Prompt使用basic版本，旧Business／Management／Item 7版本在兼容读取列表中保留；不修改已有生成身份。

### 7.3 10-K Annual Research

Annual Research以正式10-K为单位，一次输入完整的Item 1、Item 1A、Item 7，默认一次模型请求；不输入Item 1C、3、7A、8，不追踪跨章节附注引用。复用统一原文文件缓存及items-v3：三章节必须FOUND、身份及原文hash一致，缺失／边界不明即拒绝请求。保持原段落ID及表格文字，重复的同ID同正文只输入一次，冲突ID拒绝；相同文字处于不同章节时保留身份，不能跨章合并证据。

| JSON业务块 | 实际来源及契约 |
|---|---|
| businessModel | Item 1；沿用三类商业模式groups、业务名、offering、monetization及Evidence |
| capitalAllocation.reinvestment | Item 7；投资方向、目的、计划、风险四类，保留CapEx／R&D／租赁区别 |
| capitalAllocation.acquisitions | Item 7；完整原收购事件、对价范围、目的、日期精度、披露状态及Evidence |
| capitalAllocation.debtFinancing | Item 7；原debtAndFinancing的融资行为、用途、条款、风险语义 |
| operatingAnalysis.performance | Item 7；经营变化及原因，fact；不得以计划冒充已发生事实 |
| operatingAnalysis.outlook | Item 7；事实进展fact、管理层计划plan、管理层预期expectation |
| risks | Item 1A；风险类型、具体内容、可能影响、Evidence，无主观评分或AI推断 |

后续生成使用`annual-research-v2-basic`／`annual-research-schema-v1`，缺少披露可为空数组。原生成Prompt和Schema身份保留在历史记录中，不修改标签。七块按7.2执行基础JSON检查与来源定位，不再执行收购／融资事实规则或Item 7质量门槛；scope为INPUT_SECTIONS_ONLY。业务字段语义及财务计算不变。

**执行与缓存：** 复用AiTask、ManagementLease及可泛型化的GenerationCheckpoint，按缓存身份生成独立任务ID，FULL通过增量编排调用统一执行器，原有worker不直接领取单份研究任务。`jsonModelClient`是旧Item和Annual共用的单次JSON调用路径，统一transport deadline、无付费自动重试。截断、未正常结束、SDK JSON无法解析或根对象无效时不发布研究结果。检查点可保存已完整解码的模型原始对象；检查点成功仅表示响应可重用，业务成功仍以独立校验为准。

AiSummary父记录`section=annualResearch`保存七块的VALID／INVALID／MISSING状态、通过数据、错误和范围；通过的子块分别保存为`annualResearch.{block}`。缓存键包含CIK、accession、formType、报告／申报日、原文sourceHash、parserVersion、promptVersion、schemaVersion、Prompt／校验指纹及模型／服务商身份；完整身份摘要编码进现有promptVersion存储键，无数据库迁移，不占用或覆盖旧业务摘要键。Usage仅归父记录，子块和兼容视图仅引用usageOwnerId；失败调用及未知费用保留在任务checkpoint尝试账本，同一响应不会按七块计七次费用。

局部失败发布PARTIAL并保留已通过块。显式supplement必须提供当前cacheKey及失败／缺失块，按允许章节完整输入，已通过块不会因补充结果改变或失败而撤销；不能拼接其他申报、原文hash或政策版本。完整或部分成功缓存重复请求直接返回，不自动付费补齐。发布前再次核对本地原文hash和租约，事务内fence提交；数据库发布失败可重用已保存响应，避免重复调用。原始JSON超出既有4MiB检查点安全容量时明确失败，不截断；该限制是存储保护，不是模型Token预算。

**读取适配：** 现有Business Model和Management状态接口优先采用身份兼容且验证成功的Annual业务块，映射回原groups及capitalAllocation.debtAndFinancing形状。资本配置部分块缺失时保留空及partial说明，旧研究独立保留；不将旧块的证据重新标记为新版申报／解析身份，也不把不同年报拼成一次研究。旧成功摘要、Evidence、旧生成流程全部保留，新结果不合适时回退旧摘要。适配只读本地原文、AiFiling和AiSummary，不请求SEC或调用AI；必要时只对本地原文重新解析。

**申报研究API：** GET `/companies/:cik/annual-research`只读状态、块及唯一Usage归属；POST同路径仅显式启动年度统一提取；POST `/companies/:cik/annual-research/supplement`接收`{cacheKey, blocks}`。Management只读视图已调用GET，前端不调用生成入口；10-Q统一提取见7.4，8-K显式提取见7.5，已通过6.2的增量编排接入现有更新按钮；单份显式入口继续保留。

**容量与时限：** `AI_MODEL_LIMITS_JSON`指定已核实model、provider、contextWindow、maxInputTokens、maxOutputTokens、byteFallbackTokenizer及证据source；缺少新配置键时兼容读取旧`AI_ITEM_LIMITS_JSON`。应用不再设置固定32,000／各Item输出上限，输出使用已核实最大容量。完整输入以UTF-8字节保守上界检查，不冒充精确Tokenizer计数；超出容量明确失败，不静默截断或改方法。默认超时10分钟，可配置1秒—30分钟；HTTP transport计时略长于总deadline，5分钟租约／30秒心跳支持长请求。真实高输出任务仍须核实服务商吞吐及反向代理超时，不承诺最大输出必能在30分钟内完成。

主要实现：[Annual契约](../packages/shared/src/annual-research.ts)、[输入与Prompt](../apps/api/src/modules/ai-research/annual-research-input.ts)、[独立校验](../apps/api/src/modules/ai-research/annual-research-schema.ts)、[模型策略适配](../apps/api/src/modules/ai-research/annual-research-model.ts)、[编排／发布／读取](../apps/api/src/modules/ai-research/annual-research.service.ts)。

### 7.4 10-Q Quarterly Research

- 默认一次请求合并当前正式10-Q的`Part I Item 2`和`Part II Item 1A`，不附带年报或其他季度。复用原文gzip缓存、items-v3、申报身份／sourceHash核对及模型最大容量配置，不设置季报小预算。
- 最新正式10-K的实际报告日作为默认窗口起点，返回其后所有正式10-Q并按报告期倒序排列，不按自然年或固定三份截断。索引不足保留INCOMPLETE及诊断；新年报改变默认窗口，不删除历史季度结果。
- `performance`及`outlookUpdate`保留kind／text／Evidence和period字段，包含quarter／yearToDate／asOf／event／mixed／other。期间、事实／计划／预期及风险变化由模型依据当前申报总结；不通过英文行动词、日期句式、金额或表头语义匹配阻断发布。XBRL期间仅作输入提示，财务期间计算能力不变。
- `risks={disclosure,statement,findings}`保留disclosed、noMaterialChanges、referenceOnly、notDisclosed及sectionChange／逐条change，Prompt要求不把整体变化推导为每条新增。程序仅检查字段类型和允许值，不新增跨年报差分或逐风险语义证明。
- 章节元数据分别记录AVAILABLE／NOT_DISCLOSED／PARSE_FAILED。必要MD&A未定位按解析问题处理；风险章节MISSING不直接视为未披露，仅在已核实Part II Item 1直接结束于Item 2且中间没有风险标题时标为NOT_DISCLOSED，否则按PARSE_FAILED处理；未披露不等于不存在风险；AMBIGUOUS／UNBOUNDED／EMPTY均不能作为无变化或未披露成功结果。解析失败的块不会阻断其他可验证块的发布。
- 共享`filing-research-model`执行同一模型transport、超时、checkpoint、Usage和截断保护；共享`filing-research-execution`执行任务租约、心跳、hash复核、事务fence、父记录及有效子块发布。Annual保留原Prompt／Schema、请求内容、缓存身份及读取适配，未复制一套调用系统。
- 后续生成使用`quarterly-research-v3-basic`、`quarterly-research-schema-v2`及基础政策`research-json-v1`。历史真实生成身份、Prompt／Schema版本及结果不重新标记。父记录和子块继续按原缓存、任务及Usage规则存储，无迁移。
- Evidence按7.2仅作基础来源定位，短表格值也不设字符门槛。无法定位则标记不可用，不因孤立引用问题拒绝整块；这不代表程序确认该引用足以支持中文结论。
- GET `/companies/:cik/quarterly-research`只读既有discovery、原文、解析及结果缓存，返回annualBaseline、coverage、diagnostics及每份季度的filing／status／record／usageOwnerId。缺少发现缓存返回INCOMPLETE，不联网补齐。POST `/:accession`显式生成单份；POST `/:accession/supplement`绑定当前cacheKey及失败／缺失块，保留已通过块。接口均位于上述quarterly-research路径下；普通GET和页面挂载不生成AI。
- 季度研究接入Management二级Tabs和FULL增量编排；8-K另走7.5的独立申报任务。结构检查不代表覆盖或语义完整，历史修订和原生成身份保留。

本地重验统一按7.2发布独立基础复核副本，不逐条补充自然语言证明；原父记录、checkpoint、Usage及已有合法修订不覆盖。

主要实现：[季度契约](../packages/shared/src/quarterly-research.ts)、[季度输入](../apps/api/src/modules/ai-research/quarterly-research-input.ts)、[季度校验](../apps/api/src/modules/ai-research/quarterly-research-schema.ts)、[季度服务](../apps/api/src/modules/ai-research/quarterly-research.service.ts)、[共用执行器](../apps/api/src/modules/ai-research/filing-research-execution.ts)、[共用模型执行](../apps/api/src/modules/ai-research/filing-research-model.ts)。


### 7.5 8-K Material Events

复用统一申报、原文缓存、AiFiling／AiSummary／AiTask、租约、心跳、checkpoint及唯一调用Usage。显式接口保持不变，已接入Management只读前端和FULL增量编排。

- Item候选规则不变，普通2.02业绩发布跳过，7.01／8.01／缺失元数据需读正文。仅明确普通年度权益授予可跳过，重要激励、任免和不确定事项保守保留，不使用公司清单或固定事件数。
- `items-v3-8k-v2`支持新旧Inline英文日期变换、Item 5.02(c)等子项及明确的跨文件Exhibit引用编号映射，仍核对CIK、form、报告日、SEC路径及hash。解析版本隔离旧结果，不重贴旧标签。
- 默认主文优先。法律引用不自动意味着完整合同必读。附件目录、链接及旧缓存保留，NOT_SELECTED表示范围未选择；必要附件获取失败、UNRESOLVED引用／条款未定位、PARSE_FAILED分别记录。主文缺少核心信息时优先定位新闻稿；无法确定协议中必要条款时保留覆盖不足，不用全文合同兜底。历史契约、完整票据、承销及存托协议、意见和同意函默认不输入。范围完整仅指已选择输入，不代表完成合同尽调。
- 后续生成使用`material-events-v3-basic`、`material-events-schema-v2`及`research-json-v1`。仍面向重要事件、对象、金额、日期、状态、主要条款、目的和条件，不穷尽普通合同细节。程序分配eventId；显式补充只引用指定失败事件ID。基础JSON检查取代币种、金额、日期及状态关键词校验。
- 本地重验统一按7.2执行，保留原文件、附件身份、完整响应、checkpoint及Usage；新基础复核不自动补大量Evidence，不把旧附件策略的响应改称新版生成。
- 读取优先兼容当前版本结果，再读取经本地核验的旧版修订，明确保留其旧Prompt／附件生成身份；GET不补采或调用AI。修订Usage引用原始调用，不重复计费。
- 不支持8-K/A自动合并、跨申报事件合并、PDF正文和合同法律级审查。不能定位必要材料时保持覆盖不足；未选择材料不等于不存在相应事项。

## 8. 财务分析、资本配置与估值的技术边界

最新完整财年的资本配置补充复用`cachedCapitalFlowFacts`处理统一缓存的10-K原文，标准标签通过`companyFactsCapitalFlows`从相同CompanyFacts选取同申报事实。保存至年度sources.capitalFlowFacts，含版本、CIK、期间、事实及诊断；读取优先内嵌数据，只有没有该来源记录的历史年度使用旧文件兼容。原期间／accession／filed匹配、符号及勾稽规则保持不变，不扩展历史采集范围。

### 8.1 企业质量与管理层

普通指标由后端归一化／读取派生层取得，前端工具负责期间组织与显示；公式与产品限制见PRD指标字典。不同指标的财务含义不能为统一接口而改变，例如ROE权益口径不同于ROIC合并资本，Net Debt不等于ROIC投入资本。

- 企业质量的`FinancialAnalysis`负责公共期间与数据传递，各业务目录负责展示；ROIC额外读取quality接口，与普通财务按真实报告期间匹配，最新期间缺失不向前找一个有效值顶替。
- Revenue Breakdown确定性读取最新10-K原始表，保留动态Key-Value、行序、维度、精确金额和历史比较，不自行统一所有公司的分部类型；目前是年度原表，页面季度切换不生成季度收入拆分。解析器按QName／context、CIK、单位、scale／sign和精确整数校验原表；同表同行的可比期间才计算同比，不跨表加总或用名称猜测父子关系。多列矩阵、自定义维度等未支持布局可被跳过，不承诺覆盖所有收入披露。
- Management是Capital Allocation与五个详细模块的组合；确定性分红／回购／投资数据与Item 7研究文本分别读取。收购现金、股票、承担债务及交割调整不能混为总现金成本。
- 资本配置主表校验`OCF + Investing + Financing + FX = Cash Change`，当前金额容差为1美元；注意受限现金范围。FX缺失不能因其他项相等就推断为零。
- 环形图为OCF对四类核心支出的覆盖分析，余额不等于实际留存现金；支出超过OCF使用真实比例柱图，必要项缺失不虚构余额。
- Sankey只在可表达范围内展示资金来源与用途，节点占比以总资金为分母，OCF占比保留辅助说明；未识别差额不能包装成现金储备，FX为现金勾稽项。总资金路径不暗示特定债务对应特定支出。

### 8.2 估值输入与纯引擎

| 层级 | 责任 | 主要实现 |
|---|---|---|
| 事实基准 | TTM／年度输入、D&A、ΔNWC、利息、股权事实与来源 | API `valuation/baseline.ts`及financials各处理器 |
| 读取适配 | 年度历史、SIC、税率候选、TTM／年度EPS、ROE及桥接参考 | `simple-inputs.ts`、`multiple-inputs.ts`、`equity-bridge-references.ts` |
| 默认政策 | FCFF可用性、历史CAGR、行业WACC／Ke／PE、七项股权调整默认 | Shared `simple-valuation.ts`、`equity-defaults.ts`等 |
| 公式计算 | EBIT FCFF、OCF近似FCFF、预测／折现／终值／桥接、PE／PEG、安全边际 | Shared `ebit-fcff.ts`、`dcf.ts`、`equity-bridge*.ts`、`multiple-valuation.ts`等 |
| 页面研究状态 | 选择方法、原始默认与用户覆盖、编辑／恢复、结果格式 | Web DCF／MultipleValuation的state工具及组件 |

默认FCFF优先可用且为正的EBIT法，其次可用且为正的OCF法；用户主动切换后保持选择，恢复默认重新评估。不因EBIT法缺失静默替换当前明确选择。部分ΔNWC可以作为初步研究输入，但其未纳入项和状态必须继续传递。

DCF预测与折现分开：FCFF基准和增长有效即可计算五年预测，缺少WACC时只缺少折现、终值与EV。PE和PEG共用EPS状态，默认TTM缺失时采用最新完整财年，不能用未经验证的累计EPS差分。详细公式和默认参数统一见PRD，不在本层维护另一套UI公式。

### 8.3 股权桥接一致性

七项默认估值函数与UI、DCF折现函数解耦，分别输出SEC事实、默认估计、依据、局限与可用性；手动编辑只改变当次研究值，不修改SEC源。现金2%经营需求、行业映射和特殊索偿等为明确政策，不代表核准经济价值。

桥接保留以下约束：融资租赁已含于financingDebt不再扣；短／长债明细不与总债重复扣；经营租赁按经营成本处理不额外资本化；现金投资、少数股东权益及可赎回部分不重复；可转换优先股索偿扣减与转换股份不能重复；已纳入DCF的索偿不能再次无依据扣除。

默认股数采用可靠最新时点普通股数，历史平均稀释股数仅为参考。年末年度行优先于同日派生Q4行以保留AAPL等公司的年度基本／稀释股数；不伪造独立Q4加权股数。部分范围核准存在特定申报证据，不能推广为所有公司／期间的通用完整性保证。

必要输入缺失／重大冲突保留`—`；已识别索偿小计允许初步估值，不宣称完整核准。负股权价值可保留金额，当前DCF不输出其对应负每股估值。FCFF租赁、SBC正常化、合并归属及非经营性收益等限制随方法和数据状态展示，不因切换EBIT就认为全部消除。

## 9. API契约与副作用

所有业务路由前缀为`/api`。具体DTO以Shared为准；下表区分数据库读取与可能发生的获取／写入，避免把GET一概当作无副作用。

| 方法与路径 | 用途 | 数据行为 |
|---|---|---|
| GET `/companies`、`/companies/financials` | 普通列表 | 目录与数据库；不获取CompanyFacts |
| GET `/companies/search`、`/companies/favorites` | 搜索／收藏列表 | 目录或数据库；不采集财务 |
| PATCH `/companies/:identifier/favorite` | 设置收藏 | upsert公司收藏，不能删财务 |
| GET `/companies/:identifier`、`/annual`、`/quarterly` | 详情及期间 | 已有缓存复用；首次可采集单公司并写库 |
| POST `/companies/:identifier/refresh` | 仅常规财务刷新 | SEC与普通财务表，不等于完整AI更新 |
| GET `/companies/:cik/links` | 公司／IR网址 | profile可能访问Submissions，持久化合法网址 |
| GET `/companies/:cik/revenue-breakdown` | 原始收入明细 | 首次可取年报并写收入缓存 |
| GET `/companies/:cik/ai/:section` | business／management状态 | CIK缓存只读，不生成AI |
| POST `/companies/:cik/ai/:section` | 旧生成入口 | 明确拒绝，要求统一更新入口 |
| GET／POST `/companies/:cik/updates` | 更新状态／FULL任务 | GET状态读取可处理过期任务；POST排队 |
| POST `/companies/:cik/updates/initialize` | INITIAL任务 | 兼容只读返回当前状态，不排队、不调用AI |
| GET `/companies/:ticker/valuation` | 估值基准 | 缓存缺失可获取SEC并写独立缓存 |
| POST `/companies/:ticker/valuation/refresh` | 显式估值刷新 | 重建独立估值基准，不自动刷新所有普通表 |
| GET `/companies/:ticker/valuation/quality` | 企业质量／ROIC | 只读数据库，不请求SEC |
| GET `/valuation/simple-inputs`、`/multiple-inputs`、`/references`（公司前缀同上） | 简单／倍数／桥接参考 | 不采集CompanyFacts；部分身份／profile解析可能访问SEC |
| GET `/mergers` | 并购候选分页 | 初次可访问FMP并持久化；后续读数据库 |
| GET／PUT `/companies/:cik/research-report` | 个人报告读取／覆盖保存 | CIK必须是有效10位；公司必须已存在，GET返回report或null；PUT接收`{content: string}`，支持空字符串；不访问SEC／AI |
| GET／POST `/companies/:identifier/owner-earnings` | 保留的研究读取／保存 | 前端无入口；只读财务或保存用户研究，不访问SEC |
| POST `/companies/:identifier/owner-earnings/preview` | 保留的只读计算预览 | 不保存用户假设，不获取SEC |

分页／查询／模式／公司标识在Controller或Service校验；AI缓存、收入原表等使用CIK，估值主要接受Ticker，不能假定所有接口标识完全相同。现有Nest异常提供HTTP状态与message；未实现覆盖所有服务的统一领域错误码体系。前端JSON客户端处理非JSON响应与错误message，AbortController防止过期请求覆盖新公司。

## 10. 前端状态、展示与图表

- Router保留公司列表、收藏、并购、详情路由及旧估值路径兼容重定向，不为每个研究Tab建立独立路由。
- `CompanyDetail`持有详情、annual／quarterly、收藏和更新进度；`useCachedResearch`读取成功摘要，`useEnterpriseQuality`读取独立quality结果。均以公司身份／revision隔离过期结果。
- 公司详情五个Tab默认Business Model（第五个为Research Report）；Valuation内默认DCF，只有DCF与PE & PEG。`destroyOnHidden={false}`保留已挂载组件状态，按首次访问挂载；不要为了目录重构改为切Tab重新初始化。
- DCF与PE／PEG用户参数仅在页面研究状态中；切Tab保留，刷新／离开页面不保证恢复。当前不写估值研究表；保留的Owner Earnings后台持久化不能误称为DCF保存功能。
- FULL阶段及终态更新revision，DCF重新读取baseline、references和simple-inputs，PE／PEG重新读取multiple-inputs。数据加载与用户参数初始化分离，Session以公司ticker隔离；同公司保留手动EPS、预测参数、方法及七项桥接调整，确定性来源参考可更新。切换公司隔离旧响应。READY摘要不沿用旧失败任务的error文案，原任务记录保持不变。
- 公共趋势组件保留完整期间坐标，`null`不补零、不跨缺失连线；孤立有效值保留点。切单指标只是显示筛选，不改变源序列或财务口径。
- 金额、百分比、倍数、EPS与每股值使用相应格式；末端格式化不修改原始数值。SEC链接与Tooltip保留报告期间、来源、估值假设和缺失原因，不把“没有明细展示”变成“删除数据”。
- 安全边际为同一公共组件，固定20%／30%／40%／50%两行五列表格，由各估值结果驱动；不保存默认30%输入状态。

### Management申报研究视图

`Management/index.tsx`组合四个二级Tabs；`CapitalAllocationContent.tsx`原样保留总览及五个年度模块。OperatingAnalysis、Risks、MaterialEvents分别负责业务展示，共用状态和SEC链接组件；Evidence数据保留但不渲染。现有Business Model／资本配置读取适配不变。

`useFilingResearch`只调用三个GET接口，各资源独立加载和错误处理。请求以CIK及revision隔离；组件取消与owner检查阻止旧公司结果覆盖。活跃GET按reader、CIK、revision合并，最终取消延至microtask，兼容React StrictMode效果重放；最后订阅释放即终止请求，不引入持久财务缓存。二级Tabs保留挂载，不因切换重复请求。

Annual及Quarterly只展示VALID业务块，局部错误单独说明。季度按reportDate倒序，直接显示后端period及components；风险disclosure、sectionChange、change独立展示。Material Events按filingDate排序，详细条款展开查看，原文证据不在前端展示，不将尚未生成或无有效结果当作没有事件。React文本展示研究内容，不渲染Evidence或执行原始HTML；SEC链接限制为官方Archives路径。

Management只读页面不调用生成入口；FULL通过6.2显式增量编排更新研究，不修改业务Prompt、财务公式和数据库结构。

### 10.1 个人研究报告

`ResearchReportsModule`仅依赖PrismaModule，两个接口通过CIK读取已存在Company的id，不触发目录、CompanyFacts或AI请求。数据库新增独立迁移`202611280001_research_reports`，仅创建`research_reports`及唯一约束、受限删除外键，不修改其他表数据。共享契约区分不存在的`report: null`与已保存的空字符串；时间以ISO字符串返回。

服务验证content是字符串，原样保存Markdown，不将空内容转为删除。Prisma Upsert以companyId为唯一键，创建时记录createdAt，后续更新保持id和createdAt、更新updatedAt。公司删除受到外键限制，财务与AI更新仅写自身表，不接触报告。无额外版本／锁定策略，多窗口保存为最后写入覆盖。

前端ResearchReport模块按CIK建立独立Session。Hook用Reducer分开已保存报告、编辑草稿、读取／保存状态；成功后才替换已保存内容，错误保留草稿；取消恢复已保存内容。保存中禁用输入和取消，使用请求锁避免重复提交。读取／保存的AbortController在卸载时取消，响应核对CIK，Reducer拒绝其他公司动作，防止过期响应进入新公司的编辑器。没有自动保存、没有因财务revision变化重载草稿。

Markdown使用`react-markdown`和`remark-gfm`，仅维护根lockfile。渲染为React节点，启用GFM表格等语法，不启用rehype-raw或dangerouslySetInnerHTML，`skipHtml`忽略原始HTML并保留默认安全URL转换。模块样式限于Markdown正文排版和横向溢出，不改变其他Tab布局。

报告读取失败时提供重试，不以空报告覆盖未知已保存内容。保存失败留在编辑模式，错误提示和重试入口保留。已保存内容可跨页面重载恢复，临时草稿不写浏览器持久存储；当前数据库实例没有用户／租户隔离。单次请求仍受现有HTTP服务请求体限制，不引入大文件附件或上传功能。

## 11. 运维、安全与数据维护

DCF接收现有公司更新revision。客观数据读取Effect与settings／bridgeDraft初始化分离：更新后重读基准、simple-inputs和references，不清空用户参数；公司ticker作为会话key，隔离不同公司。引用指纹改变时，保留七项显式手动桥接金额及用户清空值，刷新原始参考和确定性债务／租赁项；未修改的系统默认值按新数据重算。个人输入不升级为SEC核准事实。PE／PEG保持既有revision读取方式，行业快照和个人研究不属于单公司FULL。

### 11.1 配置与部署

| 配置 | 责任与限制 |
|---|---|
| DATABASE_URL | 仅API／维护进程使用；生产前备份和迁移，不使用reset |
| SEC_FILINGS_DIR | 可选原始财报缓存根目录，默认apps/api/data/sec-filings，需可写持久存储 |
| SEC_USER_AGENT／SEC_TIMEOUT_MS／SEC_PROXY_URL | 合法联系信息、超时和可选代理；不能暴露在VITE变量 |
| ROUTER_API_KEY／ROUTER_BASE_URL／AI_MODEL | 可选AI服务端配置；未配置时不应影响已有财务缓存读取 |
| AI_REQUEST_TIMEOUT_MS／AI_MODEL_LIMITS_JSON（兼容AI_ITEM_LIMITS_JSON） | 控制付费调用期限及经核实的模型输入／最大输出容量；不再设置各Item小预算 |
| FMP_API_KEY | 并购初次导入；不进入浏览器 |
| PORT | API默认3000；Web开发5173，由Vite代理/api |

`.env`仅服务端读取且不提交；模板中的旧`SEC_DATA_DIR`／ZIP超时注释不是仍在运行的全量同步承诺。生产需静态部署`apps/web/dist`并配置路由回退与同源API反向代理。API以`apps/api/dist/main.js`运行，Prisma迁移采用deploy，不在启动时重置数据库。

新年度资本配置补充在annual_financials.sources中，随数据库备份。旧资本配置JSON和行业数据仍不属于PostgreSQL备份。资本配置路径当前相对API模块位置固定解析至`apps/api/data/capital-allocation`，并非统一可配置存储；这些文件仅供历史兼容；新公司当前年度的正常提取不依赖人工导入。历史缺失时正常显示覆盖不足。原始CompanyFacts没有统一持久存档；申报HTML按统一文件缓存保存，但仅覆盖实际获取过的文件。不能假定重建历史审计只需数据库。

### 11.2 安全与已知运行限制

SEC服务限制目标与申报路径，HTML作为数据解析而非执行；IR网址使用安全URL校验。FMP记录只允许合法SEC Archives HTTPS链接并脱敏错误中的key；AI输入不可信，引用定位不能替代信息安全边界。

当前没有正式用户账户、租户隔离、角色授权或外部任务限流网关。收藏与保留的研究记录属于当前数据库实例，并非多用户隔离；不得直接将“个人工具”部署假设等同公开多租户服务。公开部署前需要单独设计认证与付费更新接口保护。日志／诊断不得输出代理凭据和服务密钥。

AI与更新worker依赖API进程存活；多实例SEC速率并未全局协调。FMP首次导入和独立估值获取在数据库事务持有期间请求外部服务，存在连接占用和超时限制。没有承诺分布式完整恢复、自动历史补全或市场数据实时性。

### 11.3 维护入口

脚本完整清单、命令、输入文件与写入风险继续维护在 [scripts/README](../scripts/README.md)，不复制每一个一次性命令。

- `maintenance`：正式行业更新及数据导入；有联网／写文件行为，需明确执行。
- `audit`：以只读核查为主，可输出报告；固定`/tmp`、已有数据库或fixtures要求不能省略。
- `repair`：带预览／apply、备份或直接写入的历史工具；名称含audit也不代表绝对只读。仅使用经核对的公司范围，不执行全市场重建。
- `history`：仍被回归使用的历史财务证据、离线解析和隔离集成测试；一次性页面及旧AI调试脚本已移除。历史样本不代表当前全公司覆盖。

日常数据更新统一使用FULL（6.2），不依赖人工运行资本配置导入或估值回填脚本。静态行业数据与定向历史修复仍独立维护。SEC刷新不能覆盖个人研究记录；失败保留旧有效数据及其期间，测试假设不能写入正式用户记录。

## 12. 验证设计与质量门槛

| 层级 | 现有机制 | 验证重点 |
|---|---|---|
| API单元／模块测试 | Jest、`*.spec.ts`、内存mock与离线SEC fixtures | 公司身份、并发租约、期间选择、债务／租赁、D&A／ΔNWC、AI基础结构、来源身份及失败保护 |
| Web及纯函数测试 | TypeScript编译到`.test-dist`，Node test runner执行`*.test.js` | 状态选择、缺失值、默认／覆盖恢复、图表序列、来源与静态渲染 |
| Shared引擎 | 由相关API／Web测试和专项脚本调用 | ROIC、FCFF、预测折现、桥接防重复、PE／PEG、安全边际边界 |
| 隔离数据库 | 显式`test:db`及独立集成脚本 | 临时schema、迁移、唯一约束、事务回滚与持久化；不是生产测试 |
| 代理／HTTP | 显式`test:proxy` | 本地API／Vite监听与模拟上游，不代替浏览器完整E2E |
| 真实SEC验收 | 显式`test:live` | 可能联网并持久化单公司，非默认测试 |
| 维护／历史证据 | scripts专项测试与离线样本 | 只验证当时数据范围；不代表现时行情或完整公司财报覆盖 |

常规代码交付检查：

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

研究报告另提供显式隔离数据库／HTTP验收：`RUN_RESEARCH_REPORT_DB=1 npm test --workspace=@company-research/api -- --runTestsByPath tests/research-reports-db.spec.ts`。测试创建随机schema、应用全部迁移并清理该schema，覆盖首次／重复／空正文保存、公司隔离、API重启后读取及外键保护；默认测试不会对应用数据库运行这些写入验证。

`apps/web/scripts/clean-test-output.mjs`在前端测试前仅清理`.test-dist`，防止已删除测试的残留编译产物被执行。`npm test`不自动涵盖所有维护脚本、隔离DB、浏览器E2E或真实SEC验证。数据库测试、付费AI及live脚本必须明确选择，不应因文档变更执行。

GOOGL、AAPL、MSFT、KO为历史样本而不是程序专属分支：覆盖差异会随申报／缓存而变。低覆盖率、旧缓存、真实原文缺失、核准冲突与计算异常应分别记录；不能将一份历史验收金额作为生产默认值。

## 13. 保留能力、限制与后续修改规则

### 13.1 当前保留但未正式展示

- Owner Earnings的计算、API、数据输入与研究记录；保存按公司和财年隔离，以数据指纹验证财务变更，Serializable事务处理写冲突。
- Item 1A、旧Management & Risks及通用Item 7摘要；不等同新的风险或护城河页面。
- DCF Detailed Forecast、CAPM、部分高级质量字段／共享类型；不能据此声称前端已接入，不能在清理文档时删除相关后台能力。

### 13.2 不应被历史文档覆盖的当前决策

| 历史设计或验收中可能出现的内容 | 当前基准 |
|---|---|
| Agent循环、Brave搜索、多模型研究、完整事件系统 | 未形成当前正式生产链路，不作为V1已实现架构 |
| 全市场CompanyFacts ZIP或批量财务摘要 | 已禁用；只保留完整基础目录与单公司按需采集 |
| Owner Earnings／Advanced Quality／Management & Risks前端 | 当前移除，后台和记录按上述边界保留 |
| OCF法唯一默认、固定任意增长率、市场CAPM数据 | FCFF可用性选择与当前行业默认政策，以PRD为准 |
| 收入强制归类业务／地理、全历史自动补齐 | 原始动态收入表；有限申报补充和真实缺失 |
| 某阶段7个ROIC或某公司每股价值已通过 | 仅历史证据，不保证新申报和新缓存相同覆盖 |

### 13.3 文档治理

PRD与TDD分别维护业务定义和实现边界，公式原则上以PRD为主；技术变更同步TDD相关数据契约、来源、版本和失败行为。README维护启动／部署入口，scripts/README维护操作说明，测试与机器证据作为可验证资产，不替代核心设计文档。

历史文档清理必须同时核查测试／脚本输入与输出路径。被测试读取的JSON是机器夹具，不应当作可随意删除的历史 prose；在不破坏测试的前提下迁移到相应测试夹具位置。保留业务代码、测试、脚本和迁移，不因清理文档执行数据重建。

## 14. 实现索引

以下均为相对仓库路径，供PRD与本文维护时定向核对。

| 范围 | 主要依据 |
|---|---|
| 入口／路由／部署 | [App.tsx](../apps/web/src/App.tsx)、[API AppModule](../apps/api/src/app.module.ts)、[Vite配置](../apps/web/vite.config.ts)、[package.json](../package.json) |
| 公司与SEC | [CompanyService](../apps/api/src/modules/company/company.service.ts)、[SecService](../apps/api/src/modules/sec/sec.service.ts)、[SecClient](../apps/api/src/modules/sec/sec.client.ts)、[SecFilingsService](../apps/api/src/modules/sec/sec-filings.service.ts)、[申报身份与发现](../apps/api/src/modules/sec/filing-identity.ts) |
| 财务归一化 | [normalize-company-facts](../apps/api/src/modules/financials/normalize-company-facts.ts)、[financial-health](../apps/api/src/modules/financials/financial-health.ts)、[balance-sheet-inputs](../apps/api/src/modules/financials/balance-sheet-inputs.ts) |
| 附注补充 | [debt-disclosure](../apps/api/src/modules/financials/debt-disclosure.ts)、[D&A](../apps/api/src/modules/financials/depreciation-amortization.ts)、[depreciation-disclosure](../apps/api/src/modules/financials/depreciation-disclosure.ts)、[ΔNWC](../apps/api/src/modules/financials/operating-working-capital.ts) |
| ROIC | [年度／季度计算](../apps/api/src/modules/financials/annual-roic.ts)、[年度输入](../apps/api/src/modules/financials/annual-roic-inputs.ts)、[季度输入](../apps/api/src/modules/financials/quarterly-roic-inputs.ts)、[共享契约](../packages/shared/src/annual-roic.ts) |
| 收入／资本配置 | [收入服务](../apps/api/src/modules/revenue/revenue.service.ts)、[原表解析](../apps/api/src/modules/revenue/parser/table-core.cjs)、[资本配置明细](../apps/api/src/modules/financials/capital-overview.ts)、[Sankey数据](../packages/shared/src/capital-sankey.ts) |
| AI任务及校验 | [统一更新](../apps/api/src/modules/ai-research/company-update.service.ts)、[AI研究服务](../apps/api/src/modules/ai-research/ai-research.service.ts)、[章节解析](../apps/api/src/modules/ai-research/filing-parser.ts)、[Prompt与模型](../apps/api/src/modules/ai-research/summary-model.ts)、[Zod与Evidence](../apps/api/src/modules/ai-research/summary-schema.ts) |
| AI预算／恢复 | [整Item输入](../apps/api/src/modules/ai-research/whole-item-input.ts)、[Item计划](../apps/api/src/modules/ai-research/item-extraction.ts)、[checkpoint](../apps/api/src/modules/ai-research/generation-checkpoint.ts)、[租约](../apps/api/src/modules/ai-research/management-lease.ts) |
| 估值后端 | [估值路由](../apps/api/src/modules/valuation/valuation.module.ts)、[baseline](../apps/api/src/modules/valuation/baseline.ts)、[simple-inputs](../apps/api/src/modules/valuation/simple-inputs.ts)、[multiple-inputs](../apps/api/src/modules/valuation/multiple-inputs.ts)、[bridge-disclosures](../apps/api/src/modules/valuation/bridge-disclosures.ts) |
| 共享估值 | [DCF](../packages/shared/src/dcf.ts)、[EBIT FCFF](../packages/shared/src/ebit-fcff.ts)、[桥接](../packages/shared/src/equity-bridge.ts)、[桥接研究](../packages/shared/src/equity-bridge-research.ts)、[股权默认](../packages/shared/src/equity-defaults.ts)、[简单估值默认](../packages/shared/src/simple-valuation.ts)、[倍数估值](../packages/shared/src/multiple-valuation.ts) |
| 前端业务组合 | [公司详情](../apps/web/src/pages/CompanyDetail/index.tsx)、[研究Tabs](../apps/web/src/pages/CompanyDetail/components/CompanyResearchSections.tsx)、[企业质量](../apps/web/src/pages/CompanyDetail/EnterpriseQuality/components/FinancialAnalysis.tsx)、[管理层](../apps/web/src/pages/CompanyDetail/Management/index.tsx)、[估值](../apps/web/src/pages/CompanyDetail/Valuation/index.tsx) |
| DCF／PE状态 | [DCF页面](../apps/web/src/pages/CompanyDetail/Valuation/DCF/index.tsx)、[简单估值状态](../apps/web/src/pages/CompanyDetail/Valuation/DCF/utils/simple-valuation-state.ts)、[PE／PEG页面](../apps/web/src/pages/CompanyDetail/Valuation/MultipleValuation/index.tsx)、[倍数状态](../apps/web/src/pages/CompanyDetail/Valuation/MultipleValuation/utils/multiple-valuation-state.ts) |
| 个人报告 | [模块与路由](../apps/api/src/modules/research-reports/research-reports.module.ts)、[服务](../apps/api/src/modules/research-reports/research-reports.service.ts)、[共享契约](../packages/shared/src/research-reports.ts)、[前端模块](../apps/web/src/pages/CompanyDetail/ResearchReport/index.tsx)、[状态Hook](../apps/web/src/pages/CompanyDetail/ResearchReport/hooks/useResearchReport.ts) |
| 独立来源／保留功能 | [并购服务](../apps/api/src/modules/mergers/mergers.service.ts)、[OE后台](../apps/api/src/modules/valuation/owner-earnings.module.ts)、[行业WACC／Ke](../apps/web/src/data/industry-wacc-us.json)、[行业PE](../apps/web/src/data/industry-pe-us.json) |
| 存储与维护 | [Prisma Schema](../apps/api/prisma/schema.prisma)、[迁移目录](../apps/api/prisma/migrations)、[脚本清单](../scripts/README.md)、[根README](../README.md) |
