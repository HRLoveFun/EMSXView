import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { EvaluationReport, TcaEvaluationSummaryBlock } from '../../types';

function SubTable({
  title,
  headers,
  rows,
  note,
}: {
  title: string;
  headers: string[];
  rows: Array<Record<string, string>>;
  note?: string | null;
}) {
  return (
    <div className="space-y-1">
      <h4 className="text-xs font-medium">{title}</h4>
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            {headers.map((header) => (
              <th key={header} className="px-2 py-1">{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-b border-border/60">
              {Object.values(row).map((value, cellIndex) => (
                <td key={cellIndex} className="px-2 py-1">{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {note ? <p className="text-[10px] text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function EvaluationSummaryBlock({ block }: { block: TcaEvaluationSummaryBlock }) {
  const pairing = block.pairing;
  const ranking = block.ranking;
  const scores = block.broker_scores;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        主基准 {block.primary_benchmark}；{block.intro}
      </p>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            <th className="px-2 py-1">比较维度</th>
            <th className="px-2 py-1 text-right">分组数</th>
            <th className="px-2 py-1">相对其余最优（差异 bps）</th>
            <th className="px-2 py-1">相对其余最差（差异 bps）</th>
            <th className="px-2 py-1">置信度</th>
            <th className="px-2 py-1 text-right">可检测效应</th>
          </tr>
        </thead>
        <tbody>
          {block.dimensions.map((row) => (
            <tr key={row.dimension} className="border-b border-border/60">
              <td className="px-2 py-1">{row.dimension}</td>
              <td className="px-2 py-1 text-right font-mono">{row.group_count}</td>
              <td className="px-2 py-1">{row.best}</td>
              <td className="px-2 py-1">{row.worst}</td>
              <td className="px-2 py-1">{row.confidence}</td>
              <td className="px-2 py-1 text-right font-mono">{row.mde}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {pairing ? (
        <SubTable
          title="D1 订单内配对"
          headers={pairing.tests.length ? ['券商对', '对数', '中位差 bps', 'Wilcoxon p'] : []}
          rows={pairing.tests.map((t) => ({
            pair: t.pair, pairs: t.pairs, median: t.median, p: t.p,
          }))}
          note={pairing.tests.length ? pairing.coverage_line : `${pairing.coverage_line} ${pairing.empty_text}`}
        />
      ) : null}
      {ranking ? (
        <SubTable
          title={ranking.title}
          headers={['券商', '样本', '后验均值 bps', '95% 区间', 'P(top-k)']}
          rows={ranking.rows.map((r) => ({
            broker: r.broker, n: r.n, mean: r.mean, ci: r.ci, p: r.p_top_k,
          }))}
          note={ranking.indistinguishable}
        />
      ) : null}
      {scores ? (
        <SubTable
          title={scores.title}
          headers={['券商', '成本 bps', '尾部 z', '完成率', '机会成本', '运营']}
          rows={scores.rows.map((r) => ({
            broker: r.broker, cost: r.cost, tail: r.tail_risk,
            completion: r.completion, opportunity: r.opportunity_cost, operational: r.operational,
          }))}
          note={scores.note}
        />
      ) : null}
      {block.alerts.length ? (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
          {block.alerts.map((alert, index) => <li key={index}>{alert}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

/** 报告内嵌评估摘要（027）。
 *
 *  优先消费后端统一文档块（与 HTML 报告同源）；旧调用方仅传 evaluation 时
 *  回退到维度摘要，保证向后兼容。
 */
export function EvaluationSummary({
  evaluation,
  summary,
}: {
  evaluation?: EvaluationReport | null;
  summary?: TcaEvaluationSummaryBlock | null;
}) {
  if (!summary) {
    if (!evaluation?.enabled) return null;
    const blocks = evaluation.sections?.dimensions ?? [];
    if (!blocks.length) return null;
    return (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">算法执行质量综合评估</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 overflow-x-auto">
          <p className="text-xs text-muted-foreground">
            主基准 {evaluation.primary_benchmark}；组间比较在控制维度（Exchange / 时段 / 流动性 /
            波动率）的共同层内进行并按层样本量加权合并，层覆盖率与置信度随行披露 ——
            完整明细见「Evaluation」视图。
          </p>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-2 py-1">比较维度</th>
                <th className="px-2 py-1 text-right">分组数</th>
                <th className="px-2 py-1">相对其余最优</th>
                <th className="px-2 py-1">相对其余最差</th>
                <th className="px-2 py-1">置信度</th>
                <th className="px-2 py-1 text-right">可检测效应</th>
              </tr>
            </thead>
            <tbody>
              {blocks.map((block) => {
                const confidence = Array.from(
                  new Set(block.rows.map((row) => row.vs_others.confidence)),
                ).join(' / ');
                const mde = block.highlights.minimum_detectable_effect;
                return (
                  <tr key={block.dimension} className="border-b border-border/60">
                    <td className="px-2 py-1">{block.dimension}</td>
                    <td className="px-2 py-1 text-right font-mono">{block.group_count}</td>
                    <td className="px-2 py-1">{block.highlights.best?.label ?? '—'}</td>
                    <td className="px-2 py-1">{block.highlights.worst?.label ?? '—'}</td>
                    <td className="px-2 py-1">{confidence || '—'}</td>
                    <td className="px-2 py-1 text-right font-mono">
                      {mde == null ? '—' : mde.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">算法执行质量综合评估</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <EvaluationSummaryBlock block={summary} />
      </CardContent>
    </Card>
  );
}
