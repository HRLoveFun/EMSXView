import type { ReactNode } from 'react';
import type { ExecutionViewTab } from '@execution/hooks/use-execution-state';
import { TabBar, type TabBarItem } from '@/components/tab-bar';

interface ExecutionViewTabsProps {
  activeTab: ExecutionViewTab;
  onTabChange: (tab: ExecutionViewTab) => void;
  monitorView: ReactNode;
  speedView: ReactNode;
  executionView: ReactNode;
  routeEngineView: ReactNode;
  settingsView: ReactNode;
  monitorExceptionCount?: number;
  speedExceptionCount?: number;
  tradeExceptionCount?: number;
}

export function ExecutionViewTabs({
  activeTab,
  onTabChange,
  monitorView,
  speedView,
  executionView,
  routeEngineView,
  settingsView,
  monitorExceptionCount = 0,
  speedExceptionCount = 0,
  tradeExceptionCount = 0,
}: ExecutionViewTabsProps) {
  // The badge represents the count of orders currently matching alert
  // conditions. We surface this as a tooltip + aria-label so non-technical
  // users (and screen readers) understand the meaning of the red number,
  // instead of having to guess from a bare digit floating beside the tab.
  const renderBadge = (count: number, kind: 'monitor' | 'speed' | 'trade') => {
    if (count <= 0) return null;
    const label =
      kind === 'monitor'
        ? `${count} order${count === 1 ? '' : 's'} flagged on Monitor (critical / lazy / alert conditions)`
        : kind === 'speed'
          ? `${count} route${count === 1 ? '' : 's'} flagged by execution speed`
          : `${count} order${count === 1 ? '' : 's'} have trade exceptions`;
    return (
      <span
        className="ml-1.5 inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-semibold leading-none"
        title={label}
        aria-label={label}
      >
        {count > 99 ? '99+' : count}
      </span>
    );
  };

  const items: ReadonlyArray<TabBarItem<ExecutionViewTab>> = [
    { value: 'monitor', label: <>Monitor{renderBadge(monitorExceptionCount, 'monitor')}</> },
    { value: 'speed', label: <>Speed{renderBadge(speedExceptionCount, 'speed')}</> },
    { value: 'trade', label: <>Trade{renderBadge(tradeExceptionCount, 'trade')}</> },
    { value: 'route-engine', label: 'Route Engine' },
    { value: 'settings', label: 'Settings' },
  ];

  return (
    <>
      <TabBar
        items={items}
        value={activeTab}
        onChange={onTabChange}
        variant="underline"
        ariaLabel="Execution View tabs"
      />

      {activeTab === 'monitor'
        ? monitorView
        : activeTab === 'speed'
          ? speedView
          : activeTab === 'trade'
            ? executionView
            : activeTab === 'route-engine'
              ? routeEngineView
              : settingsView}
    </>
  );
}