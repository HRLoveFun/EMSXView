import { useMemo } from 'react';

import { fmtCompact, fmtNumber } from '../../marketview-utils';
import type { TickerDetailPayload } from '../../types';
import { AXIS_LEFT, AXIS_RIGHT, HEATMAP_BOTTOM, HEATMAP_HEIGHT, HEATMAP_TOP } from './layout';

/** 价格—成交量分布（SVG 热力格）+ 逐桶 OHLC 点 + 右轴百分比。 */
export function PriceVolumeHeatmap({
  detail,
  width,
  tickIndexes,
}: {
  detail: TickerDetailPayload;
  width: number;
  tickIndexes: number[];
}) {
  const { buckets, cells } = detail;
  const binCount = detail.price_bin_count;
  const low = detail.price_low;
  const high = detail.price_high;
  const plotWidth = Math.max(width - AXIS_LEFT - AXIS_RIGHT, 1);
  const plotHeight = HEATMAP_HEIGHT - HEATMAP_TOP - HEATMAP_BOTTOM;

  const maxVolume = useMemo(() => cells.reduce((max, cell) => Math.max(max, cell.volume), 0), [cells]);
  const cellsByBucket = useMemo(() => {
    const map = new Map<number, typeof cells>();
    for (const cell of cells) {
      const list = map.get(cell.bucket) ?? [];
      list.push(cell);
      map.set(cell.bucket, list);
    }
    return map;
  }, [cells]);

  if (!buckets.length || !binCount || low == null || high == null || high <= low || width <= 0) {
    return (
      <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
        No usable bars for this session; the price distribution cannot be drawn.
      </div>
    );
  }

  const cellWidth = plotWidth / buckets.length;
  const cellHeight = plotHeight / binCount;
  const priceToY = (price: number): number =>
    HEATMAP_TOP + plotHeight * (1 - (price - low) / (high - low));
  const prevClose = detail.prev_close;
  const pctToLabel = (price: number): string =>
    prevClose && prevClose > 0 ? `${(((price / prevClose) - 1) * 100).toFixed(2)}%` : '';

  return (
    <svg
      width={width}
      height={HEATMAP_HEIGHT}
      viewBox={`0 0 ${width} ${HEATMAP_HEIGHT}`}
      className="block"
      role="img"
      aria-label={`${detail.equ_ticker} price–volume distribution`}
    >
      <rect
        x={AXIS_LEFT}
        y={HEATMAP_TOP}
        width={plotWidth}
        height={plotHeight}
        fill="var(--muted, #f8fafc)"
        opacity={0.35}
      />
      {buckets.map((bucket, index) => {
        const x = AXIS_LEFT + index * cellWidth;
        if (bucket.gap) {
          return (
            <rect
              key={`gap-${bucket.index}`}
              x={x}
              y={HEATMAP_TOP}
              width={cellWidth}
              height={plotHeight}
              fill="#f59e0b"
              opacity={0.12}
            >
              <title>{`${bucket.label} missing bars`}</title>
            </rect>
          );
        }
        return (cellsByBucket.get(index) ?? []).map((cell) => {
          const intensity = maxVolume > 0 ? Math.sqrt(cell.volume / maxVolume) : 0;
          const y = HEATMAP_TOP + plotHeight - (cell.price_bin + 1) * cellHeight;
          return (
            <rect
              key={`c-${cell.bucket}-${cell.price_bin}`}
              x={x}
              y={y}
              width={Math.max(cellWidth - 0.6, 0.6)}
              height={Math.max(cellHeight - 0.6, 0.6)}
              fill="#2563eb"
              opacity={0.08 + 0.82 * intensity}
            >
              <title>{`${buckets[index]?.label ?? ''} · price bin ${cell.price_bin + 1} · ${fmtCompact(cell.volume)}`}</title>
            </rect>
          );
        });
      })}

      {/* 逐桶 OHLC 点：高低竖线 + 开（左）/收（右）短横 */}
      {buckets.map((bucket, index) => {
        if (bucket.gap || bucket.high == null || bucket.low == null) return null;
        const center = AXIS_LEFT + index * cellWidth + cellWidth / 2;
        const yHigh = priceToY(bucket.high);
        const yLow = priceToY(bucket.low);
        const tick = Math.min(cellWidth * 0.28, 4);
        const rising = bucket.close != null && bucket.open != null && bucket.close >= bucket.open;
        const color = rising ? '#0f766e' : '#b91c1c';
        return (
          <g key={`ohlc-${bucket.index}`}>
            <line x1={center} x2={center} y1={yHigh} y2={yLow} stroke={color} strokeWidth={1} opacity={0.9} />
            {bucket.open != null ? (
              <line
                x1={center - tick}
                x2={center}
                y1={priceToY(bucket.open)}
                y2={priceToY(bucket.open)}
                stroke={color}
                strokeWidth={1}
              />
            ) : null}
            {bucket.close != null ? (
              <line
                x1={center}
                x2={center + tick}
                y1={priceToY(bucket.close)}
                y2={priceToY(bucket.close)}
                stroke={color}
                strokeWidth={1}
              />
            ) : null}
            <title>
              {`${bucket.label} O ${fmtNumber(bucket.open, 2)} H ${fmtNumber(bucket.high, 2)} L ${fmtNumber(bucket.low, 2)} C ${fmtNumber(bucket.close, 2)}`}
            </title>
          </g>
        );
      })}

      {/* 左轴价格 / 右轴相对前收百分比（同一组刻度，三图等宽） */}
      {Array.from({ length: 5 }, (_, index) => {
        const price = low + ((high - low) * index) / 4;
        const y = priceToY(price);
        return (
          <g key={`ticks-${index}`}>
            <text x={AXIS_LEFT - 6} y={y + 3} fontSize={9} textAnchor="end" fill="currentColor" opacity={0.65}>
              {fmtNumber(price, 2)}
            </text>
            {prevClose ? (
              <text
                x={AXIS_LEFT + plotWidth + 6}
                y={y + 3}
                fontSize={9}
                fill="currentColor"
                opacity={0.65}
              >
                {pctToLabel(price)}
              </text>
            ) : null}
          </g>
        );
      })}

      {tickIndexes.map((index) => {
        const bucket = buckets[index];
        if (!bucket) return null;
        return (
          <text
            key={`x-${bucket.index}`}
            x={AXIS_LEFT + index * cellWidth + cellWidth / 2}
            y={HEATMAP_TOP + plotHeight + 12}
            fontSize={9}
            textAnchor="middle"
            fill="currentColor"
            opacity={0.65}
          >
            {bucket.label}
          </text>
        );
      })}
    </svg>
  );
}
