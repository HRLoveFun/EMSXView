import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type {
  EvaluationDimensionBlock,
  EvaluationGroupRow,
  EvaluationReport,
} from '../../types';
import { CONFIDENCE_LABELS, DIMENSION_LABELS, fmt, signed } from './shared';

export function ReportOverview({ report }: { report: EvaluationReport }) {
  const credibility = report.sections?.credibility as
    | { total_routes?: number; correction?: string; alpha?: number }
    | undefined;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">评估概要</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm md:grid-cols-4">
        <div>
          <span className="text-muted-foreground">区间：</span>
          {report.period.start_date} ~ {report.period.end_date}
        </div>
        <div>
          <span className="text-muted-foreground">样本路由：</span>
          {report.total_routes_considered ?? credibility?.total_routes ?? 0}
          {report.total_routes_capped ? '（已截断）' : ''}
        </div>
        <div>
          <span className="text-muted-foreground">比较维度：</span>
          {report.dimensions_covered.length} 个
        </div>
        <div>
          <span className="text-muted-foreground">主基准 / 校正：</span>
          {report.primary_benchmark} / {credibility?.correction ?? '—'}
        </div>
        <div className="md:col-span-4 text-xs text-muted-foreground">
          基准全部并列：{report.benchmarks.join(' / ')}；检验方法全部并列：t / KS / χ²（校正后 p 值为准）。
        </div>
      </CardContent>
    </Card>
  );
}

export function DimensionPanel({ block }: { block: EvaluationDimensionBlock }) {
  const label = DIMENSION_LABELS[block.dimension] ?? block.dimension;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">
          {label}
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {block.groups_reported} / {block.group_count} 组
            {block.truncated ? '（按样本量截断）' : ''} · 主基准 {block.primary_benchmark}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-2 py-1">分组</th>
                <th className="px-2 py-1 text-right">样本量</th>
                <th className="px-2 py-1 text-right">相对其余（层内加权）</th>
                <th className="px-2 py-1 text-right">可信区间</th>
                <th className="px-2 py-1 text-right">层数 / 覆盖</th>
                <th className="px-2 py-1">置信度</th>
                <th className="px-2 py-1 text-right">校正后 p</th>
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row) => (
                <GroupRow key={row.label} row={row} />
              ))}
            </tbody>
          </table>
        </div>
        <DimensionNotes block={block} />
      </CardContent>
    </Card>
  );
}

export function GroupRow({ row }: { row: EvaluationGroupRow }) {
  const stratified = row.vs_others;
  const primary = row.tests['t-test'];
  return (
    <tr className="border-b border-border/60">
      <td className="px-2 py-1">
        {row.label}
        {row.undersized ? <span className="ml-1 text-xs text-amber-600">样本不足</span> : null}
      </td>
      <td className="px-2 py-1 text-right font-mono">{row.sample_size}</td>
      <td className="px-2 py-1 text-right font-mono">{signed(stratified.difference)}</td>
      <td className="px-2 py-1 text-right font-mono">
        [{signed(row.ci[0])}, {signed(row.ci[1])}]
      </td>
      <td className="px-2 py-1 text-right font-mono">
        {stratified.strata_used} / {fmt(stratified.coverage * 100, 0, '%')}
        {stratified.stratified ? '' : '（未分层）'}
      </td>
      <td className="px-2 py-1">{CONFIDENCE_LABELS[stratified.confidence] ?? stratified.confidence}</td>
      <td className="px-2 py-1 text-right font-mono">{fmt(primary?.p_value_adjusted, 4)}</td>
    </tr>
  );
}

export function DimensionNotes({ block }: { block: EvaluationDimensionBlock }) {
  const { stratification, highlights } = block;
  const alerts = [...(highlights.alerts ?? []), ...(stratification.alerts ?? [])];
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <div>
        控制维度：{stratification.dimensions.join(' / ')}；构成失衡（最差两两 TVD）：
        {stratification.dimensions
          .map((dim) => `${dim} ${fmt(stratification.imbalance[dim], 2)}`)
          .join('，')}
      </div>
      {highlights.best || highlights.worst ? (
        <div>
          最优 {highlights.best?.label ?? '—'}（{signed(highlights.best?.difference)}）；
          最差 {highlights.worst?.label ?? '—'}（{signed(highlights.worst?.difference)}）；
          可检测效应 ≈ {fmt(highlights.minimum_detectable_effect)}
        </div>
      ) : null}
      {alerts.length ? (
        <ul className="list-disc pl-5">
          {alerts.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
