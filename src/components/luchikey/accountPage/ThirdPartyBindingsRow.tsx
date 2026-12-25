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
import { openRelayConsole } from "@/lib/luchikey/console";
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

/** 线上网关 `StartIdentityBinding` 支持绑定发起的第三方登录方式（不含 google / github） */
const BINDABLE_PROVIDERS: ReadonlySet<ThirdPartyProvider> = new Set([
  "linuxdo",
  "oidc",
  "wechat",
  "qq",
  "dingtalk",
]);

const ALL_PROVIDERS: readonly ThirdPartyProvider[] = [
  "linuxdo",
  "oidc",
  "wechat",
  "qq",
  "dingtalk",
  "google",
  "github",
];

/**
 * 「登录与安全」里的第三方账号绑定管理卡：
 * - 展示线上网关支持绑定的第三方方式（LinuxDo / OIDC / 微信 / QQ / 钉钉）以及已绑定的存量方式（含 Google / GitHub）；
 * - 绑定流程需浏览器携带 Web 会话 / bind cookie，通过打开控制台个人设置页 `/profile` 完成并在返回窗口时刷新资料；
 * - 解绑会在网关吊销所有会话令牌（`RevokeAllUserTokens`），二次确认明确提示并在成功后安全退出至登录页。
 */
export function ThirdPartyBindingsRow({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { status, endSession, signOut, reportError } = useRelayAccount();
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

  const enabledBindableSet = new Set<ThirdPartyProvider>();
  if (settings?.qqOAuthEnabled) enabledBindableSet.add("qq");
  for (const p of settings?.otherOAuthProviders ?? []) {
    if (BINDABLE_PROVIDERS.has(p)) {
      enabledBindableSet.add(p);
    }
  }

  const boundCount = ALL_PROVIDERS.filter(
    (p) => profile.thirdParty[p] === true,
  ).length;
  const visible = ALL_PROVIDERS.filter(
    (p) => enabledBindableSet.has(p) || profile.thirdParty[p] === true,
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
    if (
      inFlightRef.current ||
      busyProvider ||
      !BINDABLE_PROVIDERS.has(provider)
    )
      return;
    inFlightRef.current = true;
    setBusyProvider(provider);
    const target = captureProfileTarget(queryClient);
    const label = providerLabel(provider);
    try {
      awaitingReturnRef.current = true;
      const result = await openRelayConsole(
        "profile",
        t("luchikey.account.windowTitle"),
        status?.effectiveOrigin ?? status?.host,
      );
      if (!isSameSessionTarget(queryClient, target)) {
        awaitingReturnRef.current = false;
        return;
      }
      if (result === "failed") {
        awaitingReturnRef.current = false;
        toast.error(t("luchikey.account.openFailed"));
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
      const result = await identityBindingApi.unbind(provider);
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.success(
        t("luchikey.profile.bindings.unbindSuccess", { provider: label }),
      );
      if (result.signedOut === true) {
        // 网关解绑成功后会调用 RevokeAllUserTokens 吊销当前全部会话，避免继续用失效令牌触发 401
        const noticeEmail = profile.emailBound ? profile.email : "";
        if (typeof endSession === "function") {
          await endSession({
            kind: "signedOutEverywhere",
            email: noticeEmail,
          });
        } else if (typeof signOut === "function") {
          await signOut();
        }
      } else {
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.profile,
        });
      }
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
              const canBind =
                BINDABLE_PROVIDERS.has(provider) &&
                enabledBindableSet.has(provider);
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
                    canBind && (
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
        pending={busyProvider !== null}
        onConfirm={async () => {
          const target = confirmUnbind;
          if (!target) return;
          await runUnbind(target);
          if (mountedRef.current) setConfirmUnbind(null);
        }}
        onCancel={() => {
          if (busyProvider === null) setConfirmUnbind(null);
        }}
      />
    </>
  );
}
