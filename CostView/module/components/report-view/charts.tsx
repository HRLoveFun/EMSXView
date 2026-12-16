/** ReportView chart panels (A14/229). Extracted verbatim from ReportView.tsx. */

import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatMoney, formatReportNum } from '../../lib/report-format';
import type { TcaRankingRow, TcaReportSummary } from '../../types';
import { SegmentedField } from '../SegmentedField';
import { SIDE_COLORS, SIDE_LABELS } from './side';

type SideView = 'total' | 'buy' | 'sell';

const SIDE_VIEW_OPTIONS: Array<{ value: SideView; label: string }> = [
  { value: 'total', label: '全部' },
  { value: 'buy', label: SIDE_LABELS.buy },
  { value: 'sell', label: SIDE_LABELS.sell },
];

const SIDE_VIEW_TAGS: Record<SideView, string> = {
  total: '',
  buy: '（买入）',
  sell: '（卖出）',
};

/**
 * Recharts 子元素禁用 React Fragment（`<>...</>`）包裹。
 *
 * 本仓库 React 19 + Recharts 2.15.4，Recharts 内部依赖的 react-is@17
 * `isFragment` 识别不了 React 19 的 Fragment element，导致 Fragment 内的
 * Bar / Line / Legend 被静默丢弃、图表只剩坐标轴。条件分支请用带 key 的数组
 *（`hasSide ? [<Legend key="legend" />, ...] : ...`）表达。
 */

/** 图表面板容器（空态统一处理；action 为面板级方向切换等操作） */
const ChartPanel = ({
  title,
  empty,
  action,
  children,
}: {
  title: string;
  empty: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) => (
  <Card>
    <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
      <CardTitle className="text-sm">{title}</CardTitle>
      {action}
    </CardHeader>
    <CardContent>
      {empty ? (
        <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">无数据</div>
      ) : children}
    </CardContent>
  </Card>
);

/** 008: 成交金额排名（竖向条形，USD 降序，市场名在 X 轴；按买卖方向堆叠） */
export const MarketNotionalRankingChart = ({ rows = [] }: { rows?: TcaReportSummary['market_notional_ranking'] }) => {
  const shown = rows.filter((r) => r.notional_usd != null);
  const hasSide = shown.some(
    (r) => r.buy_notional_usd != null || r.sell_notional_usd != null,
  );
  const data = useMemo(
    () => shown.map((r) => ({
      ...r,
      buy_usd: r.buy_notional_usd ?? 0,
      sell_usd: r.sell_notional_usd ?? 0,
      other_usd: r.other_notional_usd ?? 0,
    })),
    [shown],
  );
  const hasOther = data.some((r) => r.other_usd > 0);
  return (
    <ChartPanel title="成交金额" empty={!shown.length}>
      <ResponsiveContainer width="100%" height={300}>
        <BarChart data={data} margin={{ top: 4, right: 8, bottom: 24 }}>
          <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
          <XAxis dataKey="name" type="category" fontSize={11} interval={0} height={28} />
          <YAxis type="number" fontSize={11} tickFormatter={(v: number) => formatMoney(v)} />
          <Tooltip formatter={(value: number, name: string) => [formatMoney(value), name]} />
          {hasSide ? [
            <Legend key="legend" />,
            <Bar key="buy" dataKey="buy_usd" name={SIDE_LABELS.buy} stackId="side" fill={SIDE_COLORS.buy} />,
            <Bar key="sell" dataKey="sell_usd" name={SIDE_LABELS.sell} stackId="side" fill={SIDE_COLORS.sell} />,
            ...(hasOther ? [
              <Bar key="other" dataKey="other_usd" name={SIDE_LABELS.other} stackId="side" fill={SIDE_COLORS.other} radius={[2, 2, 0, 0]} />,
            ] : []),
          ] : (
            <Bar dataKey="notional_usd" name="成交金额（美元）" fill="#4fc3f7" radius={[2, 2, 0, 0]}>
              {shown.map((row) => (
                <Cell key={row.exchange} fill="#4fc3f7" />
              ))}
              <LabelList dataKey="notional_usd" position="top" fontSize={10} formatter={(v: number) => `${Math.round(v / 1e6)}M`} />
            </Bar>
          )}
        </BarChart>
      </ResponsiveContainer>
    </ChartPanel>
  );
};

/** 008: 成交金额每日趋势（Top 10 市场多折线；支持全部 / 买入 / 卖出切换） */
const TOP_TREND_MARKETS = 10;

export const MarketNotionalTrendChart = ({ rows = [] }: { rows?: TcaReportSummary['market_notional_trend'] }) => {
  const [sideView, setSideView] = useState<SideView>('total');
  const hasSide = rows.some(
    (p) => p.buy_notional_usd != null || p.sell_notional_usd != null,
  );
  // 取累计成交额最大的 TOP_TREND_MARKETS 个市场（保持可读性）
  const topMarkets = useMemo(() => {
    const total = new Map<string, number>();
    for (const point of rows) {
      total.set(point.exchange, (total.get(point.exchange) ?? 0) + (point.notional_usd ?? 0));
    }
    return Array.from(total.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP_TREND_MARKETS)
      .map(([exchange]) => exchange);
  }, [rows]);

  // 报告数据切换后无方向拆分时强制回落到「全部」，避免隐藏控件却仍按旧方向渲染
  const effectiveSideView: SideView = hasSide ? sideView : 'total';
  const metricKey = effectiveSideView === 'buy'
    ? 'buy_notional_usd'
    : effectiveSideView === 'sell'
      ? 'sell_notional_usd'
      : 'notional_usd';

  // 数据透视：date → { date, [exchange]: 选中方向成交金额 }
  const series = useMemo(() => {
    const byDate = new Map<string, Record<string, number | null>>();
    const order: string[] = [];
    for (const point of rows) {
      if (!topMarkets.includes(point.exchange)) continue;
      const bucket = byDate.get(point.date) ?? {};
      // 方向视图下某市场当日无该方向成交 = 0（不是缺数据）；全部视图保留 NULL 语义
      bucket[point.exchange] = point[metricKey]
        ?? (effectiveSideView === 'total' ? null : 0);
      byDate.set(point.date, bucket);
      if (!order.includes(point.date)) order.push(point.date);
    }
    order.sort();
    return {
      points: order.map((date) => ({ date, ...byDate.get(date)! })),
      markets: topMarkets,
    };
  }, [rows, topMarkets, metricKey, effectiveSideView]);

  const palette = ['#4fc3f7', '#ffb74d', '#26a69a', '#ab47bc', '#ef5350', '#ffca28', '#66bb6a', '#5c6bc0', '#ec407a', '#8d6e63'];
  return (
    <ChartPanel
      title={`成交金额每日趋势（Top ${TOP_TREND_MARKETS}）`}
      empty={!series.points.length}
      action={hasSide ? (
        <SegmentedField<SideView>
          ariaLabel="成交金额趋势方向"
          options={SIDE_VIEW_OPTIONS}
          value={sideView}
          onChange={(value) => setSideView(value as SideView)}
        />
      ) : undefined}
    >
      <ResponsiveContainer width="100%" height={280}>
        <LineChart data={series.points}>
          <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
          <XAxis dataKey="date" fontSize={11} />
          <YAxis fontSize={11} tickFormatter={(v: number) => formatMoney(v)} />
          <Tooltip formatter={(value: number, name: string) => [formatMoney(value), name]} />
          <Legend />
          {series.markets.map((exchange, i) => (
            <Line
              key={exchange}
              type="monotone"
              dataKey={exchange}
              name={exchange}
              stroke={palette[i % palette.length]}
              // 每个数据点高亮标注：与线同色实心点 + 深色描边（面板背景），
              // 悬停时放大并加粗描边（activeDot）
              dot={(dotProps) => {
                const { cx, cy, stroke, index } = dotProps as {
                  cx?: number; cy?: number; stroke?: string; index?: number;
                };
                if (cx == null || cy == null) return <g key={`dot-${index}`} />;
                return (
                  <circle
                    key={`dot-${index}`}
                    cx={cx}
                    cy={cy}
                    r={3}
                    fill={stroke}
                    stroke="#0f1419"
                    strokeWidth={1.2}
                  />
                );
              }}
              activeDot={{ r: 5.5, stroke: '#0f1419', strokeWidth: 2 }}
              // 连接线：0.5 透明度虚线（数据点保持同色实心高亮，不受线样式影响）
              strokeDasharray="4 4"
              strokeOpacity={0.5}
              strokeWidth={1.8}
              connectNulls
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </ChartPanel>
  );
};

/** pnl_vwap 分布直方图（附样本量披露：分布仅覆盖 pnl_vwap 非 NULL 的路由；按买卖方向堆叠） */
export const PnlHistogram = ({ data }: { data: TcaReportSummary['pnl_vwap_histogram'] }) => {
  const buckets = data?.buckets ?? [];
  const samplePct = data?.n_total ? (data.n_used / data.n_total) * 100 : null;
  const hasSide = buckets.some(
    (b) => b.buy_count != null || b.sell_count != null || b.other_count != null,
  );
  const hasOther = buckets.some((b) => (b.other_count ?? 0) > 0);
  return (
    <ChartPanel
      title={
        samplePct == null
          ? 'pnl_vwap 分布'
          : `pnl_vwap 分布（样本 ${data.n_used.toLocaleString()}/${data.n_total.toLocaleString()}，${samplePct.toFixed(0)}%）`
      }
      empty={!buckets.length}
    >
      <ResponsiveContainer width="100%" height={260}>
        <BarChart data={buckets}>
          <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
          <XAxis dataKey="lower" tickFormatter={(v: number) => v.toFixed(1)} fontSize={11} />
          <YAxis fontSize={11} />
          <Tooltip
            formatter={(value: number, name: string) => [value, name]}
            labelFormatter={(v: number, payload) => {
              const bucket = payload?.[0]?.payload as { lower: number; upper: number } | undefined;
              return bucket ? `[${bucket.lower.toFixed(2)}, ${bucket.upper.toFixed(2)})` : String(v);
            }}
          />
          {hasSide ? [
            <Legend key="legend" />,
            <Bar key="buy" dataKey="buy_count" name={SIDE_LABELS.buy} stackId="side" fill={SIDE_COLORS.buy} />,
            <Bar key="sell" dataKey="sell_count" name={SIDE_LABELS.sell} stackId="side" fill={SIDE_COLORS.sell} />,
            ...(hasOther ? [
              <Bar key="other" dataKey="other_count" name={SIDE_LABELS.other} stackId="side" fill={SIDE_COLORS.other} radius={[2, 2, 0, 0]} />,
            ] : []),
          ] : (
            <Bar dataKey="count" name="routes" fill="#4fc3f7" radius={[2, 2, 0, 0]} />
          )}
        </BarChart>
      </ResponsiveContainer>
    </ChartPanel>
  );
};

/** 按日加权 pnl_vwap / 平均 par_rate 双折线（双 y 轴；支持全部 / 买入 / 卖出切换）。
 *  014: 走势仅含「有数据交易日」（不补零 —— 补 0 会把无数据伪装成零成本），
 *  标题标注实际天数，缺失定位见覆盖率表与 BDIB 缺口附录。 */
export const DailyTrendChart = ({ data }: { data: TcaReportSummary['daily_series'] }) => {
  const [sideView, setSideView] = useState<SideView>('total');
  const hasSide = data.some(
    (p) => p.weighted_pnl_vwap_buy != null || p.weighted_pnl_vwap_sell != null
      || p.avg_par_rate_buy != null || p.avg_par_rate_sell != null,
  );
  // 报告数据切换后无方向拆分时强制回落到「全部」，避免隐藏控件却仍按旧方向渲染
  const effectiveSideView: SideView = hasSide ? sideView : 'total';
  const suffix = effectiveSideView === 'total' ? '' : `_${effectiveSideView}`;
  const tag = SIDE_VIEW_TAGS[effectiveSideView];
  return (
    <ChartPanel
      title={data.length ? `按日走势（${data.length} 个有数据交易日）` : '按日走势'}
      empty={!data.length}
      action={hasSide ? (
        <SegmentedField<SideView>
          ariaLabel="按日走势方向"
          options={SIDE_VIEW_OPTIONS}
          value={sideView}
          onChange={(value) => setSideView(value as SideView)}
        />
      ) : undefined}
    >
      <ResponsiveContainer width="100%" height={260}>
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
          <XAxis dataKey="date" fontSize={11} />
          <YAxis yAxisId="pnl" fontSize={11} />
          <YAxis yAxisId="par" orientation="right" fontSize={11} />
          <Tooltip formatter={(value: number, name: string) => [formatReportNum(value), name]} />
          <Legend />
          <Line
            yAxisId="pnl"
            type="monotone"
            dataKey={`weighted_pnl_vwap${suffix}`}
            name={`加权 pnl_vwap${tag}`}
            stroke="#4fc3f7"
            dot={false}
            strokeWidth={1.8}
            connectNulls
          />
          <Line
            yAxisId="par"
            type="monotone"
            dataKey={`avg_par_rate${suffix}`}
            name={`平均 par_rate${tag}`}
            stroke="#ffb74d"
            dot={false}
            strokeWidth={1.8}
            connectNulls
          />
        </LineChart>
      </ResponsiveContainer>
    </ChartPanel>
  );
};

/** broker/algo 排行横向条形（有方向拆分时并列展示 全部 / 买入 / 卖出；否则沿用正红负绿） */
export const RankingBarChart = ({ title, rows }: { title: string; rows: TcaRankingRow[] }) => {
  const shown = rows.slice(0, 10);
  const hasSide = shown.some(
    (row) => row.weighted_pnl_vwap_buy != null || row.weighted_pnl_vwap_sell != null,
  );
  return (
    <ChartPanel title={title} empty={!shown.length}>
      <ResponsiveContainer width="100%" height={Math.max(200, shown.length * (hasSide ? 42 : 32))}>
        <BarChart data={shown} layout="vertical" margin={{ left: 60 }}>
          <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
          <XAxis type="number" fontSize={11} />
          <YAxis type="category" dataKey="name" fontSize={11} width={80} />
          <Tooltip
            formatter={(value: number, name: string, item: unknown) => {
              if (hasSide) return [formatReportNum(value), name];
              const row = (item as { payload?: TcaRankingRow } | undefined)?.payload;
              const suffix = row?.n_used != null && row.route_count
                ? `（n=${row.n_used}/${row.route_count}）`
                : '';
              return [`${formatReportNum(value)}${suffix}`, '加权 pnl_vwap'];
            }}
          />
          {hasSide ? [
            <Legend key="legend" />,
            <Bar key="total" dataKey="weighted_pnl_vwap" name="全部" fill="#4fc3f7" radius={[0, 2, 2, 0]} />,
            <Bar key="buy" dataKey="weighted_pnl_vwap_buy" name={SIDE_LABELS.buy} fill={SIDE_COLORS.buy} radius={[0, 2, 2, 0]} />,
            <Bar key="sell" dataKey="weighted_pnl_vwap_sell" name={SIDE_LABELS.sell} fill={SIDE_COLORS.sell} radius={[0, 2, 2, 0]} />,
          ] : (
            <Bar dataKey="weighted_pnl_vwap" radius={[0, 2, 2, 0]}>
              {shown.map((row) => (
                <Cell key={row.name} fill={(row.weighted_pnl_vwap ?? 0) >= 0 ? '#ef5350' : '#26a69a'} />
              ))}
            </Bar>
          )}
        </BarChart>
      </ResponsiveContainer>
    </ChartPanel>
  );
};

/** PWP 五档位均值曲线（按买卖方向拆为 全部 / 买入 / 卖出 三线） */
export const PwpCurveChart = ({ data }: { data: TcaReportSummary['pwp_curve'] }) => {
  const hasSide = data.some((p) => p.avg_pwp_buy != null || p.avg_pwp_sell != null);
  return (
    <ChartPanel title="PWP 分档均值" empty={!data.some((p) => p.avg_pwp != null)}>
      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
          <XAxis dataKey="rate" tickFormatter={(v: number) => `${v}%`} fontSize={11} />
          <YAxis fontSize={11} domain={['auto', 'auto']} />
          <Tooltip
            formatter={(value: number, name: string) => [formatReportNum(value), name]}
            labelFormatter={(v: number) => `POV ${v}%`}
          />
          {hasSide ? [
            <Legend key="legend" />,
            <Line
              key="total"
              type="monotone"
              dataKey="avg_pwp"
              name="全部"
              stroke="#4fc3f7"
              strokeWidth={1.8}
              strokeDasharray="4 4"
              dot={{ r: 3 }}
              connectNulls
            />,
            <Line
              key="buy"
              type="monotone"
              dataKey="avg_pwp_buy"
              name={SIDE_LABELS.buy}
              stroke={SIDE_COLORS.buy}
              strokeWidth={2}
              dot={{ r: 3 }}
              connectNulls
            />,
            <Line
              key="sell"
              type="monotone"
              dataKey="avg_pwp_sell"
              name={SIDE_LABELS.sell}
              stroke={SIDE_COLORS.sell}
              strokeWidth={2}
              dot={{ r: 3 }}
              connectNulls
            />,
          ] : (
            <Line type="monotone" dataKey="avg_pwp" stroke="#4fc3f7" strokeWidth={2} dot={{ r: 4 }} connectNulls />
          )}
        </LineChart>
      </ResponsiveContainer>
    </ChartPanel>
  );
};
