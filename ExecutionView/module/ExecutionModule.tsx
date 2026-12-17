// ExecutionModule — self-contained entry point for the Execution domain
// Receives shell services via useShellContext() and contributes toolbar info via onContribute.
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { MonitorBoard } from '@execution/views/MonitorBoard';
import { RouteSpeedBoard } from '@execution/views/RouteSpeedBoard';
import { ExecutionBoard } from '@execution/views/ExecutionBoard';
import { ExecutionViewTabs } from '@execution/views/ExecutionViewTabs';
import { SettingsBoard } from '@execution/views/settings/SettingsBoard';
import { SubOrderReviewPanel } from '@execution/components/sub-order-review-panel';
import { DailyBrokerPolicyConfirmModal } from '@execution/components/daily-broker-policy-confirm-modal';
import { useExecutionViewData } from '@execution/hooks/use-execution-view-data';
import { useOrdersStream } from '@execution/hooks/use-orders-stream';
import { useRoutesStream } from '@execution/hooks/use-routes-stream';
import { useRouteSpeed } from '@execution/hooks/use-route-speed';
import { useExecutionState } from '@execution/hooks/use-execution-state';
import type { ExecutionViewTab } from '@execution/hooks/use-execution-state';
import type {
  ExecutionModuleContribution,
  ExecutionModuleProps,
} from '@execution/module.contract';
import type { OrderFocusRequest } from '@execution/types';
import { useStartupStatus } from '@shared/hooks/use-startup-status';
import { useShellContext } from '@shared/lib/shell-context';
import type { RealtimeClient } from '@shared/services/realtime';

export default function ExecutionModule({ onContribute }: ExecutionModuleProps) {
  const shell = useShellContext();

  // Bloomberg Terminal is already authenticated locally
  const isAuthenticated = true;

  // Local UI state
  // lastUpdatedAt 仅用于对外贡献信息，用 ref 记录以避免 effect 内同步 setState
  const lastUpdatedAtRef = useRef<number | null>(null);
  const [settingsInitialSection, setSettingsInitialSection] = useState<
    'global' | 'monitor-conditions' | 'broker-algo' | 'parameter-frequency' | 'route-plans' | 'data-manager' | 'about'
  >('global');
  const [monitorExceptionCount, setMonitorExceptionCount] = useState(0);
  const [tradeFocusRequest, setTradeFocusRequest] = useState<OrderFocusRequest | null>(null);

  // Startup status
  const {
    elapsedSeconds: backendBootstrapElapsedSec,
    isReady: isBackendReady,
  } = useStartupStatus({ enabled: isAuthenticated });

  // Execution data
  const {
    allOrders,
    allRoutes,
    currentTrader,
    selectedOrders,
    isLoading,
    snapshotEpoch,
    fetchOrders,
    handleRefresh,
    handleBatchUpdate,
    handleSelectionChange,
    handleClearSelection,
    handleClearCache,
    handleCancelRoute,
    handleModifyRoute,
    handleModifyOrder,
  } = useExecutionViewData({
    isAuthenticated,
    isBackendReady,
    streamConnected: shell.streamConnected,
    allowFallbackFetch: shell.subscriptionsWarmingMode === 'timed-out',
    onAuthenticationFailure: shell.logout,
    onToast: shell.addToast,
  });

  // Stream hooks
  const { orders: streamOrders } = useOrdersStream({
    client: shell.realtimeClient as RealtimeClient | null,
    initialOrders: allOrders,
    enabled: shell.streamConnected,
    resetToken: snapshotEpoch,
  });
  const { routes: streamRoutes } = useRoutesStream({
    client: shell.realtimeClient as RealtimeClient | null,
    initialRoutes: allRoutes,
    enabled: shell.streamConnected,
    resetToken: snapshotEpoch,
  });

  const effectiveOrders = useMemo(() => {
    if (shell.streamConnected && streamOrders.length > 0) return streamOrders;
    return allOrders;
  }, [shell.streamConnected, streamOrders, allOrders]);
  const effectiveRoutes = useMemo(() => {
    if (shell.streamConnected && streamRoutes.length > 0) return streamRoutes;
    return allRoutes;
  }, [shell.streamConnected, streamRoutes, allRoutes]);

  useEffect(() => {
    if (effectiveOrders.length > 0 || effectiveRoutes.length > 0) {
      lastUpdatedAtRef.current = Date.now();
    }
  }, [effectiveOrders, effectiveRoutes]);

  // Execution domain state
  const {
    activeTab,
    setActiveTab,
    currentFilters,
    monitorConditions,
    setMonitorConditions,
    filteredOrders,
    monitorCount,
    handleFilterChange,
  } = useExecutionState({ effectiveOrders, effectiveRoutes });

  // Monitor → Trade：切到 Trade 页签、必要时清筛选并提示、选中并定位该订单
  const handleJumpToTrade = useCallback((orderId: string) => {
    if (!effectiveOrders.some((order) => order.id === orderId)) {
      shell.addToast('error', `Order ${orderId} is no longer in the current order list`);
      return;
    }
    if (!filteredOrders.some((order) => order.id === orderId)) {
      handleFilterChange({});
      shell.addToast('info', `Trade filters cleared to locate order ${orderId}`);
    }
    handleSelectionChange(new Set([orderId]));
    setTradeFocusRequest((prev) => ({ orderId, nonce: (prev?.nonce ?? 0) + 1 }));
    setActiveTab('trade');
  }, [effectiveOrders, filteredOrders, handleFilterChange, handleSelectionChange, setActiveTab, shell]);

  // 手动切换页签时清掉上一次的跳转定位请求，避免再次进入 Trade 时重复展开/滚动
  const handleTabChange = useCallback((tab: ExecutionViewTab) => {
    setTradeFocusRequest(null);
    setActiveTab(tab);
  }, [setActiveTab]);

  // 232：路由级实时执行速度（模块级轮询，切页签不断基线）
  const {
    snapshot: routeSpeedSnapshot,
    error: routeSpeedError,
    isLoading: routeSpeedLoading,
    flagged: routeSpeedFlagged,
    reload: reloadRouteSpeed,
  } = useRouteSpeed({ enabled: isBackendReady && isAuthenticated });

  // Toolbar order count
  const toolbarOrderCount = useMemo(() => {
    switch (activeTab) {
      case 'monitor': return monitorCount;
      case 'trade': return filteredOrders.length;
      case 'settings': return effectiveOrders.length;
      default: return effectiveOrders.length;
    }
  }, [activeTab, effectiveOrders.length, filteredOrders.length, monitorCount]);

  // 向 Shell 上报工具栏信息 —— 严格按模块契约 ExecutionModuleContribution 构造
  useEffect(() => {
    const contribution: ExecutionModuleContribution = {
      counts: {
        orders: toolbarOrderCount,
        routes: effectiveRoutes.length,
      },
      isLoading,
      lastUpdatedAt: lastUpdatedAtRef.current,
      refresh: handleRefresh,
      clearCache: handleClearCache,
    };
    onContribute?.(contribution);
  }, [toolbarOrderCount, effectiveRoutes.length, isLoading, effectiveOrders, effectiveRoutes, handleRefresh, handleClearCache, onContribute]);

  return (
    <div className="space-y-3">
      {/* 057 DL-17a/071：每日券商准入确认（当地 08:00 后首次打开） */}
      <DailyBrokerPolicyConfirmModal />
      {shell.subscriptionsWarming ? (
        <div
          className={
            shell.subscriptionsWarmingMode === 'timed-out'
              ? 'rounded-xl border border-dashed border-amber-500/50 bg-amber-500/5 px-4 py-3 text-xs text-amber-700 dark:text-amber-300'
              : 'rounded-xl border border-dashed border-primary/40 bg-primary/5 px-4 py-3 text-xs text-muted-foreground'
          }
        >
          {shell.subscriptionsWarmingMode === 'initial' && (
            <>
              Establishing EMSX subscriptions — order &amp; route streams will populate momentarily.
              You can explore CostView, MarketView, and Database tabs while we wait.
            </>
          )}
          {shell.subscriptionsWarmingMode === 'reconnecting' && (
            <>
              Realtime stream interrupted — reconnecting and resuming order &amp; route updates.
            </>
          )}
          {shell.subscriptionsWarmingMode === 'timed-out' && (
            <>
              EMSX subscription warm-up is taking longer than expected ({backendBootstrapElapsedSec}s).
              Falling back to REST polling so the table stays populated. Realtime updates will
              resume automatically once the subscription is healthy.
            </>
          )}
        </div>
      ) : null}
      <ExecutionViewTabs
        activeTab={activeTab}
        onTabChange={handleTabChange}
        monitorExceptionCount={monitorExceptionCount}
        speedExceptionCount={routeSpeedFlagged}
        monitorView={
          <div className="space-y-4">
            <MonitorBoard
              allOrders={effectiveOrders}
              allRoutes={effectiveRoutes}
              isLoading={isLoading}
              conditions={monitorConditions}
              onConditionsChange={setMonitorConditions}
              onOpenConditionsSettings={() => {
                setSettingsInitialSection('monitor-conditions');
                setActiveTab('settings');
              }}
              onExceptionCountChange={setMonitorExceptionCount}
              onJumpToTrade={handleJumpToTrade}
            />
          </div>
        }
        speedView={
          <RouteSpeedBoard
            snapshot={routeSpeedSnapshot}
            isLoading={routeSpeedLoading}
            error={routeSpeedError}
            onRefresh={reloadRouteSpeed}
          />
        }
        executionView={
          <ExecutionBoard
            orders={filteredOrders}
            allOrders={effectiveOrders}
            routes={effectiveRoutes}
            selectedOrders={selectedOrders}
            onSelectionChange={handleSelectionChange}
            isLoading={isLoading}
            filters={currentFilters}
            onFilterChange={handleFilterChange}
            currentTrader={currentTrader}
            onBatchUpdate={handleBatchUpdate}
            onClearSelection={handleClearSelection}
            onCancelRoute={handleCancelRoute}
            onModifyRoute={handleModifyRoute}
            onModifyOrder={handleModifyOrder}
            onRefresh={fetchOrders}
            focusOrderRequest={tradeFocusRequest}
          />
        }
        routeEngineView={
          <SubOrderReviewPanel
            currentTrader={currentTrader}
            onRefresh={fetchOrders}
          />
        }
        settingsView={
          <SettingsBoard
            key={settingsInitialSection}
            monitorConditions={monitorConditions}
            onMonitorConditionsChange={setMonitorConditions}
            initialSection={settingsInitialSection}
          />
        }
      />
    </div>
  );
}
