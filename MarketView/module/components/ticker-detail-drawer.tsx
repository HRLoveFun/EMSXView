/**
 * 行详情抽屉（057 节点一）：三张图共用同一时间桶与同一 x 轴。
 *
 * 1) 价格—成交量分布：每 10 分钟一个时间桶，桶内按价格分档显示成交量，
 *    每个桶叠加 OHLC 点（高—低竖线 + 开/收短横）；右轴为相对前收的百分比变动。
 * 2) 累计成交量：当日 vs 前五个交易日均值，每桶一个数据点。
 * 3) 累计成交量占比：两条曲线各除以自身当日总量，压到 0–1，每桶一个数据点。
 *
 * 三图的绘图区宽度一致（左轴 64px、右轴 72px），刻度取同一组时间桶，
 * 因此纵向对齐。缺 bar 的时间桶显式标 gap，折线断开不插值。
 */

import { useEffect, useMemo, useState } from 'react';
import { useAsyncData } from '@shared/hooks/use-async-data';

import * as R from 'recharts';

import { fetchTickerDetail } from '../services/api';
import { fmtCompact, fmtNumber } from '../marketview-utils';
import type { TickerDetailPayload } from '../types';
import { AXIS_LEFT, AXIS_RIGHT, CHART_HEIGHT } from './ticker-detail/layout';
import { PriceVolumeHeatmap } from './ticker-detail/price-volume-heatmap';

interface TickerDetailDrawerProps {
  ticker: string;
  tradeDate?: string | null;
  onClose: () => void;
}

/** 容器宽度（像素）：热力图用与 recharts 相同的像素坐标，保证三图 x 轴等长。 */
function useMeasuredWidth() {
  // 用 callback ref：节点只在数据加载后才挂载，一次性 effect 会错过它
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (!element) return;
    const update = (): void => setWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return { ref: setElement, width };
}

/** x 轴刻度：取约 8 个等距时间桶，三图共用。 */
function useTickIndexes(count: number): number[] {
  return useMemo(() => {
    if (count <= 0) return [];
    const step = Math.max(1, Math.ceil(count / 8));
    const indexes: number[] = [];
    for (let index = 0; index < count; index += step) indexes.push(index);
    const last = count - 1;
    if (indexes[indexes.length - 1] !== last) indexes.push(last);
    return indexes;
  }, [count]);
}

/** 累计量 / 累计量占比：两张折线图共用一份对齐数据（每桶一个点）。 */
export function cumulativeSeries(detail: TickerDetailPayload) {
  return detail.buckets.map((bucket, index) => {
    const prev = detail.prev_buckets[index];
    return {
      label: bucket.label,
      todayVolume: bucket.cumulative_volume,
      prevVolume: prev?.cumulative_volume ?? null,
      todayPct: bucket.cumulative_pct != null ? bucket.cumulative_pct * 100 : null,
      prevPct: prev?.cumulative_pct != null ? prev.cumulative_pct * 100 : null,
      gap: bucket.gap,
    };
  });
}

export function CumulativeChart({
  data,
  dataKeyToday,
  dataKeyPrev,
  domain,
  tickFormatter,
  caption,
  tickLabels,
}: {
  data: ReturnType<typeof cumulativeSeries>;
  dataKeyToday: string;
  dataKeyPrev: string;
  domain: [number, number | 'auto'];
  tickFormatter: (value: number) => string;
  caption: string;
  tickLabels: string[];
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-background/60 p-3">
      <p className="mb-1 text-xs text-muted-foreground">{caption}</p>
      <R.ResponsiveContainer width="100%" height={CHART_HEIGHT}>
        <R.LineChart data={data} margin={{ top: 6, right: 0, bottom: 4, left: 0 }}>
          <R.CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.4} />
          <R.XAxis dataKey="label" ticks={tickLabels} interval={0} tick={{ fontSize: 10 }} />
          <R.YAxis
            yAxisId="left"
            tick={{ fontSize: 10 }}
            width={AXIS_LEFT}
            domain={domain}
            tickFormatter={tickFormatter}
          />
          {/* 右侧留白与量价图的右轴等宽，保证三图绘图区一致 */}
          <R.YAxis yAxisId="right" orientation="right" width={AXIS_RIGHT} tick={false} axisLine={false} tickLine={false} />
          <R.Tooltip
            contentStyle={{
              backgroundColor: 'var(--card)',
              border: '1px solid var(--border)',
              borderRadius: 8,
              fontSize: 11,
            }}
          />
          <R.Legend wrapperStyle={{ fontSize: 11 }} />
          <R.Line
            yAxisId="left"
            type="monotone"
            dataKey={dataKeyToday}
            name="Today"
            stroke="#2563eb"
            strokeWidth={2}
            dot={{ r: 2 }}
            activeDot={{ r: 3 }}
            isAnimationActive={false}
            connectNulls={false}
          />
          <R.Line
            yAxisId="left"
            type="monotone"
            dataKey={dataKeyPrev}
            name="Prev 5D avg"
            stroke="#94a3b8"
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={{ r: 2 }}
            activeDot={{ r: 3 }}
            isAnimationActive={false}
            connectNulls={false}
          />
        </R.LineChart>
      </R.ResponsiveContainer>
    </div>
  );
}

export function TickerDetailDrawer({ ticker, tradeDate, onClose }: TickerDetailDrawerProps) {
  const key = `${ticker}|${tradeDate ?? ''}`;
  const { data, isLoading, error, reload } = useAsyncData(key, () =>
    fetchTickerDetail(ticker, tradeDate ?? undefined),
  );
  const series = useMemo(() => (data ? cumulativeSeries(data) : []), [data]);
  const tickIndexes = useTickIndexes(data?.buckets.length ?? 0);
  const tickLabels = useMemo(
    () => tickIndexes.map((index) => data?.buckets[index]?.label ?? '').filter(Boolean),
    [tickIndexes, data],
  );
  const { ref: chartAreaRef, width: chartWidth } = useMeasuredWidth();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
      role="dialog"
      aria-modal="true"
      // 点击抽屉外空白处关闭（面板内部点击不触发）
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="h-[calc(100vh-2rem)] w-full max-w-[1180px] overflow-y-auto rounded-2xl bg-card p-5 shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 pb-3">
          <div>
            <p className="text-lg font-semibold text-foreground">{ticker}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {data
                ? `${data.trade_date ?? '—'} · ${data.buckets.length} buckets × ${data.bucket_minutes}min · ${data.prev_days} prev day(s) · gaps ${data.gaps.length} · source ${data.source}`
                : 'Ticker detail: price × volume / cumulative volume / cumulative share'}
            </p>
            {data?.session_open ? (
              <p className="mt-1 text-[11px] text-muted-foreground">
                Session {data.session_open}–{data.session_close} ({data.market_code})
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded-full border border-border px-3 py-1 text-xs transition hover:text-foreground"
              onClick={() => reload()}
            >
              Refresh
            </button>
            <button
              type="button"
              className="rounded-full border border-border px-3 py-1 text-xs transition hover:text-foreground"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>

        {isLoading ? (
          <div className="p-6 text-sm text-muted-foreground">Loading ticker detail…</div>
        ) : error ? (
          <div className="p-6 text-sm text-red-700">{error.message}</div>
        ) : data ? (
          <div className="mx-auto mt-4 w-full max-w-[960px] space-y-4">
            <div className="rounded-xl border border-border/70 bg-background/60 p-3">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  Price × volume distribution (one {data.bucket_minutes}-min bucket; darker = more volume; wick +
                  open/close ticks = bucket OHLC)
                </span>
                <span>
                  Total {fmtCompact(data.total_volume)} · Prev5D avg {fmtCompact(data.prev_avg_volume)} · Prev close{' '}
                  {fmtNumber(data.prev_close, 2)}
                </span>
              </div>
              {/* 与 recharts 容器同宽（同 padding/边框的卡片内容区），保证三图 x 轴等长 */}
              <div ref={chartAreaRef}>
                <PriceVolumeHeatmap detail={data} width={chartWidth} tickIndexes={tickIndexes} />
              </div>
            </div>

            <CumulativeChart
              data={series}
              dataKeyToday="todayVolume"
              dataKeyPrev="prevVolume"
              domain={[0, 'auto']}
              tickFormatter={(value: number) => fmtCompact(value)}
              caption={`Cumulative volume: today vs prior ${data.prev_days}-session average (one point per bucket; missing bars break the line, no interpolation)`}
              tickLabels={tickLabels}
            />

            <CumulativeChart
              data={series}
              dataKeyToday="todayPct"
              dataKeyPrev="prevPct"
              domain={[0, 100]}
              tickFormatter={(value: number) => `${value.toFixed(0)}%`}
              caption="Cumulative volume share: each series divided by its own day total (0–100%, one point per bucket)"
              tickLabels={tickLabels}
            />

            {data.gaps.length ? (
              <p className="text-xs text-amber-600">Bucket gaps: {data.gaps.join(', ')}</p>
            ) : null}
          </div>
        ) : (
          <div className="p-6 text-sm text-muted-foreground">No detail data.</div>
        )}
      </div>
    </div>
  );
}
