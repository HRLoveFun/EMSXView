import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { MetricCoverageReport } from '../../types';

/** 覆盖率单元格背景色（与 HTML 报告一致）：按 SLA 口径着色，SLA 无值时回退原始口径 */
function coverageBg(pct: number | null): string {
  if (pct == null) return '';
  if (pct >= 99.0) return 'bg-emerald-900/40';
  if (pct >= 90.0) return 'bg-lime-900/40';
  if (pct >= 50.0) return 'bg-yellow-900/40';
  return 'bg-red-900/40';
}

/** 指标覆盖率表（日期 × 指标，单元格按 SLA 着色，BDIB 依赖指标带 *）
 *
 *  与 HTML 报告对齐：BDIB 缺口日暗红行、TCA 整日缺失日橙底行高亮；
 *  结构性必然 NULL 指标加虚线边框；原始为空但 SLA 有值时展示 SLA 值。
 */
export function CoverageTable({
  coverage,
  gapDates = [],
  tcaGapDates = [],
}: {
  coverage?: MetricCoverageReport | null;
  gapDates?: string[];
  tcaGapDates?: string[];
}) {
  if (!coverage || !coverage.rows.length) return null;
  const dependent = new Set(coverage.bdib_dependent_metrics ?? []);
  const expectedNull = new Set(coverage.expected_null_metrics ?? []);
  const gapSet = new Set(gapDates);
  const tcaGapSet = new Set(tcaGapDates.filter((date) => !gapSet.has(date)));
  const overall = coverage.overall;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">
          指标覆盖率（%）
          <span className="ml-2 text-[10px] text-muted-foreground">
            * = 依赖 BDIB 行情；单元格＝原始 / SLA（底色按 SLA，悬停查看 NULL 原因）；
            暗红行＝BDIB 缺口日；橙底行＝TCA 整日缺失
            {overall && (overall.coverage != null || overall.sla_coverage != null)
              ? `；整体 原始 ${overall.coverage != null ? `${overall.coverage.toFixed(2)}%` : '—'} / SLA ${overall.sla_coverage != null ? `${overall.sla_coverage.toFixed(2)}%` : '—'}`
              : ''}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="max-h-[420px] overflow-auto">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-card">
              <tr className="text-muted-foreground">
                <th className="py-1 pr-2 text-left">日期</th>
                <th className="py-1 pr-2 text-right">routes</th>
                {coverage.metrics.map((m) => (
                  <th key={m} className="py-1 pr-2 text-right">{m}{dependent.has(m) ? '*' : ''}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {coverage.rows.map((row) => (
                <tr
                  key={row.date}
                  className={`border-t border-muted ${gapSet.has(row.date)
                    ? 'bg-red-950/40'
                    : tcaGapSet.has(row.date)
                      ? 'bg-amber-950/40'
                      : ''}`}
                >
                  <td className="py-0.5 pr-2 text-left text-muted-foreground">{row.date}</td>
                  <td className="py-0.5 pr-2 text-right">{row.total_routes}</td>
                  {coverage.metrics.map((m) => {
                    const v = row.coverage[m];
                    const sla = row.sla_coverage?.[m];
                    const reason = coverage.null_reasons?.[m] ?? row.null_reasons?.[m];
                    const text = v == null
                      ? (sla == null ? '—' : sla.toFixed(1))
                      : sla == null || Math.abs(sla - v) < 0.05
                        ? v.toFixed(1)
                        : `${v.toFixed(1)} / ${sla.toFixed(1)}`;
                    const expected = expectedNull.has(m);
                    return (
                      <td
                        key={m}
                        className={`py-0.5 pr-2 text-right ${coverageBg(sla ?? v)} ${expected ? 'border border-dashed border-muted-foreground/60' : ''}`}
                        title={reason ? `NULL 原因：${reason}` : undefined}
                      >
                        {text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
