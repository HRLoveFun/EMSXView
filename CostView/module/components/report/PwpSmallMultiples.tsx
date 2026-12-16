import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatReportNum } from '../../lib/report-format';
import type { TcaPwpMarket } from '../../types';

/** PWP 分市场小多图（静态等价：与 HTML 报告 Top N 市场共享同一列表） */
export function PwpSmallMultiples({ markets }: { markets?: TcaPwpMarket[] }) {
  if (!markets?.length) return null;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">PWP 分市场小多图（Top {markets.length}）</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {markets.map((market) => (
            <div key={market.exchange} className="rounded border p-2">
              <div className="text-xs font-medium">{market.name || market.exchange} PWP（分市场）</div>
              <table className="mt-1 w-full text-xs">
                <thead>
                  <tr className="text-muted-foreground">
                    <th className="py-0.5 text-left">POV</th>
                    <th className="py-0.5 text-right">加权 PWP</th>
                  </tr>
                </thead>
                <tbody>
                  {market.curve.map((point) => (
                    <tr key={point.rate} className="border-t border-muted">
                      <td className="py-0.5">{point.rate}%</td>
                      <td className="py-0.5 text-right">{formatReportNum(point.avg_pwp)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
