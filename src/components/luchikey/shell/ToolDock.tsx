import { useId } from "react";
import { useTranslation } from "react-i18next";
import { LayoutGrid, Monitor, ShieldCheck } from "lucide-react";
import { ToolGlyph } from "@/components/luchikey/kit";
import { APP_DISPLAY_NAME, AppGlyph } from "@/components/shell/AppGlyph";
import { orderAppIds } from "@/config/appConfig";
import { isRelayApp } from "@/config/edition";
import { useSidebarStatus, type AppNavStatus } from "@/hooks/useSidebarStatus";
import type { AppId } from "@/lib/api";
import type { GlobalPage, View } from "@/lib/navigation";
import { isAppPage } from "@/lib/navigation";
import { preloadRoute } from "@/lib/routePreload";
import { useSettingsQuery } from "@/lib/query";
import { cn } from "@/lib/utils";
import type { VisibleApps } from "@/types";
import { DockButton, type DockMarker } from "./DockButton";
import { useShellRail } from "./rail";

/** 圆钮里的工具标志、其余图标的边长（照效果图）；图标轨里的圆钮小一号（32px） */
const GLYPH_SIZE = 22;
const APP_ICON_SIZE = 20;
const RAIL_GLYPH_SIZE = 17;
const RAIL_APP_ICON_SIZE = 16;

/** 圆钮下面写不下全名的工具用短名（品牌名不翻译）；没列的用全名，放不下截断 */
const SHORT_NAME: Partial<Record<AppId, string>> = {
  claude: "Claude",
  "claude-desktop": "Desktop",
  codex: "Codex",
  gemini: "Gemini",
  grokbuild: "Grok",
  mcode: "MiniMax",
  kimi: "Kimi",
  dsh: "DeepSeek",
  copilot: "Copilot",
  qoder: "Qoder",
  stepcode: "Step",
};

/**
 * 要列的工具：「更多工具」里打开显示的，按用户排的顺序，中转站支持的三个排前面。
 * 设置还没读到时只列中转站的三个（本版本的默认），免得启动时先闪出全部工具再收起。
 */
export function dockApps(
  appOrder: readonly string[] | undefined,
  visibleApps: VisibleApps,
  settingsLoaded: boolean,
): AppId[] {
  const shown = orderAppIds(appOrder).filter(
    (app) => visibleApps[app] && (settingsLoaded || isRelayApp(app)),
  );
  return [
    ...shown.filter((app) => isRelayApp(app)),
    ...shown.filter((app) => !isRelayApp(app)),
  ];
}

function statusMarker(status: AppNavStatus): DockMarker | undefined {
  if (status.alert) return "alert";
  if (status.mode === "stack") return "stack";
  if (status.mode === "route") return "route";
  return undefined;
}

interface ToolDockProps {
  view: View;
  activeApp: AppId;
  visibleApps: VisibleApps;
  onSelectApp: (app: AppId) => void;
  onSelectPage: (page: GlobalPage) => void;
  /** 打开了「启动时检查应用更新」并且查到了新版本 */
  appsUpdateAvailable: boolean;
}

/** 「接入工具」：显示着的工具一排圆钮（超过五个换行），后面是官方账号、更多工具。 */
export function ToolDock({
  view,
  activeApp,
  visibleApps,
  onSelectApp,
  onSelectPage,
  appsUpdateAvailable,
}: ToolDockProps) {
  const { t } = useTranslation();
  const labelId = useId();
  const rail = useShellRail();
  const { appStatus, authNeedsAttention } = useSidebarStatus({
    includeUsage: false,
  });
  const { data: settings } = useSettingsQuery();
  const apps = dockApps(
    settings?.appOrder,
    visibleApps,
    settings !== undefined,
  );
  const onAppPage = isAppPage(view);
  const glyphSize = rail ? RAIL_GLYPH_SIZE : GLYPH_SIZE;
  const appIconSize = rail ? RAIL_APP_ICON_SIZE : APP_ICON_SIZE;

  const statusHint = (status: AppNavStatus): string | undefined => {
    if (status.alert) return t("nav.needsAttention");
    if (status.mode === "stack") return t("nav.mode.stack");
    if (status.mode === "route") return t("nav.mode.route");
    return undefined;
  };

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="mt-[var(--lk-pane-gap-tools)] shrink-0"
    >
      <div
        id={labelId}
        className={
          rail
            ? "sr-only"
            : "ps-2 text-[12px] font-bold leading-4 tracking-[0.04em] text-[var(--lk-ink-3)]"
        }
      >
        {t("luchikey.nav.toolsGroup")}
      </div>
      <div
        className={cn(
          "grid",
          // 图标轨：两列小圆钮（和上面的快捷操作对齐），矮窗口里也放得下
          rail
            ? "grid-cols-2 justify-items-center gap-x-2 gap-y-1.5"
            : "mt-[var(--lk-pane-gap-dock)] grid-cols-3 gap-y-2 px-0.5",
        )}
      >
        {apps.map((app) => {
          const status = appStatus(app);
          return (
            <div
              key={app}
              className="w-full min-w-0"
              onMouseEnter={() => preloadRoute("providers")}
              onFocus={() => preloadRoute("providers")}
            >
              <DockButton
                label={APP_DISPLAY_NAME[app]}
                shortLabel={SHORT_NAME[app] ?? APP_DISPLAY_NAME[app]}
                kind="app"
                relayApp={isRelayApp(app) ? app : undefined}
                current={onAppPage && activeApp === app}
                marker={statusMarker(status)}
                hint={statusHint(status)}
                onClick={() => onSelectApp(app)}
              >
                {isRelayApp(app) ? (
                  app === "claude-desktop" ? (
                    <>
                      <ToolGlyph app={app} size={glyphSize} />
                      <span
                        aria-hidden="true"
                        className={cn(
                          "absolute -bottom-0.5 -end-0.5 inline-flex items-center justify-center rounded-full bg-[var(--lk-mark-surface)] text-[var(--lk-mark-claude)] ring-1 ring-[var(--lk-mark-ring,var(--lk-line))]",
                          rail ? "h-3 w-3" : "h-3.5 w-3.5",
                        )}
                      >
                        <Monitor
                          aria-hidden="true"
                          className={rail ? "h-2 w-2" : "h-2.5 w-2.5"}
                          strokeWidth={2.25}
                        />
                      </span>
                    </>
                  ) : (
                    <ToolGlyph app={app} size={glyphSize} />
                  )
                ) : (
                  <AppGlyph
                    app={app}
                    size={appIconSize}
                    badgeClassName="bg-[var(--lk-mark-surface)]"
                  />
                )}
              </DockButton>
            </div>
          );
        })}
        <div
          className="w-full min-w-0"
          onMouseEnter={() => preloadRoute("auth")}
          onFocus={() => preloadRoute("auth")}
        >
          <DockButton
            label={t("luchikey.nav.officialAccounts")}
            shortLabel={t("luchikey.nav.dockOfficial")}
            kind="auth"
            current={view === "auth"}
            marker={authNeedsAttention ? "alert" : undefined}
            hint={authNeedsAttention ? t("nav.authNeedsReauth") : undefined}
            onClick={() => onSelectPage("auth")}
          >
            <ShieldCheck
              aria-hidden="true"
              className={cn("lk-icon", rail ? "h-4 w-4" : "h-5 w-5")}
            />
          </DockButton>
        </div>
        <div
          className="w-full min-w-0"
          onMouseEnter={() => preloadRoute("apps")}
          onFocus={() => preloadRoute("apps")}
        >
          <DockButton
            label={t("luchikey.nav.moreTools")}
            shortLabel={t("luchikey.nav.dockMore")}
            kind="apps"
            current={view === "apps"}
            marker={appsUpdateAvailable ? "update" : undefined}
            hint={appsUpdateAvailable ? t("nav.appsHasUpdate") : undefined}
            onClick={() => onSelectPage("apps")}
          >
            <LayoutGrid
              aria-hidden="true"
              className={cn(
                "lk-icon",
                rail ? "h-[15px] w-[15px]" : "h-[18px] w-[18px]",
              )}
            />
          </DockButton>
        </div>
      </div>
    </div>
  );
}
