import { CheckCircle2 } from 'lucide-react';
import { ViolationList } from '@execution/components/compliance-violation';
import type { Route } from '@execution/types';
import type { PerRouteOutcome } from './types';

export function BatchModifyTargets({
  routes,
  perRoute,
}: {
  routes: Route[];
  perRoute: PerRouteOutcome;
}) {
  return (
    <div className="max-h-48 overflow-y-auto border border-border rounded text-xs">
      <table className="w-full">
        <thead className="bg-secondary/50">
          <tr>
            <th className="text-left px-2 py-1">Route</th>
            <th className="text-left px-2 py-1">Ticker</th>
            <th className="text-left px-2 py-1">Broker</th>
            <th className="text-right px-2 py-1">Qty → Filled</th>
            <th className="text-left px-2 py-1">Type / TIF</th>
            <th className="text-left px-2 py-1">Status</th>
          </tr>
        </thead>
        <tbody>
          {routes.map(r => {
            const key = `${r.sequence}.${r.routeId}`;
            const pr = perRoute[key];
            return (
              <tr key={r.id}
                className={
                  'border-t border-border/50 ' +
                  (pr?.status === 'BLOCKED' ? 'bg-red-500/5 ' : '') +
                  (pr?.status === 'SUCCESS' ? 'bg-emerald-500/5 ' : '') +
                  (pr?.status === 'FAILED' ? 'bg-amber-500/5 ' : '')
                }
              >
                <td className="px-2 py-0.5 font-mono">{key}</td>
                <td className="px-2 py-0.5">{r.ticker || '-'}</td>
                <td className="px-2 py-0.5 font-mono">{r.broker}</td>
                <td className="px-2 py-0.5 text-right font-mono-numbers">{r.amount} → {r.filled}</td>
                <td className="px-2 py-0.5">{r.orderType || '-'} / {r.tif || '-'}</td>
                <td className="px-2 py-0.5">
                  {pr?.status === 'SUCCESS' && <span className="text-emerald-600 inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3" />Modified</span>}
                  {pr?.status === 'BLOCKED' && <ViolationList violations={pr.violations} />}
                  {pr?.status === 'FAILED' && <span className="text-amber-600">{pr.message}</span>}
                  {!pr?.status && (pr?.violations?.length ?? 0) > 0 && <ViolationList violations={pr!.violations} />}
                  {!pr && r.status}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
