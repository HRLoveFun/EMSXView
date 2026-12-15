// AppShell — layout and state orchestration
// All shell-level state lives here. No hidden contexts.
import { Suspense, lazy, useState, useCallback, useEffect, useMemo } from 'react';
import { Toolbar } from '@app/Toolbar';
import { ToastContainer } from '@app/ToastContainer';
import { StartupGate } from '@/components/startup-gate';
import { WorkspaceModuleTabs } from '@app/WorkspaceModuleTabs';
import { Spinner } from '@/components/ui/spinner';
import { ErrorBoundary } from '@/components/error-boundary';
import { useModuleNavigation } from '@app/hooks/use-module-navigation';
import { useStartupStatus } from '@shared/hooks/use-startup-status';
import { createRealtimeClient, type RealtimeClient } from '@shared/services/realtime';
import { tokenService, getToken, TOKEN_KEY, TOKEN_CHANGED_EVENT } from '@shared/services/token-service';
import { HandoffContractsProvider } from '@shared/hooks/use-handoff-contracts';
import { importWithRetry } from '@shared/lib/dynamic-import';
import { moduleRegistry } from '@shared/lib/module-registry';
import { ShellContext } from '@shared/lib/shell-context';
import type { ModuleId, ModuleContribution } from '@shared/lib/module-registry';
import type { ShellContextValue } from '@shared/lib/shell-context';
import type { Toast } from '@shared/types';

/** Skeleton shown while a lazy-loaded module's chunk is downloading. */
function ModuleLoadingSkeleton({ name }: { name: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground"
    >
      <Spinner className="h-6 w-6" />
      <div>Loading {name} module…</div>
    </div>
  );
}

const MAX_TOASTS = 5;

export function AppShell() {
  // ─── Auth state ────────────────────────────────────────────────────────
  // Bloomberg Terminal is already authenticated locally — no login required.
  const [isAuthenticated, setIsAuthenticated] = useState(true);
  const handleLogout = useCallback(() => {
    tokenService.clearToken();
    setIsAuthenticated(false);
  }, []);

  // ─── Toast state ───────────────────────────────────────────────────────
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [droppedToastCount, setDroppedToastCount] = useState(0);

  const addToast = useCallback((type: Toast['type'], message: string) => {
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    setToasts(prev => {
      const next = [...prev, { id, type, message }];
      if (next.length > MAX_TOASTS) {
        setDroppedToastCount(c => c + (next.length - MAX_TOASTS));
        return next.slice(next.length - MAX_TOASTS);
      }
      return next;
    });
  }, []);

  const removeToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const clearDroppedToastCount = useCallback(() => setDroppedToastCount(0), []);

  // ─── Realtime WS connection ────────────────────────────────────────────
  // WS URL is discovered from the first registered module that declares a
  // realtimeWsPath (currently only ExecutionView). No more shell hardcode.
  const [streamConnected, setStreamConnected] = useState(false);

  // token 续期/登出/浏览器其他标签页存储变更时递增，触发 WS 用最新 token 重建连接
  const [tokenVersion, setTokenVersion] = useState(0);
  useEffect(() => {
    const onTokenChanged = () => setTokenVersion((v) => v + 1);
    const onStorage = (e: StorageEvent) => {
      if (e.key === TOKEN_KEY) setTokenVersion((v) => v + 1);
    };
    window.addEventListener(TOKEN_CHANGED_EVENT, onTokenChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(TOKEN_CHANGED_EVENT, onTokenChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  const [streamEverConnected, setStreamEverConnected] = useState(false);
  const [realtimeClient, setRealtimeClient] = useState<RealtimeClient | null>(null);

  // Discover realtime WS path from module descriptors (P1-B3 fix).
  // 防护 (P2): 冲突已在 moduleRegistry.register 层告警, 此处取首个声明模块
  const realtimeWsPath = useMemo(() => {
    return moduleRegistry.findRealtimeDeclarations()[0]?.realtimeWsPath ?? null;
  }, []);

  useEffect(() => {
    if (!realtimeWsPath || !isAuthenticated) return; // No module declared a WS path — skip

    // 防护 (H3): WS 握手在 token 存在时附加认证 token；本地 BYPASS_AUTH 可无 token 连接
    const token = getToken();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const envUrl = import.meta.env.VITE_API_URL;
    let wsBase: string;
    if (envUrl) {
      const isPageSecure = window.location.protocol === 'https:';
      const envIsInsecure = /^http:\/\//i.test(envUrl) || /^ws:\/\//i.test(envUrl);
      if (isPageSecure && envIsInsecure) {
        console.error('[realtime] Refusing to use insecure VITE_API_URL on https page');
        // 在微任务中通知，避免 effect 内同步 setState
        queueMicrotask(() => addToast(
          'error',
          'Insecure VITE_API_URL protocol detected (http/ws). Automatically switched to same-origin WSS. Please check your environment configuration.',
        ));
        wsBase = `${proto}//${window.location.host}`;
      } else {
        wsBase = envUrl.replace(/^http/i, 'ws');
      }
    } else {
      wsBase = `${proto}//${window.location.host}`;
    }
    const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : '';
    const wsUrl = `${wsBase}${realtimeWsPath}${tokenQuery}`;
    const client = createRealtimeClient({ url: wsUrl });

    const unsubscribeStatus = client.onStatus((s) => {
      // 在回调（非渲染期）中同步 client 到 state，避免渲染期访问 ref
      setRealtimeClient(client);
      const isConnected = s === 'connected';
      setStreamConnected(isConnected);
      if (isConnected) {
        setStreamEverConnected(true);
      }
    });
    client.connect();

    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (!client.connected) {
        client.forceReconnect();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubscribeStatus();
      client.disconnect();
      setRealtimeClient(null);
      setStreamConnected(false);
    };
  }, [addToast, isAuthenticated, realtimeWsPath, tokenVersion]);

  // ─── Module contribution — generic, not execution-specific ─────────────
  const [moduleContribution, setModuleContribution] = useState<ModuleContribution>({
    counts: {},
    isLoading: true,
    lastUpdatedAt: null,
    refresh: () => {},
    clearCache: () => {},
  });

  // Derive legacy counters from generic counts for compatible consumers.
  const orderCount = moduleContribution.counts['orders'] ?? 0;
  const routeCount = moduleContribution.counts['routes'] ?? 0;

  // ─── Startup status ───────────────────────────────────────────────────
  const {
    startupStatus,
    connectionStatus,
    elapsedSeconds: backendBootstrapElapsedSec,
    isChecking: checkingStartup,
    retry: retryBackendBootstrap,
    isReady: isBackendReady,
  } = useStartupStatus({ enabled: isAuthenticated });

  // ─── Module navigation ─────────────────────────────────────────────────
  const {
    activeModule,
    setActiveModule,
    shouldShowStartupGate,
    subscriptionsWarming,
    subscriptionsWarmingMode,
    footerConnectionText,
  } = useModuleNavigation({
    startupStatus,
    isBackendReady,
    streamConnected,
    streamEverConnected,
    startupElapsedSeconds: backendBootstrapElapsedSec,
    orderCount,
    routeCount,
  });

  // ─── Shell context value (provided to all modules via React context) ──
  const shellContext: ShellContextValue = useMemo(() => ({
    // 防护 (P2): 导航前校验目标模块已注册 — 未注册 id 拒绝切换, 避免空白页
    navigateTo: (moduleId: ModuleId) => {
      const validated = moduleRegistry.navigateTo(moduleId, activeModule);
      if (validated !== null) setActiveModule(validated);
    },
    addToast,
    realtimeClient,
    streamConnected,
    streamEverConnected,
    subscriptionsWarming,
    subscriptionsWarmingMode,
    logout: handleLogout,
  }), [setActiveModule, activeModule, addToast, realtimeClient, streamConnected, streamEverConnected, subscriptionsWarming, subscriptionsWarmingMode, handleLogout]);

  // ─── Build module views from registry — generic ModuleShellProps only ──
  const moduleViews = useMemo(() => {
    const registeredModules = moduleRegistry.getAll();

    return registeredModules.map(descriptor => {
      // 容错：dev server 重启/HMR 失效时，模块懒加载首请求可能失败；
      // 重试 + 必要的受控刷新，避免 React.lazy 永久缓存失败。
      const LazyModule = lazy(() => importWithRetry(descriptor.loader));

      return {
        moduleId: descriptor.id,
        content: (
          // 防护 (P2): 每个模块独立 ErrorBoundary — 模块崩溃不拖垮外壳与其他模块
          <ErrorBoundary label={`Module:${descriptor.id}`}>
            <Suspense key={descriptor.id} fallback={<ModuleLoadingSkeleton name={descriptor.label} />}>
              <LazyModule onContribute={setModuleContribution} />
            </Suspense>
          </ErrorBoundary>
        ),
      };
    });
  }, []);

  return (
    <ShellContext.Provider value={shellContext}>
    <div className="min-h-screen bg-background flex flex-col">
      <HandoffContractsProvider>
      <Toolbar
        onRefresh={moduleContribution.refresh}
        onClearCache={moduleContribution.clearCache}
        isLoading={!isBackendReady || moduleContribution.isLoading}
        orderCount={orderCount}
        onLogout={handleLogout}
        startupStatus={startupStatus}
        connectionStatus={connectionStatus}
        checkingStartup={checkingStartup}
        lastUpdatedAt={moduleContribution.lastUpdatedAt}
      />

      <main className="flex-1 p-4 space-y-4">
        <ErrorBoundary label="MainContent">
        {shouldShowStartupGate ? (
          <StartupGate
            phase={startupStatus?.phase ?? 'backend_starting'}
            elapsedSeconds={backendBootstrapElapsedSec}
            message={startupStatus?.message}
            httpReady={startupStatus?.backend.httpReady ?? false}
            bloombergStatus={startupStatus?.bloomberg.status ?? 'connecting'}
            subscriptionsReady={startupStatus?.subscriptions.ready ?? false}
            onRetry={retryBackendBootstrap}
          />
        ) : (
          <WorkspaceModuleTabs
            activeModule={activeModule}
            onModuleChange={setActiveModule}
            moduleViews={moduleViews}
          />
        )}
        </ErrorBoundary>
      </main>

      <ToastContainer
        toasts={toasts}
        onRemove={removeToast}
        droppedCount={droppedToastCount}
        onClearDropped={clearDroppedToastCount}
      />

      <footer className="border-t border-border px-4 py-2 bg-card">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <div>EMSXView Trading Tool v1.0.0</div>
          <div>Source: Bloomberg Terminal · {footerConnectionText}</div>
        </div>
      </footer>
      </HandoffContractsProvider>
    </div>
    </ShellContext.Provider>
  );
}
