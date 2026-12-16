/** 交易员复盘台行/详情键工具（纯函数，供列表选中态与详情取数共用）。 */

interface RowKeySource {
  order_id: string;
  order_as_of_date: string;
}

/**
 * 行唯一键：``OrderId`` 跨日可能重复（同一订单号在不同交易日是不同订单），
 * 故以「订单 + 日期」复合键作为选中态与详情取数的键。
 */
export const traderRowKey = (row: RowKeySource): string =>
  `${row.order_id}|${row.order_as_of_date}`;

export const TRADER_FLAG_LABELS: Record<string, string> = {
  overfill: '超成交',
  amount_qty_mismatch: '委托股数矛盾',
  cost_missing: '成本缺失',
  par_suspect: '参与率失真',
  single_fill: '单笔成交',
  liquidity_unknown: '流动性未识别',
  latency_anomaly: '延迟异常',
  scheduled_close: '收盘竞价',
};