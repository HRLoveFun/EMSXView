import { useCallback, useState } from 'react';

export function useRouteSelection() {
  const [selectedRouteIds, setSelectedRouteIds] = useState<Set<string>>(new Set());
  const [isBatchCancelOpen, setIsBatchCancelOpen] = useState(false);
  const [isBatchModifyOpen, setIsBatchModifyOpen] = useState(false);

  const toggleRouteSelection = useCallback((routeId: string) => {
    setSelectedRouteIds(prev => {
      const next = new Set(prev);
      if (next.has(routeId)) next.delete(routeId); else next.add(routeId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedRouteIds(new Set()), []);
  const selectAll = useCallback((ids: string[]) => setSelectedRouteIds(new Set(ids)), []);

  return {
    selectedRouteIds, setSelectedRouteIds, toggleRouteSelection, clearSelection, selectAll,
    isBatchCancelOpen, setIsBatchCancelOpen,
    isBatchModifyOpen, setIsBatchModifyOpen,
  };
}
