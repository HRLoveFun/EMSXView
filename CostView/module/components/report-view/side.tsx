/** ReportView 买卖方向统一视觉语言（徽标 / 配色 / 买卖结构条）。
 *
 *  方向值来自上游 `Side` 列：实测为 `B` / `S`，部分数据/接口为 `BUY` / `SELL`，
 *  空值或其它值归入「其他」。整个 Report 页面只用这一处归一与配色，避免各面板
 *  各写一套颜色或把 B/BUY 拆成两个桶。
 */

export type SideKey = 'buy' | 'sell' | 'other';

/** 图表序列配色：买=红、卖=绿、其他=灰（与 SideBadge 同一语义） */
export const SIDE_COLORS: Record<SideKey, string> = {
  buy: '#ef5350',
  sell: '#26a69a',
  other: '#8d6e63',
};

export const SIDE_LABELS: Record<SideKey, string> = {
  buy: '买入',
  sell: '卖出',
  other: '其他',
};

export const SIDE_SHORT_LABELS: Record<SideKey, string> = {
  buy: '买',
  sell: '卖',
  other: '其他',
};

/** 方向文字色（表格列 / KPI 卡片对照行共用，与 SIDE_COLORS 同一语义） */
export const SIDE_TEXT_CLASSES: Record<SideKey, string> = {
  buy: 'text-rose-500',
  sell: 'text-emerald-500',
  other: 'text-muted-foreground',
};

const SIDE_BADGE_CLASSES: Record<SideKey, string> = {
  buy: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
  sell: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  other: 'bg-muted text-muted-foreground border-border',
};

/** 上游方向值 → 方向桶；空值返回 null（展示为「—」而非「其他」）。 */
export function sideKeyFromValue(value: string | null | undefined): SideKey | null {
  if (value == null) return null;
  const text = String(value).trim().toUpperCase();
  if (!text) return null;
  if (text === 'B' || text === 'BUY') return 'buy';
  if (text === 'S' || text === 'SELL') return 'sell';
  return 'other';
}

/** 方向徽标：买（红）/ 卖（绿）/ 其他（灰）；空值显示占位符。 */
export function SideBadge({ side, title }: { side: string | null | undefined; title?: string }) {
  const key = sideKeyFromValue(side);
  if (!key) return <span className="text-muted-foreground">—</span>;
  return (
    <span
      title={title ?? (side ?? undefined)}
      className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${SIDE_BADGE_CLASSES[key]}`}
    >
      {SIDE_LABELS[key]}
    </span>
  );
}

/** 买卖结构条：按金额占比堆叠（买红 / 卖绿 / 其他灰），悬停显示三项金额。 */
export function SideSplitBar({
  buy,
  sell,
  other = 0,
  width = 96,
  moneyFormatter,
}: {
  buy: number | null | undefined;
  sell: number | null | undefined;
  other?: number | null;
  width?: number;
  moneyFormatter: (value: number | null) => string;
}) {
  const buyV = buy ?? 0;
  const sellV = sell ?? 0;
  const otherV = other ?? 0;
  const total = buyV + sellV + otherV;
  if (total <= 0) return <span className="text-[10px] text-muted-foreground">—</span>;
  const pct = (v: number) => `${((v / total) * 100).toFixed(0)}%`;
  const segment = (key: SideKey, value: number) =>
    value > 0 ? (
      <div
        className="h-full"
        style={{ width: pct(value), backgroundColor: SIDE_COLORS[key] }}
        title={`${SIDE_LABELS[key]} ${moneyFormatter(value)}（${pct(value)}）`}
      />
    ) : null;
  return (
    <div className="flex flex-col gap-0.5">
      <div
        className="flex overflow-hidden rounded-sm bg-muted"
        style={{ width, height: 6 }}
        aria-label={`买入 ${pct(buyV)}，卖出 ${pct(sellV)}${otherV > 0 ? `，其他 ${pct(otherV)}` : ''}`}
      >
        {segment('buy', buyV)}
        {segment('sell', sellV)}
        {segment('other', otherV)}
      </div>
      <div className="flex justify-between text-[9px] text-muted-foreground" style={{ width }}>
        <span>买 {pct(buyV)}</span>
        <span>卖 {pct(sellV)}</span>
      </div>
    </div>
  );
}
