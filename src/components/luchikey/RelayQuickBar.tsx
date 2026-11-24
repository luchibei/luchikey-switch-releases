import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { AppWindow, ChevronDown, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { providersApi } from "@/lib/api";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { Provider } from "@/types";
import { RELAY_APPS, type RelayAppId } from "@/config/edition";
import {
  findOfficialProvider,
  findRelayProvider,
  formatAppList,
  relayModeOf,
  switchRelayMode,
  type RelayAppResult,
  type RelayMode,
} from "@/lib/luchikey/relay";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { RelaySetupDialog } from "./RelaySetupDialog";
import { useOpenRelayConsole } from "./useOpenRelayConsole";

interface RelayQuickBarProps {
  appId: RelayAppId;
  providers: Record<string, Provider>;
  currentProviderId: string | null | undefined;
  /** 页面自己的切换动作（带它那套提示和路由判断），切当前工具时用它 */
  onSwitch: (provider: Provider) => Promise<void> | void;
}

const appNames = (apps: readonly RelayAppId[], language: string | undefined) =>
  formatAppList(
    apps.map((app) => APP_DISPLAY_NAME[app]),
    language,
  );

/** 这台机器上已经提示过「中转站上聊过的 Codex 会话在官方可能续不了」（只提示一次）。 */
const CODEX_OFFICIAL_HINT_KEY = "luchikey:codexOfficialHintShown";

/**
 * 第一次把 Codex 切到官方时提示一次：在中转站上聊过的会话，官方解不开其中的加密推理内容，
 * 在官方继续可能报错（见 luchikey/README.md「跨中转站和官方续聊」）。
 */
export function showCodexOfficialHintOnce(t: (key: string) => string) {
  try {
    if (localStorage.getItem(CODEX_OFFICIAL_HINT_KEY) === "1") return;
    localStorage.setItem(CODEX_OFFICIAL_HINT_KEY, "1");
  } catch {
    // 存不了就每次都提示，不影响切换
  }
  toast.info(t("luchikey.switch.codexOfficialHint"), {
    duration: 15000,
    closeButton: true,
  });
}

/** 现在用的是不是这张卡；读不到按「不是」算。 */
async function isCurrentProvider(
  appId: RelayAppId,
  providerId: string,
): Promise<boolean> {
  try {
    return (await providersApi.getCurrent(appId)) === providerId;
  } catch (error) {
    console.error("[luchikey] Failed to read the current provider", error);
    return false;
  }
}

const STATUS_TONE: Record<RelayMode, string> = {
  relay: "bg-direct-soft text-direct-text",
  official: "bg-subtle text-fg-1",
  other: "bg-subtle text-fg-2",
  none: "bg-subtle text-fg-3",
};

/**
 * 工具页面顶部的切换条：当前用的是中转站还是官方账号，一键切到另一边；
 * 还没配置中转站时，主按钮是「配置中转站」。
 */
export function RelayQuickBar({
  appId,
  providers,
  currentProviderId,
  onSwitch,
}: RelayQuickBarProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [setupOpen, setSetupOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const openConsole = useOpenRelayConsole();

  const mode = relayModeOf(appId, providers, currentProviderId);
  const relayProvider = findRelayProvider(appId, providers);
  const officialProvider = findOfficialProvider(appId, providers);
  const currentName = currentProviderId
    ? providers[currentProviderId]?.name
    : undefined;

  const statusText =
    mode === "relay"
      ? t("luchikey.bar.statusRelay")
      : mode === "official"
        ? t("luchikey.bar.statusOfficial")
        : mode === "other"
          ? t("luchikey.bar.statusOther", { name: currentName ?? "" })
          : t("luchikey.bar.statusNone");

  const refresh = async (apps: readonly RelayAppId[]) => {
    await Promise.all(
      apps.map((app) =>
        queryClient.invalidateQueries({ queryKey: ["providers", app] }),
      ),
    );
    try {
      await providersApi.updateTrayMenu();
    } catch (error) {
      console.error("[luchikey] Failed to update tray menu", error);
    }
  };

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const switchToRelay = () =>
    run(async () => {
      if (!relayProvider) {
        setSetupOpen(true);
        return;
      }
      await onSwitch(relayProvider);
    });

  const switchToOfficial = () =>
    run(async () => {
      let nowOfficial: boolean;
      if (officialProvider) {
        await onSwitch(officialProvider);
        // 页面的切换动作被拦下（比如路由模式下不能切官方）或失败时不抛错：照切完的实际情况判断
        nowOfficial =
          appId === "codex" &&
          (await isCurrentProvider(appId, officialProvider.id));
      } else {
        // 官方卡被删掉了：补一张再切
        const result = await switchRelayMode(appId, "official");
        await refresh([appId]);
        reportResults("official", [result]);
        nowOfficial = result.ok;
      }
      if (appId === "codex" && nowOfficial) showCodexOfficialHintOnce(t);
    });

  const reportResults = (
    target: "relay" | "official",
    results: readonly RelayAppResult[],
  ) => {
    const notConfigured = results.filter(
      (result) => !result.ok && result.error === "relay_not_configured",
    );
    const failed = results.filter(
      (result) => !result.ok && result.error !== "relay_not_configured",
    );
    const switched = results.filter((result) => result.ok && !result.unchanged);
    const unchanged = results.filter((result) => result.ok && result.unchanged);

    for (const result of failed) {
      toast.error(
        t("luchikey.switch.failed", {
          app: APP_DISPLAY_NAME[result.appId],
          error: result.error ?? t("common.unknown"),
        }),
        { duration: 8000, closeButton: true },
      );
    }
    if (switched.length > 0) {
      const apps = appNames(
        switched.map((result) => result.appId),
        i18n.language,
      );
      toast.success(
        target === "relay"
          ? t("luchikey.switch.toRelay", { apps })
          : t("luchikey.switch.toOfficial", { apps }),
        {
          description: t("luchikey.switch.restartHint"),
          duration: 6000,
          closeButton: true,
        },
      );
    } else if (unchanged.length > 0 && failed.length === 0) {
      const apps = appNames(
        unchanged.map((result) => result.appId),
        i18n.language,
      );
      toast.info(
        target === "relay"
          ? t("luchikey.switch.alreadyRelay", { apps })
          : t("luchikey.switch.alreadyOfficial", { apps }),
      );
    }
    // 一个都没配置过：直接打开配置
    if (
      target === "relay" &&
      notConfigured.length === results.length &&
      results.length > 0
    ) {
      toast.info(t("luchikey.switch.noRelay"));
      setSetupOpen(true);
    }
  };

  const switchAll = (target: "relay" | "official") =>
    run(async () => {
      const results: RelayAppResult[] = [];
      for (const app of RELAY_APPS) {
        results.push(await switchRelayMode(app, target));
      }
      await refresh(RELAY_APPS);
      reportResults(target, results);
      const codexSwitched = results.some(
        (result) => result.appId === "codex" && result.ok && !result.unchanged,
      );
      if (target === "official" && codexSwitched) showCodexOfficialHintOnce(t);
    });

  return (
    <>
      <section
        aria-label={t("luchikey.bar.title")}
        data-testid="relay-quick-bar"
        className="mx-6 mt-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-panel border border-border bg-surface px-3 py-2"
      >
        <img
          src={luchikeyLogo}
          alt=""
          className="h-6 w-6 shrink-0 rounded-md"
          draggable={false}
        />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-strong text-fg-1">
            {t("luchikey.bar.title")}
          </span>
          <span
            data-testid="relay-mode"
            data-mode={mode}
            className={cn(
              "max-w-[16rem] truncate rounded-full px-2 py-0.5 text-badge",
              STATUS_TONE[mode],
            )}
          >
            {statusText}
          </span>
          <span className="hidden text-caption text-fg-3 lg:inline">
            {t("luchikey.bar.sessionsHint")}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {mode !== "relay" && (
            <Button
              variant="solid"
              size="compact"
              disabled={busy}
              onClick={() => void switchToRelay()}
            >
              {relayProvider
                ? t("luchikey.bar.switchToRelay")
                : t("luchikey.bar.setup")}
            </Button>
          )}
          {mode !== "official" && (
            <Button
              variant="neutral"
              size="compact"
              disabled={busy}
              onClick={() => void switchToOfficial()}
            >
              {t("luchikey.bar.switchToOfficial")}
            </Button>
          )}
          {relayProvider && (
            <Button
              variant="quiet"
              size="compact"
              disabled={busy}
              onClick={() => setSetupOpen(true)}
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden />
              {t("luchikey.bar.changeKey")}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="quiet" size="compact" disabled={busy}>
                {t("luchikey.bar.more")}
                <ChevronDown className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void switchAll("relay")}>
                {t("luchikey.bar.allToRelay")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void switchAll("official")}>
                {t("luchikey.bar.allToOfficial")}
              </DropdownMenuItem>
              {/* LuchiKey 版：控制台在应用自己的窗口里打开 */}
              <DropdownMenuItem onSelect={() => void openConsole("dashboard")}>
                {t("luchikey.bar.console")}
                <AppWindow className="ml-auto h-3.5 w-3.5" aria-hidden />
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </section>

      <RelaySetupDialog
        open={setupOpen}
        onOpenChange={setSetupOpen}
        initialApp={appId}
      />
    </>
  );
}
