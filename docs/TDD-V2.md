# V2 技术设计文档（TDD）

本文按模块增补。本版记录已实现的 [PRD-V2 §3 竞争优势](PRD-V2.md)，沿用 [V1 PRD](PRD.md) 的财务口径和 [V1 TDD](TDD.md) 的数据链路。§1–8 记录竞争优势的实现与验收基线。§9 按 [PRD-V2 §4 财务分析](PRD-V2.md#4-financial-analysis--财务分析) 记录已实现的财务分析模块。§10 记录管理层实现及统一更新的任务范围。

## 1. 设计边界与总体方案

| 状态 | 决策 |
|---|---|
| 现有 | 七项指标均有后端计算及读取能力。公司详情提供六项，年度 ROIC 由质量接口读取年度记录计算。 |
| 本期已实现 | 新增竞争优势一级 Tab。盈利能力共用一组年度数据，另外三个部分只展示固定研究问题。保留现有企业质量入口及所有其他业务。 |
| 已知限制 | 有数值不代表范围已核准。ROA 使用归母利润时须标明参考口径。ROIC 可以整条曲线缺失，仍显示指标名称和原因。 |
| 年度 ROIC | 沿用融资端公式，补充历史申报、债务和流动投资核准。冲突未解时保留缺失。 |

本期调整 ROA 分子选择与展示、年度 ROIC 输入归一化，不改平均总资产公式、数据库结构、估值政策或 FULL 编排，不增加研究任务、数据源、付费调用或独立缓存。模块不判断企业是否拥有护城河，不计算 WACC 差额。

### 1.1 数据链路

```mermaid
flowchart TD
  SEC["SEC CompanyFacts 与已有申报补充"] --> N["V1 财务归一化与来源核准"]
  N --> DB["年度财务记录及来源快照"]
  DB --> D["公司详情 annual · 六项指标"]
  DB --> R["质量接口 annualRoic · 年度回报及缺失原因"]
  D --> V["竞争优势 · 年度展示数据"]
  R --> V
  V --> C["四张图及最新值"]
  V --> H["历史均值及样本数"]
  Q["本地固定问题"] --> P["利润来源、行业竞争结构、竞争优势持续时间"]
```

- **获取与写入**。公司首次采集及显式更新沿用 [CompanyService](../apps/api/src/modules/company/company.service.ts) 的 `fetchFinancials`、`getFinancialInputs` 和 [FinancialService](../apps/api/src/modules/financials/financial.service.ts)。SEC Submissions 定位申报，CompanyFacts 提供主要事实，已有原始财报补充用于核对债务等范围。浏览器不直接读取 XBRL。
- **保存**。[AnnualFinancial](../apps/api/prisma/schema.prisma) 对应 `annual_financials`。按公司和实际期间读取，金额及指标为可空 Decimal，来源与计算输入保存在 `sources`。不把十年历史另存一份。
- **读取**。沿用 [共享财务契约](../packages/shared/src/index.ts) 的 `CompanyDetail`、`FinancialPeriod`、`FinancialMetric`、`FINANCIAL_METRICS`。六项指标经详情映射，年度 ROIC 使用 [EnterpriseQuality](../packages/shared/src/enterprise-quality.ts) 和 [AnnualRoicHistory / AnnualRoicResult](../packages/shared/src/annual-roic.ts)。共享包定义契约，SEC 归一化和回报率计算仍在 API 端。

### 1.2 数据库与接口边界

| 现有数据 | 本模块用途 |
|---|---|
| `companyCik`、`fiscalYear`、`fiscalQuarter`、`periodStart`、`periodEnd`、`currency` | 标识公司、完整财年及实际起止日。年度行的季度字段为空。 |
| `revenue`、`grossProfit`、`netIncome`、`operatingCashFlow`、`capex`、`assets`、`equity`、`operatingIncome` | 已归一化的事实或派生输入。期末列不能替代计算实际使用的两端来源。 |
| `fcf`、`fcfMargin`、`grossMargin`、`netMargin`、`roe`、`roa` | 已持久化。详情的 `period()` 将 Decimal 转为 number，保留 null，并用同一现金流函数从已存数据重算 FCF Margin，兼容历史行。 |
| `sources.roe.inputs`、`sources.roa.inputs`、`beginningEquity`、`beginningAssets`（均在 sources 内） | 追溯利润和期初期末余额。详情响应没有透传整份 sources。 |
| `sources.annualRoicInputs`、`sources.roicBeginningCapital` | 年度收入表及资本输入、期初资本快照。ROIC 按读取时的核准规则计算，不要求新增 ROIC 列。 |

## 2. 七项指标的现有口径

### 2.1 期间与取数规则

下表均指 **完整财年**，单位为 USD 或百分比。依据 [normalizeCompanyFacts](../apps/api/src/modules/financials/normalize-company-facts.ts) 中的 `annualFact`、`pick`、`row`。年度锚点为 330～400 天的 10-K、20-F、40-F（含相应修订），有 fp 时须为 FY。实际可用性仍受已支持标签约束。按实际起止日选择流量，标签按优先顺序匹配，同标签按 filed、accession 倒序取值。ROIC 另有更严格的同申报要求。

余额期初日为财年开始日前一天，期末日为财年结束日。ROE、ROA 优先使用与利润同 accession 的余额，否则取不晚于利润申报日的同一时点可用披露。两端都要存在，不能只用期末值。归一化先计算再截取最近十年，最早展示年需要额外的期初时点，不要求表中一定保存第十一条完整年度行。

### 2.2 计算与返回单位

表内 R 为年度收入，平均余额为两端算术平均。所有公式沿用后端实现，必要输入缺失、非有限或条件不满足时按现有规则返回空值。允许真实零、负利润和负现金流，不能用真假值判断缺失。

| 指标 / 返回字段 | 年度公式及原始字段 | 条件与限制 | API 单位 / 实现 |
|---|---|---|---|
| FCF 自由现金流 / `fcf` | `operatingCashFlow − capex` | 现金 PP&E 购置按正支出扣一次。负 CapEx 置空，不取绝对值。未囊括非现金租赁等投入，不代替 FCFF。 | USD · [归一化 row](../apps/api/src/modules/financials/normalize-company-facts.ts) |
| FCF Margin 自由现金流利润率 / `fcfMargin` | `fcf / R × 100` | R > 0，允许负值及超过 100% | 百分点 · [cashFlowQualityMetrics](../apps/api/src/modules/financials/cash-flow-calculations.ts) |
| Gross Margin 毛利率 / `grossMargin` | `grossProfit / R × 100` | R > 0，毛利须直接披露或满足下表的配对规则 | 百分点 · [归一化 row](../apps/api/src/modules/financials/normalize-company-facts.ts) |
| Net Margin 净利率 / `netMargin` | `netIncome / R × 100` | R > 0，采用 V1 净利润优先级，可能与 ROA 分子不同 | 百分点 · [归一化 row](../apps/api/src/modules/financials/normalize-company-facts.ts) |
| ROIC 投入资本回报率 / `roic` | `NOPAT / 平均投入资本`，明细见 §2.4 | 两端资本均须核准且为正，税率及适用性通过检查。只采用 READY。 | 小数比率 · [annualRoicHistory](../apps/api/src/modules/financials/annual-roic.ts) |
| ROE 净资产收益率 / `roe` | `netIncome / 平均匹配权益 × 100` | 利润与权益归属对应，期初、期末权益均 > 0 | 百分点 · [归一化 row](../apps/api/src/modules/financials/normalize-company-facts.ts) |
| ROA 总资产收益率 / `roa` | `totalIncome / 平均总资产 × 100` | 两端资产均 > 0。totalIncome 是归一化时选出的利润。展示还须通过 §3 的范围检查。 | 百分点 · [归一化 row](../apps/api/src/modules/financials/normalize-company-facts.ts) |

### 2.3 SEC 字段映射

以下为现有 CompanyFacts 的 `us-gaap` 标签。箭头表示候选顺序，组合条件按归一化与资产负债表核准函数执行，前端不再维护映射。

| 输入与用途 | 标签及选择规则 |
|---|---|
| 收入 R，三项利润率 | `RevenueFromContractWithCustomerExcludingAssessedTax` → `Revenues` → `SalesRevenueNet` → `RevenueFromContractWithCustomerIncludingAssessedTax` |
| OCF、CapEx，FCF 及其利润率 | `NetCashProvidedByUsedInOperatingActivities`、`PaymentsToAcquirePropertyPlantAndEquipment`，同财年 USD，不能用净投资现金流替代 |
| 毛利 | 优先 `GrossProfit`。缺失时仅前三类收入可减 `CostOfRevenue` 或 `CostOfGoodsAndServicesSold`。成本非负，期间、单位、accession、申报日和表单一致，不用营业费用代替。 |
| 净利润与权益，Net Margin、ROE | `NetIncomeLoss` → `ProfitLoss`。前者对应 `StockholdersEquity`，后者对应 `StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest`。 |
| ROA 利润与资产 | 在同一年度利润申报内按 §3.1 选择直接合并、归属加总或归母参考利润。两端均用 `Assets`。 |
| ROIC 经营利润、所得税、税前利润 | `OperatingIncomeLoss`、`IncomeTaxExpenseBenefit`、`IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest`。按 [reportedRoicIncome](../apps/api/src/modules/financials/annual-roic-inputs.ts) 选择同一 10-K 或 10-K/A 的年度 USD 事实，排除分部维度及冲突值。 |
| ROIC 合并权益 | 优先含少数股东的权益总额，其次 `StockholdersEquity` 加 `MinorityInterest`，或在 `Assets − Liabilities` 等于归母权益时按现有规则核对。冲突不采用。 |
| ROIC 现金与流动金融投资 | `CashAndCashEquivalentsAtCarryingValue`，结合 `CashCashEquivalentsAndShortTermInvestments`、`MarketableSecuritiesCurrent`、`ShortTermInvestments`、`OtherShortTermInvestments` 核对。不能把未区分流动性的 `MarketableSecurities` 直接视作流动投资。 |
| ROIC 融资债务 | `DebtCurrent`、`LongTermDebtCurrent`、`LongTermDebtNoncurrent`、`ShortTermBorrowings`、`ShortTermDebt`、`OtherShortTermBorrowings`、`CommercialPaper` 核对普通债务。融资租赁用 `FinanceLeaseLiability` 或 `FinanceLeaseLiabilityCurrent`、`FinanceLeaseLiabilityNoncurrent` 两分项。另可按已有规则用 `LongTermDebtAndCapitalLeaseObligationsCurrent`、`LongTermDebtAndCapitalLeaseObligations` 及独立短借核对含租赁口径。合计与组成不重复加总。 |

### 2.4 ROIC 核准边界

```text
历史有效税率 = 年度所得税费用 / 同范围税前利润
NOPAT = 经营利润 × (1 − 历史有效税率)
投入资本 = 合并权益 + financingDebt − 现金及现金等价物 − 流动金融投资
年度 ROIC = NOPAT / ((期初投入资本 + 期末投入资本) / 2)
```

税前利润须为正，税率在 [0, 1] 内，不使用估值假设税率。投入资本保留商誉与长期投资，不另行资本化研发和经营租赁。融资租赁只计一次，不能以普通 `totalDebt` 填补 `financingDebt`。核准依据见 [资产负债表输入](../apps/api/src/modules/financials/balance-sheet-inputs.ts)、[财务健康](../apps/api/src/modules/financials/financial-health.ts) 和 [债务补充](../apps/api/src/modules/financials/apply-debt-disclosure.ts)。

[年度 ROIC](../apps/api/src/modules/financials/annual-roic.ts) 检查公司、期间、币种、申报可用日期、输入版本、适用行业及资本快照唯一性。期初按上期末或匹配的期初快照核准。无有效输入时保留 `missingReasons`，不能跨年借值或按 TTM 替代。

### 2.5 年度 ROIC 历史输入标准化

**税前利润**。标准标签缺失时，接受同一年度、申报、币种及范围下的 `IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments`，要求经营利润加 `NonoperatingIncomeExpense` 等于候选值，且候选值减所得税等于 `ProfitLoss`（缺失时用 `NetIncomeLoss` 核对）。保留候选标签和勾稽事实，不跨版本补数，不改变季度规则。

**流动投资**。主标签不可得时，`AvailableForSaleSecuritiesCurrent` 须与现金及短期投资合计勾稽。没有合计时，仅在现金、该证券、应收账款、存货、非贸易应收及其他流动资产全部存在且加总恰好等于流动资产时采用。不叠加替代标签。

| 顺序 | 融资债务选择 |
|---|---|
| P1 | 优先完整的含租赁披露，例如流动债务总额与含租赁非流动债务，或单独短借与含租赁的长期债务流动及非流动两部分。合计中的租赁不再累加。 |
| P2 | 普通短借、当期到期与非流动长期债务、融资租赁合计。多条完整路径必须一致。比较列缺少总额时，核对原申报和比较列的主要资产负债、已披露债务分项及合并范围，整套选用兼容快照。 |
| P3 | 复用 10-K 资产负债表和债务附注，核对账面余额、到期部分、发行折溢价及租赁范围。没有独立短借及票据事实时，要求流动负债明细完整勾稽并识别到期债务，不生成虚构的零值。 |
| P4 | 必要组成缺失、重分类差异未解、待售负债归属不清或同申报金额冲突时返回 null。 |

**获取和存储**。[公司财务更新](../apps/api/src/modules/company/company.service.ts) 完成常规归一化后，[年度资本补充](../apps/api/src/modules/financials/annual-roic-capital.ts) 仅对十年窗口及期初缺口检查历史申报。若仍需原文，[SEC 服务](../apps/api/src/modules/sec/sec.service.ts) 检索近期和历史索引，按 accession 去重并复用原文缓存，选择缺口及相关比较年度的正式 Inline 10-K。[DEI 命名空间](../apps/api/src/modules/sec/dei.ts) 兼容年、季度和日期版本，仍核对 CIK、报告期及表单。[债务解析](../apps/api/src/modules/financials/debt-disclosure.ts) 仅接受明确的零值变换，包括 SEC numwordsen 的 no 和 zero。

补充快照存入年度 `sources.annualRoicCapital` 和对应期初快照的同名字段。只有年度 ROIC 读取该字段，缺省沿用 `balanceSheetInputs`。不覆盖原财务健康快照，不将年度补充用于季度或 DCF。读取质量接口不联网、不重算其他缓存，无数据库迁移。

## 3. 数据质量与展示边界

### 3.1 年度 ROA 的分子选择与展示

```text
平均总资产 = (期初 Assets + 期末 Assets) / 2
ROA（百分点）= 选定年度净利润 / 平均总资产 × 100
```

[年度归一化](../apps/api/src/modules/financials/normalize-company-facts.ts) 和 [ROA 来源检查](../apps/api/src/modules/financials/roa-scope.ts) 共用 `roaIncome`。以本公司普通年度净利润选定的申报为基准，候选须匹配起止日、accession、申报日、表单、USD 和公司整体范围，排除分部维度。不跨版本拼接。仅改变 ROA 的利润选择，不回写普通净利润，不影响 ROE、Net Margin 或估值。

| 优先级 | CompanyFacts 中的 us-gaap 事实 | 年度详情响应 |
|---|---|---|
| P1 直接合并 | 优先使用 `ProfitLoss`，不再叠加任何归属分项 | `matched` |
| P2 归属加总 | P1 不可得时，以 `NetIncomeLoss` 加 `NetIncomeLossAttributableToNoncontrollingInterest`。亏损按负数计入，明确披露的零有效 | `matched` |
| P3 归母参考 | 没有可配对的少数股东损益时单独使用有效 `NetIncomeLoss`。不假设少数股东损益为零，不要求全资证明 | `parent_reference` |
| P4 缺失 | 无有效分子、同一候选存在冲突金额、两端资产缺失或非正、期间或已存来源无法核对 | `unconfirmed`，年度详情 `roa` 返回 null，不参与绘图和统计 |

**存储与兼容**。沿用 `AnnualFinancial.roa`、`sources.roa` 及可选的 `FinancialPeriod.roaScope`。新计算写入 priority、formula 和 inputs，最后两项依次为期初、期末资产，前面为直接利润或 P2 的两项原始损益。旧缓存没有 priority 时从实际 inputs 识别 P1 或 P3，无须重写历史行。若已存 P2 的组成不完整或版本冲突，不将其数值改标为 P3。历史行不从其他申报补取分项，后续正常归一化时才会使用新取得的 P2 输入。

**展示**。资本回报图沿用原有三条曲线。P3 年度点和采用 P3 的最新值在 Tooltip 提示“采用归母净利润计算，可能与严格合并口径存在差异。”历史平均包含任一有效 P3 样本时同样提示，并说明平均值包含参考口径。合并及参考口径均按未格式化数值参与算术平均和有效样本统计，真实零和负数保留。旧接口若完全没有范围标记则不展示裸数值。无新增图表、开关、明细表或附注解析。

### 3.2 四家公司历史基线

下表来自本地年度记录、公司详情映射及前端年度视图的只读核对。FCF、FCF Margin、Gross Margin、Net Margin、ROE 各有 10/10 个可展示值。ROA 沿用已有数据。KO 的十年均为 P1，其余三家均为 P3。样本中没有自然触发 P2 的年度，使用离线测试验证 P2。

| 公司 | 完整财年窗口 | ROA 展示 | ROIC READY | 已识别的主要缺口（不同年度可能不同） |
|---|---|---|---|---|
| AAPL | FY2017–2026 | 10/10（P3） | 6/10（FY2021–2026） | FY2016–2019 期末短借和租赁范围不足 |
| GOOGL | FY2016–2025 | 10/10（P3） | 4/10（FY2020–2022、2025） | FY2016–2018 期末短借范围不完整，FY2023 含租赁债务存在比较列重分类差异 |
| MSFT | FY2017–2026 | 10/10（P3） | 8/10（FY2019–2026） | FY2016 期末融资租赁不足，FY2017 短借合计小于票据候选 |
| KO | FY2016–2025 | 10/10（P1） | 0/10 | 早期短借、融资租赁和后期待售处置组范围未核准 |

样本年度 NOPAT 有效 40/40。包含最早期初的 44 个资本时点中，流动投资有效 44/44，融资债务有效 23/44。每个年度需要两个连续有效时点，实际 ROIC 有效 18/40。样本随窗口滚动，不作为公司分支或强制覆盖率目标。

## 4. API 组合及状态管理

### 4.1 只读契约与年度匹配

| 接口 | 响应及复用方式 |
|---|---|
| `GET /api/companies/:identifier` | 直接使用父级已加载的 `CompanyDetail.cik / ticker / annual[] / lastFetchedAt`。详情取最近十条年度记录。忽略单期 `financial` 和 `quarterly[]`。 |
| `GET /api/companies/:ticker/valuation/quality` | [quality()](../apps/api/src/modules/valuation/valuation.module.ts) 最多读取十一条年度记录，返回 `annualRoic.results[]` 及状态、原因、政策版本、单位。其他质量字段可依赖估值缓存，年度 ROIC 不以存在 TTM 基准为前提。 |

1. 以当前详情 CIK、ticker 和刷新代次限定响应。质量接口 CIK 可为空，有明确冲突时拒用；为空时核对本次请求标识及可用的 `incomeInputs.cik`，不能跨公司拼接。
2. 以年度行为主，按实际结束日取最近十个完整财年，绘图升序。保留年度行中的空指标。不补造不存在的年份。若整年记录缺失或期间不连续，在相邻真实点间断开，不将前后年份连线。适配非自然财年及 52/53 周财年。
3. 复用 [matchRoic、roicPercent、roicReasons](../apps/web/src/pages/CompanyDetail/utils/roic-presentation.ts)，固定 annual。起止日、财年、币种、年度身份全部一致且唯一才匹配。重复期末或多义记录不任取。不得按下标、FY 文本、接口 asOf 或自然年关联。
4. 仅 READY 且有限的 ROIC 乘 100 **一次**，如 0.125 → 12.5%。其余五种比率的 12.5 已表示 12.5%。先完成唯一匹配，再生成图表按 periodEnd 读取的 `roicValues`。保留状态和原因，不能因一个期间失败丢弃整个序列。
5. 形成只读年度视图，保留原期间、七项可展示值和缺失原因。图表和摘要使用同一组数据。FCF 原值为美元，展示统一用百万美元，除以 1,000,000 仅发生在格式化层。不同币种或已知不可比范围不混算。

### 4.2 请求生命周期

现有 [详情入口](../apps/web/src/pages/CompanyDetail/index.tsx) 管理详情加载及更新，[CompanyResearchSections](../apps/web/src/pages/CompanyDetail/components/CompanyResearchSections.tsx) 管理活动 Tab 并调用 [useEnterpriseQuality](../apps/web/src/pages/CompanyDetail/hooks/useEnterpriseQuality.ts)。两个子模块通过 props 接收同一份质量资源。

| 场景 | 当前行为 |
|---|---|
| 首次打开 | 复用详情及 [API 客户端](../apps/web/src/services/api.ts)。在两个 Tab 的共同父级共享一份 QualityResource，首次访问任一相关 Tab 才启用读取。保持商业模式默认打开。 |
| 切换 Tab | 保留 `destroyOnHidden={false}`，同公司同 revision 共享已加载结果和在途请求。企业质量切换季度不改变竞争优势的年度数据，切回保留原选择。 |
| 切换公司 | 以 CIK 隔离实例，取消旧请求，沿用 AbortController 与 ticker、revision 返回前核对。旧响应晚到不得展示到新公司。 |
| 页面刷新 | 按 V1 详情缓存规则重新读取，质量接口只读。不自动调用 FULL、估值 refresh 或 AI 生成。 |
| 显式更新后 | 跟随父级已刷新详情及传入的 revision 失效质量资源。区分详情重载计数与传给研究区的刷新代次。新质量结果到达前不混用旧 ROIC。未访问相关 Tab 时延迟读取。 |
| 局部失败 | 质量加载中、读取失败、无有效值和不适用分别提示。只影响 ROIC。详情无数据时仍展示三个固定提示部分。 |

## 5. 前端模块设计

### 5.1 页面组合

在商业模式之后、企业质量之前加入 `competitive-advantage`，显示“竞争优势”。沿用现有 Tabs、Card、Space 和响应式栅格，无独立路由，不迁移或删除 V1 图表。模块入口顺序组合四个区域。

| 区域 | 数据与组件职责 |
|---|---|
| 盈利能力 | 一个年度视图驱动四图、最新值、历史均值和有效样本数。无期间、年限或季度选择器。 |
| 利润来源 | 按 PRD-V2 §3.2 固定展示真实差异化、可感知差异化、低成本、转换成本和进入壁垒五组问题。 |
| 行业竞争结构 | 按 §3.3 展示竞争者及集中度、价格竞争、进入与替代、上下游议价和企业位置。 |
| 竞争优势持续时间 | 按 §3.4 提示优势来源与强度、衰退因素及持续时间、与增长阶段及安全边际假设的关系。 |

后三组问题按稳定键、标题和中文问题列表组织为本地常量，统一渲染。无需接口、个人输入框、评分或自动结论。用户自行在研究报告记录判断，不向估值写入任何假设。

### 5.2 盈利能力

| 桌面位置 | 展示 | 复用与差异 |
|---|---|---|
| 左上 | FCF 柱状图 | 复用现金流年度数据及格式化。现有现金流图是折线，新增轻量单系列柱图，零轴可见，负数向下，真实零有读数，缺失不画柱。 |
| 右上 | FCF Margin 单折线 | 仅配置 fcfMargin，不带现金转化率。 |
| 左下 | Gross Margin、Net Margin 双折线 | 同一百分比轴，不附带营业利润率或 V1 切换器。 |
| 右下 | ROIC、ROE、ROA 三折线 | 复用 ROIC 显示转换和年度 ROE、ROA 指标定义。独立保留三条图例。 |

- 桌面两列两行，窄屏按上述顺序单列。复用 [FinancialTrendChart](../apps/web/src/pages/CompanyDetail/components/financial/FinancialTrendChart.tsx) 的年度模式、`retainEmptyPeriods`、`includeFiscalYear`、悬停和孤立点。复用现有断线规则，任一端为空或相邻年度期末相距超过 400 天时不连线。FCF 传入 `bars`，保留其余图表默认折线模式。
- 参考 [现金流](../apps/web/src/pages/CompanyDetail/EnterpriseQuality/CashFlow/components/CashFlowCharts.tsx)、[现金流质量](../apps/web/src/pages/CompanyDetail/EnterpriseQuality/CashFlow/components/CashFlowQualityChart.tsx)、[利润率](../apps/web/src/pages/CompanyDetail/EnterpriseQuality/Profitability/components/ProfitabilityCharts.tsx)、[资本回报](../apps/web/src/pages/CompanyDetail/EnterpriseQuality/Profitability/components/RoicPresentation.tsx) 的系列配置。复用 [指标标题与 Tooltip](../apps/web/src/pages/CompanyDetail/components/financial/Metrics.tsx) 和 [指标定义及格式化](../apps/web/src/pages/CompanyDetail/utils/financial-analysis.ts)，避免整块嵌入带有 V1 控件的页面。
- **最新值**取窗口最后一个完整财年，缺失时显示 —，不得回溯到更早有效年。Tooltip 显示实际起止日、单位、口径及可用的缺失原因，不推造来源链接。
- **历史平均**逐指标取同一窗口内有效、可比的有限值算术平均。先求和除以有效数量，最后格式化。真实零和负值计入。展示有效财年范围及 n/N（有效数 / 实际年度行数），悬停样本数可查看有效财年。n=1 保留单样本提示，n=0 显示 —，不计算均值。
- **逐年数据**通过悬停图表中的柱或数据点查看。ROIC 全空仍保留名称、摘要行及“暂无可用数据”，其他系列继续绘制。区分获取失败与成功读取后全空。

## 6. 主要实现文件

前端路径相对 `apps/web/src/pages/CompanyDetail/`。

| 文件 | 职责 |
|---|---|
| [CompetitiveAdvantage/index.tsx](../apps/web/src/pages/CompanyDetail/CompetitiveAdvantage/index.tsx)、[research-prompts.ts](../apps/web/src/pages/CompanyDetail/CompetitiveAdvantage/research-prompts.ts) | 入口、盈利能力和三组固定问题 |
| [Profitability/index.tsx](../apps/web/src/pages/CompanyDetail/CompetitiveAdvantage/Profitability/index.tsx)、[annual-view.ts](../apps/web/src/pages/CompanyDetail/CompetitiveAdvantage/Profitability/annual-view.ts)、[MetricSummary.tsx](../apps/web/src/pages/CompanyDetail/CompetitiveAdvantage/Profitability/MetricSummary.tsx) | 四图及摘要、年度筛选与匹配、统计和缺失说明 |
| `components/CompanyResearchSections.tsx`、`EnterpriseQuality/index.tsx` | 共享资源，保留企业质量期间状态及收入明细刷新信号 |
| `hooks/useEnterpriseQuality.ts`、`utils/roic-presentation.ts` | 从企业质量上移到公司详情公共层，更新原有调用方及测试 |
| `components/financial/FinancialTrendChart.tsx` | 复用图例、坐标轴和原始值提示，增加可选单系列柱状展示 |
| [财务契约](../packages/shared/src/index.ts)、[详情映射](../apps/api/src/modules/company/company.service.ts)、[范围检查](../apps/api/src/modules/financials/roa-scope.ts) | 年度详情的只读 ROA 范围标记。列表、季度及数据库结构不变。 |
| [范围测试](../apps/api/tests/roa-scope.spec.ts)、[竞争优势测试](../apps/web/tests/competitive-advantage.test.ts)、[财务展示测试](../apps/web/tests/financial-analysis.test.ts)、[资本回报测试](../apps/web/tests/roic-presentation.test.ts) | 来源匹配、年度展示、入口及兼容性 |

## 7. 测试与验收

| 验收项 | 输入与预期 |
|---|---|
| 七项指标 | 从同年事实独立核对 OCF 减现金 CapEx、三项利润率、历史税率及 NOPAT、两端资本、权益与资产平均值。负 CapEx、收入非正、缺少任一余额及异常税率不得形成虚假结果。生产前端不实现复算。 |
| ROA 范围 | 验证 P1 优先、P2 正负及真实零、错期和错申报不拼接、P3 参考标记与混合均值提示、P4 缺失，以及旧缓存兼容性。 |
| ROIC | 用 AAPL、MSFT 验证部分年度，用 GOOGL 验证跨年断线及孤立点，用 KO 验证全空。另用夹具验证中间缺失、无整行、重复期末及 NOT_APPLICABLE，检查图例、原因与其他曲线。 |
| 单位及统计 | API ROIC 0.125 与 ROE 12.5 均展示 12.5%。FCF 美元转换一次。序列 0、−3、6、null 的均值为 1，n/N 为 3/4，最新值为空。全空及仅一项有效分别验证。 |
| 年度匹配 | 打乱接口顺序、同年不同起止日、不同币种、短历史、非自然年、53 周财年、年度与 Q4 同日。十年首期有期初快照时可核准，缺失时不借期末值。 |
| 页面与状态 | 首访任一相关 Tab、频繁切换、旧公司慢响应、页面刷新、更新后的 revision 和质量接口失败。确认无重复读取、无跨公司数据、无额外 AI 任务，三个问题区域不依赖财务请求成功。 |
| 回归 | 企业质量年度及季度图表、商业模式、管理层、估值手动参数、研究报告及既有更新行为不变。竞争优势无年限切换、保存入口或自动投资判断。 |

回归命令为 `npm test`、`npm run typecheck`、`npm run lint`、`npm run build`。使用已有年度缓存核对七项指标、有效样本和期间。浏览器离线验收复用真实缓存响应，模拟请求乱序和更新完成后的 revision 变化，无需执行真实 FULL 或触发付费任务。

## 8. 后续数据质量任务

- **已确定**。ROIC 保留正式展示位置，缺失时按实提示。剩余历史缺口须取得可勾稽的披露后再纳入，不根据四家公司名称决定计算或展示。

## 9. 财务分析（Financial Analysis）技术设计

**状态：已实现。** 依据 PRD-V2 §2、§4、§5.4、§7–9。公司详情第三个一级 Tab 已由财务分析替换 Enterprise Quality。财务分析复用年度财务快照和年度研究，个人判断留给研究报告。本节不改变竞争优势、资本配置、财务公式或估值政策。

### 9.1 数据链路与读取边界

| 现有入口 | V2 使用方式 |
|---|---|
| [公司详情](../apps/api/src/modules/company/company.service.ts) `GET /api/companies/:identifier` | 复用父级 `detail.annual[]`，承载成长性、利润表、财务健康。只扩展年度详情的可选字段，列表、季度和单期摘要不变。 |
| `GET /api/companies/:cik/revenue-breakdown` | 复用现有折叠原表、披露期间、SEC 来源和刷新信号，位于 CAGR 汇总表之后、成长来源之前，见 §9.7。 |
| [年度研究](../apps/api/src/modules/ai-research/annual-research.service.ts) `GET /api/companies/:cik/annual-research` | 同一份最新适用正式 10-K 结果供成长来源和风险分析读取，按业务块状态独立展示。 |

沿用 §4 的公司隔离和年度排序规则。按实际起止日、完整财年身份和币种核对，最近十年按时间升序展示，兼容非自然年、52/53 周财年。短历史只列实际财年，缺指标保留年度位置，缺整期断线。无季度或年限切换。财务分析不额外请求估值质量接口，竞争优势仍使用原有 ROIC 读取路径。

首次进入时按 CIK 与研究区 revision 共享年度读取及在途请求。切 Tab 保留已加载数据和显示模式，切公司释放旧请求并拒绝迟到响应。显式更新完成后使用父级重载的详情，并随新 revision 重读年度研究和收入明细。研究失败不阻断财务图表，财务数据缺失不隐藏有效研究及固定提示。打开、切换、刷新均不触发生成任务。

### 9.2 成长性（Growth）

**现有字段与展示。** 复用 [年度归一化](../apps/api/src/modules/financials/normalize-company-facts.ts) 和 `FinancialPeriod`。金额图同轴展示 `revenue`、`netIncome`，同比图同轴展示 `revenueGrowth`、`netIncomeGrowth`。金额由 USD 格式化为百万美元，同比字段已是百分点。净利润沿用现有净利润序列，不借用 ROA 的合并利润选择规则。EPS 继续服务列表及 PE/PEG。

**后台增长规则。** 复用现有可比性判断及同比结果。新增 CAGR 在完整年度序列上计算，先取基期和中间年度，再执行现有 `annual.slice(-10)`。表格以当前最新完整财年为统一终点，行是 Revenue、Net Income，列是 3Y、5Y、10Y，顶部注明单位 %。不退到更早的有效终点。

| 项目 | 有效条件与返回 |
|---|---|
| YoY | 可比上年同期为正，沿用 `(本期 / 上期 − 1) × 100`。正转负保留真实负增长并提示亏损，正转零为 −100%。零或负基期、由亏转盈标记不适用，缺期或口径未核准显示缺失及原因。 |
| CAGR | `((期末值 / 基期值)^(1/n) − 1) × 100`。逐一检查 4、6、11 个完整财年均连续、唯一、可比、有限且为正。任一年度非正则不适用，不取绝对值。中途断档、重述冲突或缺少基期返回缺失。 |
| 口径变化 | 按报告日和财年链判断相邻关系，不按数组距离推算。沿用相同指标、范围和货币要求。跨营收标签继续要求至少两个可比重叠期一致且无冲突，不能直接拼接新旧收入确认口径。 |

现有 `revenueCagr3y/5y` 的端点计算不能单独证明中间年度可比。复用后台幂运算与现有结果前核对完整窗口，V2 输出经检查的六个值。保持 V1 原字段及 EPS、FCF、估值增长假设不变。前端不复算 CAGR，也不从已舍入同比反推第十一年。

**成长来源。** 读取 `record.blocks.performance.data` 中 10-K Item 7 的经营回顾，分别组织收入变化与利润变化。销量、价格、产品组合、新产品及市场、份额、收购剥离、汇率和成本费用仅按实际披露展示。只有原文量化的贡献才列金额或比例及对应期间。保留事实、计划和预期的区别，不能把业务增长额直接解释为某个因素的贡献。

现有条目为文本，未必有归因字段。已有明确归属时分组，复合或未分项披露的原因保留原意，无法确认的分解明确注明，不按关键词猜测、重复归因或强制凑数。若现有摘要不足，后续仅在既有年度显式更新路径处理，浏览时不补生成。成长性内部不再单列成长质量问题。

### 9.3 收益性（Profitability）

**标准化。** 在现有年度归一化中复用 CompanyFacts 及利润表取数。按公司、完整起止日、币种、合并范围、申报版本匹配，优先同一 accession 的同口径事实。不同版本未勾稽、分部与合并混用、重复或冲突未解时，相关新增字段留空。金额保留原始值和来源，统一为正数表示费用支出，明确披露的冲回保留反向影响，不机械取绝对值。

| 行项目 | 年度字段或新增键 | 选择与计算 |
|---|---|---|
| Revenue | `revenue` | 复用核准营收，作为本列分母。 |
| Cost of Revenue | `costOfRevenue` | 复用毛利润取数中的 `CostOfRevenue`、`CostOfGoodsAndServicesSold` 等适用合计，替代标签不相加。 |
| Gross Profit | `grossProfit` | 复用已披露毛利润或现有同范围收入减销售成本结果。 |
| SG&A | `sga` | 优先 `SellingGeneralAndAdministrativeExpense`。合计缺失且分项完整、互斥时才相加 `SellingAndMarketingExpense` 和 `GeneralAndAdministrativeExpense`。 |
| R&D | `researchAndDevelopment` | 采用单列 `ResearchAndDevelopmentExpense`。未单列、已包含于其他费用且无法分离时留空并说明，不当作零或再次扣减。 |
| Other Operating Expenses | `otherOperatingExpenses` | 优先核对 `OtherCostAndExpenseOperating` 等披露的适用范围。其他收益净额、重组分项、营业费用总额均不能直接代替该行。 |
| Operating Income | `operatingIncome` | 沿用经营利润，作为费用勾稽终点，不用推导结果覆盖。 |
| Net Income | `netIncome` | 与成长性使用同一年度净利润。 |

新增费用合计缺失时，仅允许完整、同范围且互斥的分项汇总。其他营业费用仅在确认营业利润桥接中没有未分离的其他收益、重复费用或未知调整，且原披露能解释剩余项目时，才可使用 `Gross Profit − SG&A − R&D − Operating Income`。该式要求各项可独立取值。缺研发数据不能省略该项，差额恰为零也不能证明已披露为零。保留推导输入、依据及异常原因，不为使表格平衡反推未知费用。

**展示。** 仅一张表，按上表顺序排列，实际财年为列，强调毛利润、营业利润、净利润。仅提供金额与百分比模式，默认百分比。金额顶部注明百万美元，百分比顶部注明营业收入为 100%、单位 %，单元格只显示数字。后台按同年 `金额 / Revenue × 100` 返回百分点，营收非正或缺失时该列百分比不可用，金额仍可读。保留真实零、负利润和费用冲回，缺失显示 `—`。无附加图表或编辑器。

### 9.4 财务健康（Financial Health）

复用 [六项指标卡片](../apps/web/src/pages/CompanyDetail/FinancialAnalysis/FinancialHealth/index.tsx) 及最新完整财年来源说明。最新年度缺项不以历史值替代。

| 指标 | 保留口径 |
|---|---|
| `cashAndShortTermSecurities` | 现金及现金等价物加已核准且无重叠的流动有价证券，缺任一组成或勾稽不足则缺失。 |
| `totalDebt` | 已核准的流动及非流动有息债务，排除明确融资租赁，不能替换为 `financingDebt`。 |
| `netDebt` | `totalDebt − cash`，Tooltip 明示仅扣现金及现金等价物，不扣证券或长期投资。 |
| `currentRatio`、`debtToEquity`、`interestCoverage` | 分别沿用流动资产 / 流动负债、总债务 / 股东权益、营业利润 / 核准利息费用。沿用既有分母适用性及来源校验，不用净利息、现金付息或 TTM 替代年度费用。 |

**两张图。** 现金储备与有息债务图改用核准现金证券合计、总债务两条金额线。财务比率图移除全部对比，默认 Current Ratio，仅切换 Current Ratio、Debt / Equity、Interest Coverage，单位为倍。沿用年度断线规则。

**嵌套来源兼容。** [healthRatios](../apps/api/src/modules/financials/health-ratios.ts) 在读取时重新校验净债务。当前仅识别直接 `items`，部分 `sources.totalDebt` 为 `calculated` 且证据在 `inputs[].items`。在原校验处兼容已知计算来源结构，要求所有必要分支非空、无冲突且逐项匹配期末、USD、快照 accession 和 filed。保留原政策版本、缺债状态、现金来源和有限值检查。不得扁平化后丢弃失败分支、重复加总或直接信任已存净额。仅修复读取，不重写财务记录，不扩展融资债务核准或修改 DCF、ROIC。

### 9.5 风险分析（Risk Analysis）与年度研究复用

- 从 [管理层风险组件](../apps/web/src/pages/CompanyDetail/Management/Risks/index.tsx) 复用年度读取和 SEC 链接。仅显示最新适用 10-K Item 1A 的 `record.blocks.risks.data.groups[].findings`，保持披露顺序，合并完全重复文本，保留具体对象、条件和可能影响。统一文本列表，不显示分类卡片或季度更新。
- 两个 AI 区域均核对 CIK、报告期、申报标识和来源，展示实际财年及 SEC 原文入口。年度基准未确认或与最新申报冲突时明确提示，不将旧摘要冒充新年度。整体 PARTIAL 时仍展示各自有效块。区分加载中、未生成、读取或生成失败、有效但无可展示条目，不据此断言不存在风险。
- [现有组合 Hook](../apps/web/src/pages/CompanyDetail/Management/hooks/useFilingResearch.ts) 同时读取三类申报。单资源读取与在途复用已移至详情层 hooks/useAnnualResearch.ts 和 hooks/read-request.ts，财务分析只调用 [fetchAnnualResearch](../apps/web/src/services/api.ts)。保留既有年度缓存读取、有效修订与局部失败保护，不为页面重排修改历史生成身份。

**个人思考。** `FinancialAnalysis/index.tsx` 在风险分析之后挂载 `PersonalReflection.tsx`。按 PRD-V2 §4.5 使用单一 Card、纵向 Space 和有序列表，依次展示成长性、收益性、财务健康、风险分析各四个问题。无嵌套卡片、编辑状态或数据请求，年度研究缺失时仍展示。风险分析内部不再单列研究方向。

### 9.6 契约、存储及旧缓存

优先复用 [年度记录](../apps/api/prisma/schema.prisma) 的 `sources` JSON 和 [FinancialPeriod](../packages/shared/src/index.ts) 的年度可选扩展方式。新增 `annualAnalysis?`，仅由详情年度映射返回，不加入全局必填财务指标集合，不增加表、独立接口或缓存。

| 层级 | 实现内容 |
|---|---|
| `sources.annualAnalysis` | 按版本保存新增费用的标准化金额、直接披露或组合依据及增长窗口结果。沿用来源事实的 concept、单位、期间、accession、filed 等信息。CAGR 记录基期、终期、窗口检查及失败原因，无需复制整份历史财报。 |
| `annualAnalysis.growth` | 按 `revenue / netIncome` 和 `3y / 5y / 10y` 返回可空百分点、基期及原因。已有同比数值仍取原字段，补充必要的不可比或不适用说明。 |
| `annualAnalysis.incomeStatement` | 八行共用稳定键。四项已有金额直接引用年度字段，四项新金额来自标准化费用。返回各行可空营收占比和精简来源说明，不重复存储显示值。 |

旧快照无扩展键时，已有年度金额、同比和健康指标继续可读。能由缓存完整核验的窗口及已有行占比通过同一后台函数生成，缺十一年基期或费用证据则保持缺失。正常显式财务更新时写入新结果，读取不补采、不写库、不触发批量重建。收入明细和 AI 结果沿用各自原有存储及版本，不混入年度财务 JSON。

### 9.7 迁移边界及预计文件

1. 新模块通过组件测试后已原位切换。保留旧组件及回归测试，不再挂载旧入口。收入明细按 PRD-V2 §4.1 保留一个默认折叠原表，置于成长来源之前，不补齐十年、不提前删除。
2. 资本回报率、FCF 和 FCF Margin 继续由竞争优势展示。营业利润率由百分比利润表承接。保留 EPS、OCF、CapEx、现金转化率、季度数据、质量接口与其他调用方。旧组件仅在调用方迁移、回归通过后移除。
3. 年度经营回顾、风险读取迁移完成后，按管理层改造进度协调旧视图下线，保留资本配置。检查 [增量任务规划](../apps/api/src/modules/ai-research/incremental-research.service.ts) 中年报、季报、重大事项任务及其他调用方。仅在对应视图下线且确认无剩余业务依赖后，从 FULL 的新增付费任务范围排除专属任务。不能仅隐藏前端，也不能提前停用仍在使用的读取或生成。保留年度统一研究、财务所需 10-Q、原文、证据、历史摘要、任务和 Usage。管理层其他功能和个人报告结构不在本节实现。

| 实现范围 | 文件及职责 |
|---|---|
| 后台，修改 | `apps/api/src/modules/financials/normalize-company-facts.ts` 归一化及截取前计算，`financials/health-ratios.ts` 嵌套来源校验，`company/company.service.ts` 年度映射。在 financials 内新增 `annual-analysis.ts` 封装可测试的窗口与费用规则。 |
| 共享契约，修改 | `packages/shared/src/index.ts` 新增年度可选结构。沿用现有数据库、CompanyFacts 获取及年度写入路径。 |
| 前端，新增 | 在 `apps/web/src/pages/CompanyDetail/FinancialAnalysis/` 下建立 `index.tsx`，按 `Growth`、`Profitability`、`FinancialHealth`、`RiskAnalysis` 组织入口。 |
| 前端，迁移与复用 | `components/CompanyResearchSections.tsx`、`FinancialAnalysis/Growth/components/RevenueBreakdown.tsx`、`FinancialAnalysis/FinancialHealth/`、`components/financial/Metrics.tsx`、`Management/hooks/useFilingResearch.ts`、`Management/Risks/index.tsx`。复用 `components/financial/FinancialTrendChart.tsx` 和竞争优势年度断线逻辑，公共代码不得反向依赖旧入口。 |
| 验收与联动 | 在 `apps/api/tests/` 和 `apps/web/tests/` 补充对应测试。旧视图正式下线时才按依赖核查结果调整任务选择及测试，不改模型调用或财务更新链路。 |

### 9.8 已知数据缺口

下表为本次只读调研基线，AAPL、MSFT 为 FY2017–2026，GOOGL、KO 为 FY2016–2025。数量是年度详情可用年数，费用另按本地 CompanyFacts 候选核对，不作为程序条件或强制覆盖目标。

| 指标（最多 10 年） | AAPL | GOOGL | MSFT | KO |
|---|---:|---:|---:|---:|
| 营收、毛利润、营业利润、净利润、净利润同比、流动比率（各项） | 10 | 10 | 10 | 10 |
| 营收同比 | 10 | 10 | 10 | 9 |
| 现金及流动证券合计 | 0 | 9 | 9 | 6 |
| 总债务、债务权益比（各项） | 4 | 3 | 4 | 5 |
| 净债务 | 4 | 3 | 4 | 0 |
| 利息保障倍数 | 0 | 1 | 1 | 1 |

- 历史基期有收入标签切换或重述差异，特别是 MSFT FY2016 和 KO FY2015。已有金额不足以证明 10Y CAGR 可比。
- 四家销售成本及 SG&A 合计或分项均有十年候选。KO 未找到独立 R&D 标准事实。另三家仅用毛利减 SG&A 和研发与营业利润勾稽，分别有 AAPL 10 年、GOOGL 7 年、MSFT 9 年相符，不能直接将未解释差额归入其他费用。
- KO FY2019–2023 有已存净债务但嵌套证据未通过读取检查。AAPL 缺流动证券合计核准，历史短债及租赁范围存在缺口，利息保障倍数受估值缓存同期间利息费用覆盖限制。仅处理 §9.4 的兼容问题。
- 调研时仅 GOOGL 有有效统一年度研究（FY2025 经营表现 16 条、风险 39 条）。其余样本用于检验未生成状态，不因缺摘要自动调用 AI。

### 9.9 实施顺序与验收

| 顺序 | 实施与验证 |
|---|---|
| 1. 年度增长 | 核对四家公司最新财年及第十一年基期。测试 4/6/11 期、少一期、断档、53 周、跨标签重述、零基期、转亏、扭亏及中间亏损。确认仅展示十年且百分比不重复乘 100。 |
| 2. 费用与契约 | 同申报合计优先、完整分项相加、合计与分项共存、重复研发、冲回、未披露、跨申报冲突、无法解释差额、收入非正及旧 JSON 均有测试。核对源金额与推导来源。 |
| 3. 成长与收益页面 | 验证两图、CAGR 表、单份折叠收入原表、固定提示、八行两模式、单位与断线。检查无历史区间切换、重复图表或记录入口。 |
| 4. 财务健康 | 对照 KO 五年嵌套证据和直接披露样本，混合申报、空分支、日期或单位不符必须拒绝。核对六卡、两条金额线及三个单选比率，回归 DCF、ROIC。 |
| 5. 年度研究 | 用已有缓存及离线夹具验证有效、局部失败、未生成、旧年报、空条目、跨公司慢响应及更新后失效。两区共享读取，来源可追溯，无季度风险或新增付费请求。 |
| 6. 切换与回归 | 新模块验收后替换入口。核对六个一级 Tab 顺序、商业模式默认、收入明细不重复、竞争优势、资本配置、PE/PEG、DCF 手动参数及用户报告。用 Mock 检查 FULL 只计划有实际依赖的研究，不重生成有效缓存。 |

### 9.10 实施及离线验证结果

四家样本仅使用本地 CompanyFacts 快照。核对 CIK、实际财年、申报来源和已有利润表金额后，事务内仅为 40 条年度记录补充 `sources.annualAnalysis`，未改变原有金额或数据库结构。新采集数据在归一化时自动产生同一结构。以下 CAGR 单位为 %，依次为 3Y / 5Y / 10Y，费用覆盖按有效年度计。

| 样本 | 营收 CAGR | 净利润 CAGR | 销售成本 / SG&A / R&D / 其他营业费用 | 净债务 |
|---|---|---|---|---|
| AAPL | 7.70 / 5.53 / 8.30 | 10.87 / 6.90 / 11.21 | 10 / 10 / 10 / 0 | 4 |
| GOOGL | 12.51 / 17.15 / 18.31 | 30.14 / 26.83 / 23.24 | 10 / 10 / 7 / 0 | 3 |
| MSFT | 16.12 / 14.57 / 13.79 | 22.72 / 16.90 / 20.61 | 10 / 10 / 9 / 0 | 4 |
| KO | 3.69 / 7.75 / — | 11.16 / 11.09 / 5.95 | 10 / 10 / 0 / 6 | 5 |

- 收入、毛利润、营业利润、净利润均为 10 年。KO FY2015 缺可用标准营收基期。GOOGL FY2017–2019、MSFT FY2017 的研发费用有候选，但独立费用范围勾稽不足。KO 缺单列研发费用。表中 0 表示可用年数为零，金额仍缺失。其他费用推导要求营业费用合计与单列其他费用共同印证。
- §9.4 仅改变读取校验，KO FY2019–2023 净债务恢复。其余健康指标维持 §9.8 基线。
- 年度经营表现和年度风险已迁移。经营表现沿用原有事实、计划和预期条目，收入及利润驱动分别给出阅读提示，未结构化的复合披露保持原文含义。原管理层经营分析、风险及重大事项视图已退出导航。年度读取由财务分析按需订阅，历史记录保留。自动任务范围见 §10.6。
- 按 §7 执行自动化回归。浏览器用本地详情、收入明细和年度研究响应验证交互，更新使用模拟状态，不触发真实 FULL。

## 10. 管理层（Management）技术设计

**状态：已实施。** 对应 [PRD-V2 §5](PRD-V2.md#5-management--管理层)。保持公司详情一级导航不变。复用现有 Management 二级 Tabs 和挂载行为，首次进入按下表第一项打开。

| 顺序 | 二级 Tab | 数据与职责 |
|---|---|---|
| 1 | 薪酬与利益一致性 | 同一份年度 DEF 14A 的薪酬汇总表、管理层实益持股表及 PRD-V2 §5.1 三个固定问题 |
| 2 | 资本配置 | 原样挂载 V1 的 CapitalAllocationContent，保留财务与年度研究输入 |
| 3 | 诚信与公司治理 | PRD-V2 §5.3 四组固定问题及 10-K、DEF 14A 原文入口 |

### 10.1 正式代理声明选择及身份校验

复用 [SecFilingsService](../apps/api/src/modules/sec/sec-filings.service.ts) 的 Submissions、SEC 限流客户端、同文件在途请求合并和原文存储。[申报身份规则](../apps/api/src/modules/sec/filing-identity.ts) 支持代理声明日期特例。[候选选择](../apps/api/src/modules/proxy-statement/proxy.service.ts) 和 [正文校验](../apps/api/src/modules/sec/proxy-identity.ts) 独立于 10-K、10-Q、8-K 研究发现，共享文件获取能力，不把 DEF 14A 纳入 AI 研究类型或年报后的季度窗口。

1. 仅在单公司 FULL 中读取当次已刷新的 Submissions。精确匹配正式 `DEF 14A`，按 filingDate 倒序，按 accession 去重。排除初步、补充和修订材料，不把不同申报拼接成一份文件。
2. 在正文开头的会议通知中确认年度大会表述，仅明确识别为特别会议时跳过。仅检查 recent 清单，不为代理声明拉取历史分页。清单不足、同日候选无法区分或更晚文件读取失败时，标记无法确认最新文件。不能因新文件缺一张表就回退旧年度。
3. 核对 Submissions 所属 CIK、accession、主文件名、官方 Archives 路径及正文中的申报人和文件类型。允许代理提交方的 accession 前缀不同于公司 CIK。正文身份冲突时禁止发布。文件来源 URL 由可信元数据构造，不接受客户端传入的下载地址。
4. `filingDate` 是申报日。DEF 14A 的 `reportDate` 可以为空或晚于申报日，只有会议通知明确支持时才展示为股东大会日。薪酬年度取表内年度，持股时点取对应引言的 as of 日期，无法确认时提示查阅原文，例外日期保留在原说明中。不得用申报日、会议日或 10-K 期末替代。其他表单原有日期及正文校验保持不变。

### 10.2 两张表的确定性识别

借用 [收入明细解析器](../apps/api/src/modules/revenue/parser/table-core.cjs) 的 Cheerio 遍历、表格位置和原始顺序记录方式。其收入概念、维度、金额换算和同比逻辑不适用于代理声明。[表格解析器](../apps/api/src/modules/proxy-statement/parser.ts) 只读 HTML，不使用 AI 或固定表号。

| 目标 | 正向证据 | 排除或保留规则 |
|---|---|---|
| Summary Compensation Table | 标题或邻近引言，姓名与主要职位、年度、多种薪酬组成、总额等组合表头，正文存在高管和年度数据行 | 排除目录引用、董事薪酬、股权授予明细、薪酬与绩效对比表。允许列名差异和各人年度数不同 |
| Beneficial Ownership | 持股章节及披露时点，姓名、实益持股份额或比例，董事、高管、管理层分组或合计行等对象证据 | 仅含外部主要股东的表不作为管理层表。同表保留机构、个人、分组及合计全部行，分表只取管理层对应表。保留各类股份、投票权、潜在股份和说明列 |

- 仅对匹配副本规范化空白、零宽字符及拆行标题。结合章节锚点、相邻说明、多层表头和数据行交叉确认。不得仅凭单个英文标题、固定列数、表格大小或出现顺序选表。
- 分别判定两张表。多个候选均合理且无法唯一定位时，该表返回无法识别。当前不自动拼接分页续表，含嵌套表的候选拒绝展示。缺少表格不能推断未持股或没有薪酬。
- 保留行列次序、原始标签、数值字符串、币种及单位、换行、上标和分组。使用占位网格校验 `rowspan`、`colspan`，跨格只保留一个起始单元格。处理仅属当前表的行和单元格，避免嵌套布局重复取值。仅在确认无语义且不破坏跨度时忽略排版空行。
- 按相邻内容块、连续编号、星号及章节边界收集附注，保留可识别的薪酬假设小表和字母注释。无附注或上标数字无法对应时提示核对原文，不自动补写。保留星号、破折号、零、括号、`<1%`、`N/A`。解析与存储阶段不重算持股比例、薪酬总额或换算单位。

### 10.3 只读接口与结构化契约

新增 `GET /api/companies/:cik/proxy-statement`。要求 10 位 CIK，响应见 [共享契约](../packages/shared/src/proxy-statement.ts)。已知公司未采集时返回可展示的缓存状态，未知公司沿用现有错误约定。GET 不联网补采、不解析原文、不写缓存、不创建任务。

| 响应字段 | 类型与含义 |
|---|---|
| `cik / status / checkedAt / reason` | 公司、整体状态、最近检查时间及原因。日期时间沿用现有 ISO 格式，未知值为 null |
| `annualUrl` | 当前申报清单的正式 10-K 链接，缺失时尝试已有年度发现缓存 |
| `filing` | 可空。包含 formType、accessionNumber、primaryDocument、sourceUrl、filingDate、reportDate、meetingDate。已定位申报但解析失败时仍可提供可信原文入口 |
| `sourceHash / parserVersion` | 有效文件的原文哈希（未取得为 null）和当前解析版本 proxy-v2 |
| `compensation / ownership` | 分别返回 `{ status, reason, table }`。仅有效表携带内容，另一张表的失败不影响读取 |
| `table` | 表格类别、披露引言、实际年度列表或持股时点、原表索引（从 0 开始），单位随引言及表头保留、按原序排列的 rows、notes 及必要警告 |
| `rows[][]` | 起始列、表头或数据格、rowSpan、colSpan、有序文本片段。片段仅允许文本、换行和上标等有限类型 |
| `notes[]` | label、text、sourceBlock（正文块索引）和可选的补充表 rows，按原顺序折叠展示 |

**状态约定。** 整体未采集为 `NOT_FETCHED`，确认无适用文件为 `NOT_APPLICABLE`，未确认最新身份或版本失效为 `STALE`。两表有效为 `READY`，仅一表有效为 `PARTIAL`。单表分别使用 `READY / MISSING / UNRECOGNIZED / NOT_APPLICABLE / FAILED`，区分已核对未找到、候选不明、明确不适用及技术错误。两表均无结果时保留各自原因，技术失败标为 `FAILED`，其他情况标为 `UNAVAILABLE`。不把未执行的解析记为未披露。

### 10.4 FULL 更新及文件缓存

| 步骤 | 处理 |
|---|---|
| 发现 | 接入 [公司更新编排](../apps/api/src/modules/ai-research/company-update.service.ts) 的显式 FULL。复用当次 Submissions 和公司任务租约，不依赖年度 AI 是否成功，不新增定时任务 |
| 获取 | 复用现有按 CIK、accession、primaryDocument 隔离的文件目录及 `<hash>.html.gz`。命中时核对申报身份和原文哈希，未命中才获取必要主文件。缓存损坏不可直接使用 |
| 解析 | 结构化 JSON 与原文同目录，以原文 hash 和 parserVersion 区分，内容记录完整申报身份。相同输入及版本复用既有结果，解析器升级仅重读已缓存 HTML。部分成功时保留有效表，不因切 Tab 重试 |
| 发布 | 沿用原子写入，先写对应版本结果，再更新公司级最新检查索引。发布前通过原任务租约核对归属。公司目录下的 proxy-statement.json 只指向本次检查结果。读取时复核公司、申报、hash 和版本，防止跨公司或过期响应覆盖 |
| 失败 | 新文件获取或解析失败时保留旧文件及结果，单独记录本次目标、状态和原因。旧表不填入新申报。通过现有更新状态反映局部失败，不阻断财务、收入明细和年度研究，后续显式更新可重试技术失败 |

首版使用现有文件存储和更新状态，不新增数据库表或迁移。结构化文件不写入收入明细、年度财务记录或 AI 摘要。解析版本变化不得改写旧结果的生成身份。

### 10.5 前端组合与安全渲染

- `Management/index.tsx` 按 §10 顺序组合三个 Tab。薪酬和治理共用一次代理声明读取，按 CIK、revision 隔离，复用 [请求合并与释放机制](../apps/web/src/pages/CompanyDetail/hooks/read-request.ts)。显式更新后重读，切换公司取消旧订阅并拒绝迟到响应。
- `CompensationAlignment/index.tsx` 依次展示高管薪酬、实益持股及固定问题。两个表分别展示实际期间、申报日期、单位、SEC 原文、脚注及状态。复用 [收入明细](../apps/web/src/pages/CompanyDetail/FinancialAnalysis/Growth/components/RevenueBreakdown.tsx) 的动态展示思路和横向滚动方式，使用专属 `ProxyDisclosureTable` 按原表行列渲染，保留多层表头及跨度，不增加图表、占比和评分。
- 后端仅输出白名单结构化文本。前端用 React 文本节点及语义化 `table / th / td / sup` 与文本换行 渲染，限制跨度为表格范围内的有效整数。禁止注入原始 HTML、脚本、样式、事件属性或外部资源。附注在表下展开，原文链接复用 [SecLink](../apps/web/src/pages/CompanyDetail/components/FilingResearch.tsx) 的 SEC 官方路径限制。
- `CapitalAllocationContent.tsx` 原样接收详情年度记录、management 摘要及更新状态。保留总览环形图、覆盖不足横条、桑基图、股息分红、股票回购、再投资、企业收购、债务融资及来源说明。继续复用 `detail.annual[].capitalAllocation` 和 `GET /api/companies/:cik/ai/management`，不改图表、公式、数据来源或年度口径。
- `IntegrityGovernance/index.tsx` 按 [个人思考组件](../apps/web/src/pages/CompanyDetail/FinancialAnalysis/PersonalReflection.tsx) 的单列样式，照录 PRD-V2 §5.3 的诚信与透明度、承诺与执行、利益冲突、公司治理四组问题。复用已核对的 10-K 来源和本次 DEF 14A 来源，缺失时分别提示。无新增采集、AI、评分、编辑或存储。

#### 10.5.1 代理声明表格展示

[展示规则](../apps/web/src/pages/CompanyDetail/Management/CompensationAlignment/components/proxy-presentation.ts) 和 [动态表格](../apps/web/src/pages/CompanyDetail/Management/CompensationAlignment/components/ProxyDisclosureTable.tsx) 只读取共享契约，不改变原始 JSON、解析版本、API 或缓存。

| 项目 | 前端处理 |
|---|---|
| 表头 | 在匹配副本中去除脚注、金额单位及多余空白，按词典精确匹配。仅当相邻表头的起始列与列跨度相同且完整短语可识别时，合读拆行标题。中文优先，悬停查看英文原文。保留表头单位、注号、股份类别和多层分组，未知标题显示原文 |
| 行列 | 仅跳过没有内容且不参与跨行合并的排版行。空格子压缩留白，不删除原列或改变跨格坐标。姓名与职务按原换行及明确职务前缀分行，其他情况保留原文。文本左对齐，数值右对齐，宽表在容器内横向滚动 |
| 金额 | 仅薪酬主表内明确标注 `(USD)` 或 `(US$)` 的已知单列金额，在没有缩放或单位冲突、整列有效值均为安全非负整数且不含混合标记时显示百万美元，保留 2–6 位小数，悬停可见原数。单独的 `$`、不明单位、拆分金额列、股数、比例、投票权及附注小表均保持原值 |
| 附注 | 原表附注默认折叠，展开后按缓存顺序展示说明文字和相关小表。各年度、人员、上标及独立注号均保留，无年份筛选 |

### 10.6 旧视图及 AI 依赖迁移

| 现有依赖 | 切换时的处理 |
|---|---|
| 年度经营表现及年度风险 | 已由财务分析读取。保留 `useAnnualResearch`、有效年度缓存、业务块状态及来源。治理的 10-K 链接可复用年度来源，不要求先生成 AI |
| 经营分析、年度展望、季度分析及展望、季度风险、重大事项 | 移除管理层独立入口和对应订阅。仅在无引用后移除专属展示代码，保留共享组件。年度统一输出中的 Outlook 可继续保留，避免重生成 |
| Annual Research | 继续服务商业模式、资本配置、成长来源及年度风险。保留已有读取适配、生成身份及防重复付费规则 |
| Quarterly Research、Material Events | 管理层不再挂载 useFilingResearch。FULL 和 INITIAL 共用增量规划器，只计划 annualResearch，执行器拒绝其他类型。仍保留历史读取和显式后台接口 |
| 历史与财务依赖 | 保留历史任务、原始响应、Usage、Evidence、申报及解析缓存和后台读取能力。既有在途任务沿用租约与失败保护，不重复提交。不从 SEC 发现层全局过滤 10-Q 或 8-K，不影响季度财务、TTM、债务、折旧及估值输入 |

### 10.7 实现文件及职责

代理声明由现有公司更新模块注册，独立于 AI 模型和任务生成。

| 顺序 | 文件范围 | 工作 |
|---|---|---|
| 1 | `apps/api/src/modules/sec/{filing-identity,proxy-identity,sec-filings.service}.ts` | 文件身份、专用日期规则、原文获取及复用 |
| 2 | `apps/api/src/modules/proxy-statement/`、`packages/shared/src/` | 新增选择器、表格解析、缓存服务、Controller、模块注册及共享响应类型 |
| 3 | `apps/api/src/modules/ai-research/company-update.service.ts` | FULL 确定性更新及失败隔离，兼容旧进度记录 |
| 4 | `apps/web/src/services/api.ts`、`pages/CompanyDetail/Management/` | 新增读取、CompensationAlignment、其 components/ProxyDisclosureTable 和 IntegrityGovernance，保留原资本配置组合 |
| 5 | `CompanyDetail/components/CompanyResearchSections.tsx`、`Management/index.tsx`、`Management/hooks/useFilingResearch.ts`、[增量任务规划](../apps/api/src/modules/ai-research/incremental-research.service.ts) | 验证新视图后切换入口，按 §10.6 同步收缩订阅及自动任务 |
| 6 | `apps/api/tests/`、`apps/web/tests/` | 固化解析、缓存、组件及 FULL 回归用例，保留历史研究兼容性测试 |

### 10.8 真实样本与验收

下表是调研时已定位的正式文件，用作固定回归样本，不代表运行时永远选用这些申报。日期分别为申报日和表内披露时点，不能写入生产匹配条件。

| SEC 样本 | 申报日 | 薪酬年度 | 持股时点 | 核对重点 |
|---|---|---|---|---|
| [AAPL](https://www.sec.gov/Archives/edgar/data/320193/000130817926000008/aapl014016-def14a.htm) | 2026-01-08 | 2023–2025 | 2026-01-02 | 姓名跨年、单年任职、上标及星号，机构与管理层同表 |
| [GOOGL](https://www.sec.gov/Archives/edgar/data/1652044/000130817926000342/goog-20260424.htm) | 2026-04-24 | 2023–2025 | 2026-04-06 | 跨行跨列、独立注号、A/B 类股份与投票权，保留外部持有人分组 |
| [MSFT](https://www.sec.gov/Archives/edgar/data/789019/000119312526427849/d61756ddef14a.htm) | 2026-10-21 | 2024–2026 | 2026-09-30 | 非自然财年、额外股份及股票单位、N/A，排除独立机构表 |
| [KO](https://www.sec.gov/Archives/edgar/data/21344/000110465926028215/ko-20260429xdef14a.htm) | 2026-03-16 | 2023–2025 | 2026-03-02 | 多行拆分表头、独立美元符号、养老金列、长说明，排除独立机构表 |

**原始解析验证**。使用上述四份 SEC 原文及本地申报清单，八张主表均为 READY。对照原文、缓存及 React 静态渲染，逐格检查 2,425 个单元格的文本（忽略排版空白和零宽字符）、行列跨度和顺序。下表按薪酬 / 持股列示，包含原表排版行。

| 样本 | 行数 | 单元格 | 带标记附注 |
|---|---|---|---|
| AAPL | 15 / 17 | 202 / 68 | 9 / 18 |
| GOOGL | 17 / 22 | 263 / 227 | 12 / 8 |
| MSFT | 17 / 41 | 393 / 452 | 7 / 14 |
| KO | 26 / 22 | 666 / 154 | 4 / 2 |

MSFT 薪酬附注另含三张说明表。解析器升级后从同一份压缩原文重新解析，再次更新命中结构化缓存。表格与附注识别依赖可读的 HTML、表头和邻近上下文，不能保证跨页叙述或非标准注号全部收录。未覆盖、身份不明确或披露形式特殊时应核对 SEC 原文。FULL 编排通过模拟验证，不发起付费生成。

**中文展示验证**。复用四家公司 proxy-v2 缓存，逐格核对八张主表及三张 MSFT 附注小表。样本金额表头仅标注 `($)`，保留原始金额。重点覆盖 GOOGL 的多类别股份与投票权、MSFT 的股票单位、AAPL 的独立注号、KO 的拆行表头和独立货币符号。另用 [展示测试](../apps/web/tests/proxy-presentation.test.ts) 验证明确美元列的换算和不明确列的回退。

**回归验收范围**

1. **文件选择**。四份样本均验证会议日晚于申报日。另测空 reportDate、更新的特别会议、修订材料、候选冲突、错误 CIK 及截断清单。回归原有 10-K、10-Q、8-K 日期限制。
2. **八张原表**。逐份对照原 HTML 的标题、披露范围、人员与合计行顺序、金额字符串、单位、跨格、脚注及表前说明。测试拆行、同表与分表、错误候选、附注缺损和单表失败。不能只以找到两张表作为通过依据。
3. **安全与状态**。用恶意 HTML、事件属性、伪造链接及无效跨度验证安全渲染。检查各表独立状态、原文入口、窄屏滚动、切公司迟到响应、切 Tab 不重复请求、旧缓存不冒充新申报。
4. **更新与费用**。离线模拟首次 FULL、重复 FULL、新 accession、同文件 hash 变化、仅解析版本变化、并发和失败恢复。命中有效缓存时下载和解析均为零。普通 GET 不写入、不访问 SEC 或模型。旧视图下线后核对新增任务清单及实际模型调用，保留必要年度研究，不新增季度及重大事项自动付费任务。
5. **产品回归**。验证三个二级 Tab 顺序和默认项、固定问题单列展示、资本配置六部分及既有金额和勾稽、财务分析年度研究、季度财务、TTM 和估值读取。按 §7 运行自动化测试、类型检查、Lint 和构建，使用离线夹具及 Mock，不依赖付费 AI。

## 11. 研究报告（Research Report）

对应 [PRD-V2 §6](PRD-V2.md#6-research-report--研究报告)。沿用公司详情最后一个 Tab、[共享契约](../packages/shared/src/research-reports.ts) 和 [报告服务](../apps/api/src/modules/research-reports/research-reports.service.ts)。

| 层次 | 设计 |
|---|---|
| 存储 | [ResearchReport](../apps/api/prisma/schema.prisma) 仍按 companyId 唯一。加法迁移增加 businessModel、competitiveAdvantage、financialAnalysis、management、valuation 五个 TEXT 列（默认空串）及各自的可空 UpdatedAt 时间列。原 content 只读保留，既有 id、归属及时间不回填或重置 |
| 读取 | GET `/api/companies/:cik/research-report` 按本地 CIK 解析 companyId，返回完整报告与 ISO 时间。尚未创建返回 report 为 null。旧正文如有内容，可折叠查看原文，不参与新章节写入 |
| 保存 | 同路径 PUT 仅接受 `{ section, content }`，校验章节白名单和字符串。Prisma 按 companyId Upsert，仅写目标列和对应修改时间，空串也保存。同一部分多窗口以最后写入为准，不读改写整份报告 |
| 交互 | [报告页](../apps/web/src/pages/CompanyDetail/ResearchReport/index.tsx) 按 CIK 隔离，一次读取后挂载五张独立卡片。各自持有已保存值、草稿、错误及请求锁。仅合并本次保存的章节，取消恢复原文，失败保留输入。切公司撤销未完成请求并拒绝迟到响应。纯文本安全渲染，保留空白及换行 |
| 更新边界 | 不依赖财务 revision、估值参数或 AI。切 Tab 保持挂载，刷新重新读取已保存内容。FULL 不写报告 |

验收使用隔离 PostgreSQL schema、HTTP 和前端测试，覆盖旧数据、并发首次保存、分区更新与清空、取消、失败、跨公司隔离、刷新恢复及财务更新互不覆盖。
