/** 报告小节顺序（与后端 report_document.REPORT_SECTIONS 对齐；由 parity 测试锁定） */
export const REPORT_SECTION_IDS = [
  'header',
  'credibility',
  'market_overview',
  'kpi',
  'data_quality',
  'side_summary',
  'trader_summary',
  'rankings',
  'market_charts',
  'charts',
  'impact',
  'anomaly',
  'evaluation',
  'coverage',
  'health_appendix',
  'footer',
] as const;
