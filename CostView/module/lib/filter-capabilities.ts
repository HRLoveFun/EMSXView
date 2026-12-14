import type { CostViewModuleTab, CostViewUnifiedFilters, FilterFieldKey, FilterPeriodPreset } from '../types';

/** 面板分区：决定控件落在哪一行。 */
export type FilterGroup = 'time' | 'dimension' | 'scope';

export const FILTER_FIELD_META: Record<FilterFieldKey, { label: string; group: FilterGroup }> = {
  preset: { label: '时间范围', group: 'time' },
  startDate: { label: '起始日期', group: 'time' },
  endDate: { label: '截止日期', group: 'time' },
  exchanges: { label: '市场', group: 'dimension' },
  traders: { label: '交易员', group: 'dimension' },
  tickers: { label: '标的', group: 'dimension' },
  sides: { label: '方向', group: 'dimension' },
  algos: { label: '算法', group: 'dimension' },
  brokers: { label: 'Broker', group: 'dimension' },
  orderIds: { label: '订单号', group: 'dimension' },
  granularity: { label: '聚合粒度', group: 'scope' },
  sort: { label: '排序', group: 'scope' },
};

/**
 * 时间范围预设文案的**唯一来源**：共用筛选面板下拉与 Brief 的解析结果展示都读这里。
 *
 * 此前面板维护一份「上周/上月/上季度/去年」、Brief 维护一份「每周/每月/每季/每年」，
 * 同一个 `preset` 在页签间出现两种叫法；现在只保留更贴近口径的 Brief 版本。
 */
export const PERIOD_OPTIONS: ReadonlyArray<{
  value: FilterPeriodPreset;
  label: string;
  title: string;
}> = [
  { value: 'today', label: '当天', title: '所选市场的当天（市场本地日期；盘中为临时口径）' },
  { value: 'prev', label: '上一交易日', title: '所选市场的上一交易日（正式优先；正式未生成时可用当日临时）' },
  { value: 'day', label: '最近数据日', title: '正式库最近一个有数据的交易日' },
  { value: 'week', label: '每周', title: '上周一至上周日（与 TCA 报告同一预设）' },
  { value: 'month', label: '每月', title: '上一个自然月' },
  { value: 'quarter', label: '每季', title: '上一个自然季度' },
  { value: 'year', label: '每年', title: '去年全年' },
  { value: 'custom', label: '自定义', title: '指定起始与截止日期' },
];

/** 时间范围预设显示名（下拉 displayNames / 解析结果文案共用）。 */
export const PERIOD_LABELS: Record<string, string> = Object.fromEntries(
  PERIOD_OPTIONS.map((option) => [option.value, option.label]),
);

export const TAB_LABELS: Record<CostViewModuleTab, string> = {
  brief: 'Brief',
  analysis: 'Analysis',
  trader: 'Trader',
  scorecard: 'Scorecard',
  evaluation: 'Evaluation',
  report: 'Report',
  monitoring: 'Monitoring',
  configure: 'Configure',
};

/** 走 TcaFilters 契约的子模块（Analysis / Scorecard / Evaluation）。 */
const TCA_TABS: readonly CostViewModuleTab[] = ['analysis', 'scorecard', 'evaluation'];

/** 多值维度字段（其余字段为标量/单选）。 */
const MULTI_VALUE_FIELDS: readonly FilterFieldKey[] = [
  'exchanges', 'traders', 'tickers', 'sides', 'algos', 'brokers',
];

/** 走多值契约的子模块（维度整组下发）。 */
const MULTI_DIMENSION_TABS: readonly CostViewModuleTab[] = ['brief', 'trader', 'report'];

/**
 * 字段在当前子模块是否适用——**唯一能力矩阵**。
 *
 * 面板渲染（冻结）与模块级写入守卫（拒绝写入）都只读这一份判定，
 * 保证「视觉冻结」与「实际不可输入」不会各写一套而漂移。
 *
 * 共用面板只放跨子模块通用的筛选；单子模块专属的筛选/视图配置已移除
 * （Analysis 的仅看异常与每页条数、Brief 的重点订单条数、Trader 的完成率与
 * 质量筛选、Scorecard 的对比维度与样本量、Monitoring 的指标列开关）。
 */
export function isFieldApplicable(
  tab: CostViewModuleTab,
  key: FilterFieldKey,
  filters: CostViewUnifiedFilters,
): boolean {
  // Configure 是配置页，不消费任何筛选
  if (tab === 'configure') return false;

  switch (key) {
    case 'preset':
      return tab === 'brief' || tab === 'report' || tab === 'monitoring';
    case 'startDate':
    case 'endDate':
      // Monitoring 只按预设取数；Brief / Report 仅在自定义区间下可编辑日期
      if (tab === 'monitoring') return false;
      if (tab === 'brief' || tab === 'report') return filters.preset === 'custom';
      return true;
    case 'exchanges':
      return MULTI_DIMENSION_TABS.includes(tab);
    case 'traders':
    case 'sides':
      return tab === 'brief' || tab === 'trader';
    case 'tickers':
    case 'algos':
    case 'brokers':
      return MULTI_DIMENSION_TABS.includes(tab) || TCA_TABS.includes(tab);
    case 'orderIds':
      return TCA_TABS.includes(tab);
    case 'granularity':
      return tab === 'report' || tab === 'monitoring' || tab === 'evaluation';
    case 'sort':
      return tab === 'trader';
    default:
      return false;
  }
}

/**
 * 字段在当前子模块是否允许多选。
 *
 * 维度字段（algo / broker / symbol / 市场 / 交易员 / 方向 / 策略）
 * **在所有消费它们的子模块上都是多值** —— 后端 TCA 侧已统一为 IN 语义，
 * 共用面板因此不存在「同一字段在 A 页多选、B 页单选」的分叉。
 */
export function isMultiValueField(_tab: CostViewModuleTab, key: FilterFieldKey): boolean {
  return MULTI_VALUE_FIELDS.includes(key);
}

/** 当前子模块允许的时间范围预设；空数组表示该子模块不消费预设（整组冻结）。 */
export function presetOptionsFor(tab: CostViewModuleTab): FilterPeriodPreset[] {
  if (tab === 'brief') return ['today', 'prev', 'day', 'week', 'month', 'quarter', 'year', 'custom'];
  if (tab === 'report') return ['day', 'week', 'month', 'quarter', 'year', 'custom'];
  if (tab === 'monitoring') return ['day', 'week', 'month', 'quarter', 'year'];
  return [];
}

/** 冻结原因（面板 tooltip 与无障碍描述共用）。 */
export function frozenReason(tab: CostViewModuleTab, key: FilterFieldKey): string {
  const label = FILTER_FIELD_META[key].label;
  if (tab === 'configure') return 'Configure 为配置页，不使用筛选条件';
  if (key === 'startDate' || key === 'endDate') {
    // Brief / Report 的日期由「自定义」时间范围接管；其余页签根本不按日期取数
    if (tab === 'brief' || tab === 'report') return `选择「自定义」时间范围后才可编辑${label}`;
    return `「${TAB_LABELS[tab]}」不使用日期区间筛选`;
  }
  return `「${TAB_LABELS[tab]}」不使用${label}筛选`;
}

/**
 * 页签切换时收敛时间范围预设（切页签的唯一入口调用）。
 *
 * Brief 独有的「当天 / 上一交易日」在 Report / Monitoring 无对应项：
 * 不收敛会让面板没有任何选中项，后端还会静默回落到「最近数据日」。
 * 不消费预设的页签（Analysis / Trader / Scorecard / Evaluation）保持原值，
 * 在 Brief ↔ Report ↔ Monitoring 之间往返时保留用户上次的选择。
 */
export function normalizeFiltersForTab(
  filters: CostViewUnifiedFilters,
  tab: CostViewModuleTab,
): CostViewUnifiedFilters {
  const allowed = presetOptionsFor(tab);
  if (!allowed.length || allowed.includes(filters.preset)) return filters;
  const fallback = allowed.includes('day') ? 'day' : allowed[0];
  return { ...filters, preset: fallback };
}

/**
 * 筛选生效方式（唯一判定，面板与视图都只读这一份）：
 * - `immediate`：改完即按新条件取数（Brief / Report / Trader / Monitoring / Evaluation）；
 * - `panel`：由共用面板的按钮触发（Analysis 是唯一手动查询页）；
 * - `view`：在视图内手动计算（Scorecard 的「计算评分卡」）；
 * - `none`：本页不使用筛选（Configure）。
 */
export type FilterApplyMode = 'immediate' | 'panel' | 'view' | 'none';

/** 逐子模块登记（Record 保证新增页签时必须补一行，不会默默落到默认分支）。 */
const APPLY_MODES: Record<CostViewModuleTab, FilterApplyMode> = {
  brief: 'immediate',
  analysis: 'panel',
  trader: 'immediate',
  scorecard: 'view',
  evaluation: 'immediate',
  report: 'immediate',
  monitoring: 'immediate',
  configure: 'none',
};

export function filterApplyMode(tab: CostViewModuleTab): FilterApplyMode {
  return APPLY_MODES[tab];
}

/** 面板主操作按钮文案；null = 面板不放主操作，避免与视图内按钮或自动取数重复。 */
export function panelActionLabel(tab: CostViewModuleTab): string | null {
  return filterApplyMode(tab) === 'panel' ? 'Analyze' : null;
}
