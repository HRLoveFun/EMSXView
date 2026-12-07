import type { CostViewModuleTab, CostViewUnifiedFilters, FilterFieldKey, FilterPeriodPreset } from '../types';

/** 面板分区：决定控件落在哪一行。 */
export type FilterGroup = 'time' | 'dimension' | 'scope' | 'module';

export const FILTER_FIELD_META: Record<FilterFieldKey, { label: string; group: FilterGroup }> = {
  preset: { label: '期间', group: 'time' },
  startDate: { label: '起始日期', group: 'time' },
  endDate: { label: '截止日期', group: 'time' },
  exchanges: { label: '市场', group: 'dimension' },
  traders: { label: '交易员', group: 'dimension' },
  tickers: { label: '标的', group: 'dimension' },
  sides: { label: '方向', group: 'dimension' },
  strategyTypes: { label: '策略类型', group: 'dimension' },
  algos: { label: '算法', group: 'dimension' },
  brokers: { label: 'Broker', group: 'dimension' },
  orderIds: { label: '订单号', group: 'dimension' },
  granularity: { label: '聚合粒度', group: 'scope' },
  limit: { label: '每页条数', group: 'scope' },
  topN: { label: '重点订单条数', group: 'scope' },
  warningOnly: { label: '仅看异常', group: 'scope' },
  metrics: { label: '监控指标', group: 'scope' },
  completionBucket: { label: '完成率区间', group: 'module' },
  quality: { label: '质量筛选', group: 'module' },
  sort: { label: '排序', group: 'module' },
  sortDir: { label: '排序方向', group: 'module' },
  cohort: { label: '对比维度', group: 'module' },
  minSampleSize: { label: '最小样本量', group: 'module' },
  maxOrders: { label: '扫描订单上限', group: 'module' },
};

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
  'exchanges', 'traders', 'tickers', 'sides', 'strategyTypes', 'algos', 'brokers', 'metrics',
];

/** 走多值契约的子模块（维度整组下发）。 */
const MULTI_DIMENSION_TABS: readonly CostViewModuleTab[] = ['brief', 'trader', 'report'];

/**
 * 字段在当前子模块是否适用——**唯一能力矩阵**。
 *
 * 面板渲染（冻结）与模块级写入守卫（拒绝写入）都只读这一份判定，
 * 保证「视觉冻结」与「实际不可输入」不会各写一套而漂移。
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
    case 'strategyTypes':
      return tab === 'brief' || tab === 'trader';
    case 'tickers':
    case 'algos':
    case 'brokers':
      return MULTI_DIMENSION_TABS.includes(tab) || TCA_TABS.includes(tab);
    case 'orderIds':
      return TCA_TABS.includes(tab);
    case 'granularity':
      return tab === 'report' || tab === 'monitoring' || tab === 'evaluation';
    case 'limit':
    case 'warningOnly':
      return tab === 'analysis';
    case 'topN':
      return tab === 'brief';
    case 'metrics':
      return tab === 'monitoring';
    case 'completionBucket':
    case 'quality':
    case 'sort':
    case 'sortDir':
      return tab === 'trader';
    case 'cohort':
    case 'minSampleSize':
    case 'maxOrders':
      return tab === 'scorecard';
    default:
      return false;
  }
}

/**
 * 字段在当前子模块是否允许多选。
 *
 * 维度字段（algo / broker / symbol / 市场 / 交易员 / 方向 / 策略 / 指标）
 * **在所有消费它们的子模块上都是多值** —— 后端 TCA 侧已统一为 IN 语义，
 * 共用面板因此不存在「同一字段在 A 页多选、B 页单选」的分叉。
 */
export function isMultiValueField(_tab: CostViewModuleTab, key: FilterFieldKey): boolean {
  return MULTI_VALUE_FIELDS.includes(key);
}

/** 当前子模块允许的期间预设；空数组表示该子模块不消费预设（整组冻结）。 */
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
    return `选择「自定义」期间后才可编辑${label}`;
  }
  return `「${TAB_LABELS[tab]}」不使用${label}筛选`;
}

/** 变更即生效的子模块（其余子模块需点「应用」才重新取数）。 */
export function isImmediateTab(tab: CostViewModuleTab): boolean {
  return tab === 'trader' || tab === 'monitoring';
}

/** 各子模块主操作按钮文案。 */
export const APPLY_LABELS: Record<CostViewModuleTab, string> = {
  brief: '生成简报',
  analysis: 'Analyze',
  trader: '刷新',
  scorecard: '计算评分卡',
  evaluation: '重新评估',
  report: '生成报告',
  monitoring: '刷新',
  configure: '应用',
};
