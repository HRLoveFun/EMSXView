/** Index pool selector for the MarketView monitor board. */

import type { MonitorPoolSummary } from '../types';

interface PoolSelectorProps {
  pools: MonitorPoolSummary[];
  value: string | null;
  onChange: (poolId: string) => void;
  loading?: boolean;
  error?: string | null;
}

export const PoolSelector = ({
  pools,
  value,
  onChange,
  loading = false,
  error = null,
}: PoolSelectorProps) => {
  if (!pools.length) {
    return (
      <div className="text-[11px] text-muted-foreground">
        {loading ? 'Loading index pools…' : error ? `Index pools unavailable: ${error}` : null}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Index pool</span>
      {pools.map((pool) => {
        const active = pool.pool_id === value;
        return (
          <button
            key={pool.pool_id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(pool.pool_id)}
            title={`${pool.label} · ${pool.member_count} members · ${pool.source} · as of ${pool.as_of || '—'}`}
            className={`rounded-full border px-3 py-1 text-[11px] transition ${
              active
                ? 'border-sky-500/60 bg-sky-500/10 text-sky-700'
                : 'border-border/60 text-muted-foreground hover:text-foreground'
            }`}
          >
            {pool.pool_id}
            <span className="ml-1 opacity-60">{pool.member_count}</span>
          </button>
        );
      })}
    </div>
  );
};
