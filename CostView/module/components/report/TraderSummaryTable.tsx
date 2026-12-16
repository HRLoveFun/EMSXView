import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { TcaTraderSummaryBlock } from '../../types';

/** 交易员执行摘要（与 HTML 报告同源统一文档块，展示列完全一致） */
export function TraderSummaryTable({ block }: { block?: TcaTraderSummaryBlock | null }) {
  if (!block?.rows?.length) return null;
  const lastIndex = block.headers.length - 1;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{block.title || '交易员执行摘要'}</CardTitle>
        <div className="flex flex-wrap gap-3 text-[10px] text-muted-foreground">
          {block.meta.map((item, index) => (
            <span key={index}>{item}</span>
          ))}
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="text-muted-foreground">
              {block.headers.map((header, index) => (
                <th
                  key={header}
                  className={`py-1 pr-2 ${index === 0 || index === lastIndex ? 'text-left' : 'text-right'}`}
                >
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row) => (
              <tr key={row.trader} className="border-t border-muted">
                <td className="py-0.5 pr-2 text-left">{row.trader}</td>
                <td className="py-0.5 pr-2 text-right">{row.orders}</td>
                <td className="py-0.5 pr-2 text-right">{row.low_completion}</td>
                <td className="py-0.5 pr-2 text-right">{row.opp_dominant}</td>
                <td className="py-0.5 pr-2 text-right">{row.arrival}</td>
                <td className="py-0.5 pr-2 text-right">{row.anomaly_orders}</td>
                <td className="py-0.5 pr-2 text-left">{row.quality_flags}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
          {block.notes.map((note, index) => (
            <span key={index}>{note}</span>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
