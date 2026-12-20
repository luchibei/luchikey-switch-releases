import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Link2, Unlink } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import { useMountedRef } from "@/hooks/useMountedRef";
import {
  identityBindingApi,
  type Profile,
  type ThirdPartyProvider,
} from "@/lib/api/relayProfile";
import { settingsApi } from "@/lib/api/settings";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys, useGatewaySettings } from "../account/queries";
import { WarnNote } from "./notify/NoteParts";
import { AccountRow } from "./parts";

const ALL_PROVIDERS: readonly ThirdPartyProvider[] = [
  "google",
  "github",
  "oidc",
  "linuxdo",
  "wechat",
  "dingtalk",
];

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * 「登录与安全」里的第三方账号绑定管理卡：
 * 查看 Google / GitHub / OIDC / LinuxDo / 微信 / 钉钉 绑定状态、发起绑定（打开返回授权 URL）
 * 与解绑（二次确认），并按 publicSettings / 网关能力优雅降级。
 */
export function ThirdPartyBindingsRow({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const settings = useGatewaySettings().data;
  const [busyProvider, setBusyProvider] = useState<ThirdPartyProvider | null>(
    null,
  );
  const [confirmUnbind, setConfirmUnbind] = useState<ThirdPartyProvider | null>(
    null,
  );
  const inFlightRef = useRef(false);
  const mountedRef = useMountedRef();
  const awaitingReturnRef = useRef(false);

  useEffect(() => {
    const onFocus = () => {
      if (!awaitingReturnRef.current) return;
      awaitingReturnRef.current = false;
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.profile });
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [queryClient]);

  const enabledSet = new Set<ThirdPartyProvider>();
  if (settings?.googleOAuthEnabled) enabledSet.add("google");
  if (settings?.githubOAuthEnabled) enabledSet.add("github");
  for (const p of settings?.otherOAuthProviders ?? []) {
    enabledSet.add(p);
  }

  const boundCount = ALL_PROVIDERS.filter(
    (p) => profile.thirdParty[p] === true,
  ).length;
  const visible = ALL_PROVIDERS.filter(
    (p) => enabledSet.has(p) || profile.thirdParty[p] === true,
  );

  if (visible.length === 0) return null;

  const providerLabel = (provider: ThirdPartyProvider): string => {
    if (provider === "oidc" && settings?.oidcProviderName) {
      return settings.oidcProviderName;
    }
    return t(`luchikey.profile.providers.${provider}`);
  };

  const cannotUnbindLast = !profile.emailBound && boundCount <= 1;

  const startBind = async (provider: ThirdPartyProvider) => {
    if (inFlightRef.current || busyProvider) return;
    inFlightRef.current = true;
    setBusyProvider(provider);
    const target = captureProfileTarget(queryClient);
    const label = providerLabel(provider);
    try {
      const result = await identityBindingApi.start(provider);
      if (!isSameSessionTarget(queryClient, target)) return;
      if (!result.authUrl || !isSafeHttpUrl(result.authUrl)) {
        toast.error(t("luchikey.profile.bindings.bindInvalidUrl"));
        return;
      }
      awaitingReturnRef.current = true;
      await settingsApi.openExternal(result.authUrl);
      if (!isSameSessionTarget(queryClient, target)) {
        awaitingReturnRef.current = false;
        return;
      }
      toast.info(
        t("luchikey.profile.bindings.bindOpened", { provider: label }),
      );
    } catch (error) {
      awaitingReturnRef.current = false;
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.error(
        t("luchikey.profile.bindings.bindFailed", {
          provider: label,
          reason: relayErrorMessage(t, error),
        }),
      );
      reportError(error);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setBusyProvider(null);
    }
  };

  const runUnbind = async (provider: ThirdPartyProvider) => {
    if (inFlightRef.current || busyProvider) return;
    inFlightRef.current = true;
    setBusyProvider(provider);
    const target = captureProfileTarget(queryClient);
    const label = providerLabel(provider);
    try {
      await identityBindingApi.unbind(provider);
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.success(
        t("luchikey.profile.bindings.unbindSuccess", { provider: label }),
      );
      await queryClient.invalidateQueries({ queryKey: relayQueryKeys.profile });
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.error(
        t("luchikey.profile.bindings.unbindFailed", {
          provider: label,
          reason: relayErrorMessage(t, error),
        }),
      );
      reportError(error);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setBusyProvider(null);
    }
  };

  return (
    <>
      <AccountRow
        icon={Link2}
        tone="blue"
        title={t("luchikey.profile.bindings.title")}
        hint={t("luchikey.profile.bindings.hint")}
      >
        <div
          className="flex flex-col gap-2"
          data-testid="lk-third-party-bindings"
        >
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {visible.map((provider) => {
              const bound = profile.thirdParty[provider] === true;
              const label = providerLabel(provider);
              const busy = busyProvider === provider;
              return (
                <li
                  key={provider}
                  className="lk-panel flex flex-wrap items-center justify-between gap-2 rounded-[14px] px-3.5 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[13px] font-semibold text-[var(--lk-ink-1)]">
                      {label}
                    </span>
                    <StatusPill tone={bound ? "ok" : "off"} size="sm">
                      {bound
                        ? t("luchikey.profile.bindings.bound")
                        : t("luchikey.profile.bindings.unbound")}
                    </StatusPill>
                  </div>
                  {bound ? (
                    <PillButton
                      size="sm"
                      variant="muted"
                      icon={Unlink}
                      loading={busy}
                      disabled={busyProvider !== null || cannotUnbindLast}
                      title={
                        cannotUnbindLast
                          ? t("luchikey.profile.bindings.lastMethodNote")
                          : undefined
                      }
                      onClick={() => setConfirmUnbind(provider)}
                    >
                      {t("luchikey.profile.bindings.unbind")}
                    </PillButton>
                  ) : (
                    enabledSet.has(provider) && (
                      <PillButton
                        size="sm"
                        variant="outline"
                        trailingIcon={ArrowUpRight}
                        loading={busy}
                        disabled={busyProvider !== null}
                        onClick={() => void startBind(provider)}
                      >
                        {t("luchikey.profile.bindings.bind")}
                      </PillButton>
                    )
                  )}
                </li>
              );
            })}
          </ul>
          {cannotUnbindLast && boundCount > 0 && (
            <WarnNote>{t("luchikey.profile.bindings.lastMethodNote")}</WarnNote>
          )}
        </div>
      </AccountRow>
      <ConfirmDialog
        isOpen={confirmUnbind !== null}
        title={
          confirmUnbind
            ? t("luchikey.profile.bindings.unbindTitle", {
                provider: providerLabel(confirmUnbind),
              })
            : ""
        }
        message={
          confirmUnbind
            ? t("luchikey.profile.bindings.unbindMessage", {
                provider: providerLabel(confirmUnbind),
              })
            : ""
        }
        confirmText={t("luchikey.profile.bindings.unbindConfirm")}
        cancelText={t("common.cancel")}
        variant="destructive"
        onConfirm={() => {
          const target = confirmUnbind;
          setConfirmUnbind(null);
          if (target) void runUnbind(target);
        }}
        onCancel={() => setConfirmUnbind(null)}
      />
    </>
  );
}
