import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, SlidersHorizontal } from "lucide-react";
import { AppGlyph, APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { Button } from "@/components/ui/button";
import { useProvidersQuery } from "@/lib/query";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { RelayAppId } from "@/config/edition";
import {
  currentRelayModel,
  findRelayProvider,
  relayModeOf,
} from "@/lib/luchikey/relay";
import {
  isKnownKeyStatus,
  keyStatusTone,
  relayProviderKey,
} from "@/lib/luchikey/keyTools";
import { useRelaySwitch } from "../useRelayActions";

interface ToolCardProps {
  appId: RelayAppId;
  /** 登录了才有：用来认出工具正在用的是账号里的哪把 Key */
  accountKeys: RelayApiKey[] | undefined;
  /** 不给时不显示「高级设置」 */
  onOpenToolPage?: (appId: RelayAppId) => void;
  /** 还没配置中转站时的「配置中转站」 */
  onSetUp: (appId: RelayAppId) => void;
  /** 正在用的 Key 有问题时的「去处理」 */
  onFixKey: () => void;
}

/** 首页「我的工具」的一张卡：现在用中转站还是官方、用的哪把 Key、一键切换。 */
export function ToolCard({
  appId,
  accountKeys,
  onOpenToolPage,
  onSetUp,
  onFixKey,
}: ToolCardProps) {
  const { t } = useTranslation();
  const switchMode = useRelaySwitch();
  const [busy, setBusy] = useState<"relay" | "official" | null>(null);
  const { data, isLoading } = useProvidersQuery(appId);
  const providers = data?.providers ?? {};
  const mode = relayModeOf(appId, providers, data?.currentProviderId);
  const relayProvider = findRelayProvider(appId, providers);
  const configuredKey = relayProvider
    ? relayProviderKey(appId, relayProvider.settingsConfig)
    : undefined;
  const accountKey =
    configuredKey && accountKeys
      ? accountKeys.find((key) => key.key === configuredKey)
      : undefined;
  const model = relayProvider
    ? currentRelayModel(appId, relayProvider.settingsConfig)
    : undefined;

  const modeLabel =
    mode === "relay"
      ? t("luchikey.tools.relay")
      : mode === "official"
        ? t("luchikey.tools.official")
        : mode === "other"
          ? t("luchikey.tools.other")
          : t("luchikey.tools.none");
  const modeTone =
    mode === "relay" ? "cyan" : mode === "official" ? "info" : "off";

  const handleSwitch = async (target: "relay" | "official") => {
    if (busy || mode === target) return;
    if (target === "relay" && !relayProvider) {
      onSetUp(appId);
      return;
    }
    setBusy(target);
    try {
      await switchMode(appId, target);
    } finally {
      setBusy(null);
    }
  };

  const keyProblem =
    mode === "relay" && accountKey && accountKey.status !== "active"
      ? isKnownKeyStatus(accountKey.status)
        ? t(`luchikey.keys.status.${accountKey.status}`)
        : t("luchikey.keys.status.unknown", { status: accountKey.status })
      : null;

  return (
    <article
      className="lk-card flex min-w-0 flex-col gap-3 p-5"
      data-testid={`lk-tool-card-${appId}`}
      data-mode={mode}
    >
      <div className="flex items-center gap-3">
        <span className="lk-tile flex h-10 w-10 shrink-0 items-center justify-center">
          <AppGlyph app={appId} size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-strong font-semibold text-fg-1">
            {APP_DISPLAY_NAME[appId]}
          </div>
          <span className="lk-pill mt-0.5" data-tone={modeTone}>
            {modeLabel}
          </span>
        </div>
        {onOpenToolPage && (
          <button
            type="button"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-fg-3 hover:bg-subtle hover:text-fg-1"
            aria-label={t("luchikey.tools.advanced")}
            title={t("luchikey.tools.advanced")}
            onClick={() => onOpenToolPage(appId)}
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="min-h-[36px] space-y-0.5 text-caption text-fg-3">
        {mode === "relay" && accountKey && (
          <div className="truncate">
            {t("luchikey.tools.keyName", { name: accountKey.name })}
          </div>
        )}
        {mode === "relay" && accountKeys && configuredKey && !accountKey && (
          <div className="truncate text-[var(--lk-warn-fg)]">
            {t("luchikey.tools.keyNotYours")}
          </div>
        )}
        {model && (
          <div className="truncate">{t("luchikey.tools.model", { model })}</div>
        )}
        {keyProblem && (
          <div className="flex items-center gap-2">
            <span
              className="lk-pill"
              data-tone={keyStatusTone(accountKey?.status ?? "")}
            >
              {t("luchikey.tools.keyProblem", { status: keyProblem })}
            </span>
            <button
              type="button"
              className="text-action-text hover:underline"
              onClick={onFixKey}
            >
              {t("luchikey.tools.fixKey")}
            </button>
          </div>
        )}
      </div>

      <div className="mt-auto flex items-center justify-between gap-2">
        <div
          className="lk-segmented"
          role="group"
          aria-label={APP_DISPLAY_NAME[appId]}
        >
          {(["relay", "official"] as const).map((target) => (
            <button
              key={target}
              type="button"
              aria-pressed={mode === target}
              disabled={isLoading || busy !== null}
              onClick={() => void handleSwitch(target)}
            >
              {busy === target ? (
                <Loader2 className="inline h-3 w-3 animate-spin" />
              ) : target === "relay" ? (
                t("luchikey.tools.relay")
              ) : (
                t("luchikey.tools.official")
              )}
            </button>
          ))}
        </div>
        {relayProvider ? null : (
          <Button size="sm" variant="outline" onClick={() => onSetUp(appId)}>
            {t("luchikey.tools.setUp")}
          </Button>
        )}
      </div>
    </article>
  );
}
