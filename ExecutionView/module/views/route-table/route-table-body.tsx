import { Fragment, type ReactNode } from 'react';
import { AlertCircle, ChevronDown, ChevronRight } from 'lucide-react';
import { ROUTE_GROUP_BY_LABELS } from '@execution/lib';
import type { Route } from '@execution/types';
import { TOTAL_COLS, type GroupConfig, type RouteGroup } from './helpers';
import { SubGroupHeader } from './group-header';

interface RouteTableBodyProps {
  isLoading: boolean;
  filteredRoutes: Route[];
  groupedRoutes: RouteGroup[];
  groupConfig: GroupConfig;
  expandedGroups: Set<string>;
  onToggleGroup: (key: string) => void;
  renderRow: (route: Route) => ReactNode;
}

export function RouteTableBody({
  isLoading, filteredRoutes, groupedRoutes, groupConfig, expandedGroups, onToggleGroup, renderRow,
}: RouteTableBodyProps) {
  if (isLoading && filteredRoutes.length === 0) {
    return (
      <tbody>
        <tr>
          <td colSpan={TOTAL_COLS} className="text-center py-12 text-muted-foreground">
            <div className="flex flex-col items-center gap-2">
              <AlertCircle className="h-8 w-8 opacity-40" />
              <span className="text-sm">Loading routes...</span>
            </div>
          </td>
        </tr>
      </tbody>
    );
  }

  if (filteredRoutes.length === 0) {
    return (
      <tbody>
        <tr>
          <td colSpan={TOTAL_COLS} className="text-center py-12 text-muted-foreground">
            <div className="flex flex-col items-center gap-2">
              <AlertCircle className="h-8 w-8 opacity-40" />
              <span className="text-sm">No routes found matching your criteria</span>
            </div>
          </td>
        </tr>
      </tbody>
    );
  }

  return (
    <tbody>
      {groupedRoutes.map(group => (
        <Fragment key={group.key}>
          {/* Primary group header */}
          {groupConfig.primary !== 'none' && (
            <tr
              className="bg-secondary/40 border-y border-border/60 cursor-pointer select-none"
              onClick={() => onToggleGroup(group.key)}
            >
              <td colSpan={TOTAL_COLS} className="px-4 py-1.5 text-xs font-semibold">
                <div className="flex items-center gap-1.5">
                  {expandedGroups.has(group.key)
                    ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                    : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                  <span className="text-primary">{ROUTE_GROUP_BY_LABELS[groupConfig.primary]}:</span>{' '}
                  {group.key}
                  <span className="ml-2 text-muted-foreground/60">
                    ({group.subGroups
                      ? group.subGroups.reduce((sum, sg) => sum + sg.routes.length, 0)
                      : group.routes.length
                    })
                  </span>
                </div>
              </td>
            </tr>
          )}
          {/* Secondary groups or direct rows */}
          {(groupConfig.primary === 'none' || expandedGroups.has(group.key)) && (
            group.subGroups ? (
              group.subGroups.map(subGroup => (
                <Fragment key={`${group.key}-${subGroup.key}`}>
                  <SubGroupHeader
                    primaryKey={group.key}
                    subKey={subGroup.key}
                    subRoutes={subGroup.routes}
                    isExpanded={expandedGroups.has(`${group.key}-${subGroup.key}`)}
                    secondary={groupConfig.secondary}
                    onToggle={onToggleGroup}
                  />
                  {(expandedGroups.has(`${group.key}-${subGroup.key}`)) && subGroup.routes.map(renderRow)}
                </Fragment>
              ))
            ) : (
              group.routes.map(renderRow)
            )
          )}
        </Fragment>
      ))}
    </tbody>
  );
}
