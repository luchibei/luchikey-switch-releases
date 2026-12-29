import type { RefObject } from "react";
import type { AppId } from "@/lib/api";
import type { Provider } from "@/types";
import type { AppMode, StartupAttachFailure } from "@/types/proxy";
import { appHas, type AppIdWith } from "@/config/appSpecs";
import { isRelayApp } from "@/config/editionCore";
import { RelayQuickBar } from "@/components/luchikey/RelayQuickBar";
import { ProviderList } from "@/components/providers/ProviderList";
import { SwitchModePanel } from "@/components/providers/mode/SwitchModePanel";

export interface ProvidersWorkspaceProps {
  activeApp: AppId;
  modeAppId: AppIdWith<"routeMode"> | null;
  connectionStatusSlot: HTMLDivElement | null;
  providers: Record<string, Provider>;
  currentProviderId: string;
  isLoading: boolean;
  isProvidersError: boolean;
  providersError: unknown;
  onRetry: () => void;
  scrollRef: RefObject<HTMLDivElement>;
  onSwitch: (provider: Provider) => Promise<void> | void;
  onEnablePiProvider: (
    provider: Provider,
    app: AppIdWith<"piFamily">,
  ) => Promise<void>;
  onAddNativeProvider: (
    provider: Provider,
    app: "kimi" | "copilot" | "qoder",
  ) => Promise<void>;
  onOpenRoutingSettings: () => void;
  trayNeedsRoute: {
    app: AppId;
    providerId: string;
    nonce: number;
  } | null;
  onNeedsRouteHandled: () => void;
  requestedModeView?: {
    app: AppId;
    view: AppMode;
    nonce: number;
  } | null;
  onRequestedModeViewHandled?: () => void;
  onViewChange: (app: AppId, view: AppMode) => void;
  startupFailure: StartupAttachFailure | undefined;
  onDismissStartupFailure: () => void;
  onEdit: (provider: Provider) => void;
  onDelete: (provider: Provider) => void;
  onRemoveFromConfig?: (provider: Provider) => void;
  onDuplicate: (provider: Provider) => void;
  onConfigureUsage: (provider: Provider) => void;
  onOpenWebsite: (url: string) => void;
  onOpenTerminal?: (provider: Provider) => void;
  onCreate: () => void;
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
  onDisableOmo?: () => void;
  onDisableOmoSlim?: () => void;
  onSetAsDefault?: (provider: Provider, modelId?: string) => void;
}

/**
 * 供应商管理工作区（含中转站切换条、路由模式面板与供应商列表）：
 * LuchiKey 外壳默认停在首页，拆成懒加载分包避免首屏打包 @dnd-kit、RelayQuickBar 与整套列表组件。
 */
export function ProvidersWorkspace({
  activeApp,
  modeAppId,
  connectionStatusSlot,
  providers,
  currentProviderId,
  isLoading,
  isProvidersError,
  providersError,
  onRetry,
  scrollRef,
  onSwitch,
  onEnablePiProvider,
  onAddNativeProvider,
  onOpenRoutingSettings,
  trayNeedsRoute,
  onNeedsRouteHandled,
  requestedModeView,
  onRequestedModeViewHandled,
  onViewChange,
  startupFailure,
  onDismissStartupFailure,
  onEdit,
  onDelete,
  onRemoveFromConfig,
  onDuplicate,
  onConfigureUsage,
  onOpenWebsite,
  onOpenTerminal,
  onCreate,
  searchOpen,
  onSearchOpenChange,
  onDisableOmo,
  onDisableOmoSlim,
  onSetAsDefault,
}: ProvidersWorkspaceProps) {
  const listCallbacks = {
    onEdit,
    onDelete,
    onDuplicate,
    onConfigureUsage,
    onOpenWebsite,
    onOpenTerminal,
    onCreate,
    searchOpen,
    onSearchOpenChange,
  };

  return (
    <>
      {/* LuchiKey 版：中转站 / 官方账号的一键切换条 */}
      {isRelayApp(activeApp) && (
        <RelayQuickBar
          appId={activeApp}
          providers={providers}
          currentProviderId={currentProviderId}
          onSwitch={onSwitch}
        />
      )}
      {modeAppId ? (
        <SwitchModePanel
          key={modeAppId}
          app={modeAppId}
          statusSlot={connectionStatusSlot}
          providers={providers}
          currentProviderId={currentProviderId}
          isLoading={isLoading}
          isError={isProvidersError}
          error={providersError}
          onRetry={onRetry}
          scrollRef={scrollRef}
          onSwitch={onSwitch}
          onOpenRoutingSettings={onOpenRoutingSettings}
          needsRouteRequest={
            trayNeedsRoute?.app === modeAppId ? trayNeedsRoute : undefined
          }
          onNeedsRouteHandled={onNeedsRouteHandled}
          requestedView={
            requestedModeView?.app === modeAppId ? requestedModeView : undefined
          }
          onRequestedViewHandled={onRequestedModeViewHandled}
          onViewChange={onViewChange}
          startupFailure={startupFailure}
          onDismissStartupFailure={onDismissStartupFailure}
          {...listCallbacks}
        />
      ) : (
        <div
          ref={scrollRef}
          id="main-content"
          className="min-h-0 flex-1 overflow-y-auto scroll-stable overflow-x-hidden px-6 pb-12 pt-4"
        >
          <div className="space-y-4">
            <ProviderList
              {...listCallbacks}
              providers={providers}
              currentProviderId={currentProviderId}
              appId={activeApp}
              isLoading={isLoading}
              isError={isProvidersError}
              error={providersError}
              onRetry={onRetry}
              onSwitch={(provider) =>
                void (appHas(activeApp, "piFamily")
                  ? onEnablePiProvider(provider, activeApp)
                  : activeApp === "kimi" ||
                      activeApp === "copilot" ||
                      activeApp === "qoder"
                    ? onAddNativeProvider(provider, activeApp)
                    : onSwitch(provider))
              }
              onRemoveFromConfig={onRemoveFromConfig}
              onDisableOmo={onDisableOmo}
              onDisableOmoSlim={onDisableOmoSlim}
              onSetAsDefault={onSetAsDefault}
            />
          </div>
        </div>
      )}
    </>
  );
}
