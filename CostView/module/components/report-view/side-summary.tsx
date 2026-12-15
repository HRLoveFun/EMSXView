import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  formatBps,
  formatInt,
  formatMoney,
  formatNum,
  formatPct,
} from '../../lib/report-format';
import type { TcaReportSideBlock, TcaReportSideSummary } from '../../types';
import type { SideKey } from './side';
import { SideBadge } from './side';

/** 买卖方向拆分面板：与 KPI 卡同口径（成交额加权 / 组合级完成率），
 *  逐方向对照规模、成本与异常数，避免混合方向的均值掩盖买卖不对称。 */
export function SideSplitSummary({ summary }: { summary?: TcaReportSideSummary | null }) {
  if (!summary) return null;
  const rows: Array<{ key: SideKey | 'total'; label: string; block: TcaReportSideBlock }> = [
    { key: 'buy', label: '买入', block: summary.buy },
    { key: 'sell', label: '卖出', block: summary.sell },
  ];
  if ((summary.other?.route_count ?? 0) > 0) {
    rows.push({ key: 'other', label: '其他', block: summary.other });
  }
  rows.push({ key: 'total', label: '合计', block: summary.total });

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">买卖拆分</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="text-muted-foreground">
              <th className="py-1 pr-2 text-left">方向</th>
              <th className="py-1 pr-2 text-right">Route 数</th>
              <th className="py-1 pr-2 text-right">订单数</th>
              <th className="py-1 pr-2 text-right">成交金额（美元）</th>
              <th className="py-1 pr-2 text-right">加权 pnl_vwap</th>
              <th className="py-1 pr-2 text-right">平均 par_rate</th>
              <th className="py-1 pr-2 text-right">加权 arrival</th>
              <th className="py-1 pr-2 text-right">加权 IS</th>
              <th className="py-1 pr-2 text-right">完成率</th>
              <th className="py-1 text-right">异常路由</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.key}
                className={`border-t border-muted ${row.key === 'total' ? 'font-medium' : ''}`}
              >
                <td className="py-1 pr-2 text-left">
                  {row.key === 'total'
                    ? '合计'
                    : row.key === 'other'
                      ? '其他（含缺失）'
                      : <SideBadge side={row.key === 'buy' ? 'BUY' : 'SELL'} />}
                </td>
                <td className="py-1 pr-2 text-right">{formatInt(row.block.route_count)}</td>
                <td className="py-1 pr-2 text-right">{formatInt(row.block.order_count)}</td>
                <td className="py-1 pr-2 text-right">{formatMoney(row.block.notional_usd)}</td>
                <td className="py-1 pr-2 text-right">{formatNum(row.block.weighted_pnl_vwap)}</td>
                <td className="py-1 pr-2 text-right">{formatNum(row.block.avg_par_rate)}</td>
                <td className="py-1 pr-2 text-right">{formatBps(row.block.arrival_cost_bps)}</td>
                <td className="py-1 pr-2 text-right">{formatBps(row.block.wagner_is_bps)}</td>
                <td className="py-1 pr-2 text-right">{formatPct(row.block.avg_fill)}</td>
                <td className="py-1 text-right">{formatInt(row.block.anomaly_count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-2 text-[10px] text-muted-foreground">
          方向按 Side 归并：B/BUY = 买入，S/SELL = 卖出，其余（含缺失）= 其他；
          均值与 KPI 同口径（成交额加权），完成率为组合级 Σfill / ΣRouteShares，异常数为全量命中路由数。
        </div>
      </CardContent>
    </Card>
  );
}
