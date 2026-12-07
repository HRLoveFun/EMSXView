/** 重点订单表的排序口径（与后端 brief.top_orders 的三个分组一一对应）。 */
export type OrderMetric = 'by_arrival' | 'by_unfilled' | 'by_opportunity';
