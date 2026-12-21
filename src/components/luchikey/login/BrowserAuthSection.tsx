import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  ExternalLink,
  Fingerprint,
  Globe,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { isRelayError, type RelayAccountStatus } from "@/lib/api/relayAccount";
import {
  browserAuthApi,
  type BrowserAuthMode,
} from "@/lib/api/relayAuthPublic";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useGatewaySettings } from "../account/queries";
import { FormAlert } from "./FormAlert";

export type BrowserAuthContext = "login" | "register" | "forgot";

export type BrowserAuthSettings = Partial<
  Pick<
    GatewaySettings,
    | "googleOAuthEnabled"
    | "githubOAuthEnabled"
    | "qqOAuthEnabled"
    | "otherOAuthProviders"
    | "oidcProviderName"
    | "passkeyEnabled"
    | "externalCaptcha"
  >
>;

interface BrowserAuthSectionProps {
  context: BrowserAuthContext;
  /** 父表单已持有公开设置时直接透传，避免独立表单强依赖 QueryClientProvider */
  settings?: BrowserAuthSettings | null;
  onSignedIn?: (status: RelayAccountStatus) => void;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  /** 发起浏览器授权前的门禁校验（如协议勾选）；返回 false 时阻断发起 */
  beforeStart?: () => boolean;
  /** 外部人机验证替代原生密码表单时隐藏上方分隔线并将验证按钮突出为主操作 */
  hideDivider?: boolean;
  emphasizeCaptcha?: boolean;
  /** 退出登录 / 切号场景下提前提示系统浏览器可能保留旧会话 */
  preferSwitchAccountHint?: boolean;
}

interface PendingAuth {
  mode: BrowserAuthMode;
  provider: string | null;
  label: string;
}

interface OAuthProviderItem {
  id: string;
  label: string;
}

/**
 * 第三方登录（Google / GitHub / OIDC / LinuxDo / 微信 / 钉钉）、Passkey 以及外部人机验证的
 * 统一系统浏览器回调登录通道。无可用通道或公开设置未就绪时不渲染，不干扰纯邮箱表单。
 */
export function BrowserAuthSection(props: BrowserAuthSectionProps) {
  const queryClient = useContext(QueryClientContext);
  if (props.settings !== undefined) {
    return <BrowserAuthView {...props} data={props.settings} />;
  }
  if (!queryClient) {
    return null;
  }
  return <BrowserAuthWithQuery {...props} />;
}

function BrowserAuthWithQuery(props: BrowserAuthSectionProps) {
  const settingsQuery = useGatewaySettings(true);
  if (settingsQuery.isPending || settingsQuery.isError || !settingsQuery.data) {
    return null;
  }
  return <BrowserAuthView {...props} data={settingsQuery.data} />;
}

function BrowserAuthView({
  context,
  data,
  onSignedIn,
  disabled = false,
  onBusyChange,
  beforeStart,
  hideDivider = false,
  emphasizeCaptcha = false,
  preferSwitchAccountHint = false,
}: BrowserAuthSectionProps & { data: BrowserAuthSettings | null }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<PendingAuth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const pendingRef = useRef<PendingAuth | null>(null);
  const flowIdRef = useRef(0);

  pendingRef.current = pending;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pendingRef.current) {
        void browserAuthApi.cancel().catch(() => {});
      }
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    onBusyChange?.(pending !== null);
  }, [pending, onBusyChange]);

  const startAuth = useCallback(
    async (mode: BrowserAuthMode, provider: string | null, label: string) => {
      if (beforeStart && !beforeStart()) return;
      const flowId = ++flowIdRef.current;
      setError(null);
      setPending({ mode, provider, label });
      try {
        const status = await browserAuthApi.start(mode, provider);
        if (!mountedRef.current || flowId !== flowIdRef.current) return;
        setPending(null);
        onSignedIn?.(status);
      } catch (err) {
        if (!mountedRef.current || flowId !== flowIdRef.current) return;
        setPending(null);
        if (isRelayError(err) && err.reason === "BROWSER_AUTH_CANCELLED") {
          return;
        }
        if (isRelayError(err) && err.reason === "BROWSER_AUTH_TIMEOUT") {
          setError(t("luchikey.auth.browserAuth.timeout"));
          return;
        }
        setError(relayErrorMessage(t, err));
      }
    },
    [beforeStart, onSignedIn, t],
  );

  const cancelAuth = useCallback(async () => {
    flowIdRef.current += 1;
    setPending(null);
    setError(null);
    try {
      await browserAuthApi.cancel();
    } catch {
      // 取消失败不阻断界面恢复
    }
  }, []);

  if (!data) {
    return null;
  }

  const providers: OAuthProviderItem[] = [];
  const seenProviders = new Set<string>();
  const addProvider = (id: string, label: string) => {
    if (seenProviders.has(id)) return;
    seenProviders.add(id);
    providers.push({ id, label });
  };
  if (context !== "forgot") {
    if (data.googleOAuthEnabled) {
      addProvider("google", "Google");
    }
    if (data.githubOAuthEnabled) {
      addProvider("github", "GitHub");
    }
    if (data.qqOAuthEnabled) {
      addProvider("qq", t("luchikey.profile.providers.qq"));
    }
    for (const p of data.otherOAuthProviders ?? []) {
      if (p === "linuxdo") {
        addProvider("linuxdo", "LinuxDo");
      } else if (p === "wechat") {
        addProvider("wechat", t("luchikey.auth.oauth.wechat"));
      } else if (p === "dingtalk") {
        addProvider("dingtalk", t("luchikey.auth.oauth.dingtalk"));
      } else if (p === "oidc") {
        addProvider("oidc", data.oidcProviderName || "OIDC");
      }
    }
  }

  const showPasskey = context === "login" && data.passkeyEnabled === true;
  const showCaptcha = data.externalCaptcha === true;

  if (providers.length === 0 && !showPasskey && !showCaptcha && !pending) {
    return null;
  }

  const captchaLabel =
    context === "register"
      ? t("luchikey.auth.browserAuth.captchaRegister")
      : context === "forgot"
        ? t("luchikey.auth.browserAuth.captchaForgot")
        : t("luchikey.auth.browserAuth.captchaLogin");

  const busy = disabled || pending !== null;

  return (
    <div
      className="flex flex-col gap-2 pt-0.5"
      data-testid="lk-browser-auth-section"
    >
      {!hideDivider && (
        <div className="flex items-center gap-2.5 text-[12px] text-[var(--lk-ink-3)]">
          <span
            className="h-px flex-1 bg-[var(--lk-line)]"
            aria-hidden="true"
          />
          <span>{t("luchikey.auth.browserAuth.divider")}</span>
          <span
            className="h-px flex-1 bg-[var(--lk-line)]"
            aria-hidden="true"
          />
        </div>
      )}

      {pending ? (
        <div
          role="status"
          data-testid="lk-browser-auth-pending"
          className="flex flex-col gap-2.5 rounded-[16px] bg-[var(--lk-fill)] p-3.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
        >
          <div className="flex items-center gap-2 font-semibold text-[var(--lk-ink-1)]">
            <Loader2
              aria-hidden="true"
              className="h-4 w-4 shrink-0 motion-safe:animate-spin text-[var(--lk-link)]"
            />
            <span>{t("luchikey.auth.browserAuth.waitingTitle")}</span>
          </div>
          <p className="m-0 text-[var(--lk-ink-3)]">
            {t("luchikey.auth.browserAuth.waitingHint", {
              method: pending.label,
            })}
          </p>
          <p
            data-testid="lk-browser-auth-switch-hint"
            className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]"
          >
            {t("luchikey.auth.browserAuth.switchAccountHint")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <PillButton
              type="button"
              variant="outline"
              size="sm"
              icon={RefreshCw}
              onClick={() =>
                void startAuth(pending.mode, pending.provider, pending.label)
              }
            >
              {t("luchikey.auth.browserAuth.reopen")}
            </PillButton>
            <PillButton
              type="button"
              variant="ghost"
              size="sm"
              icon={X}
              onClick={() => void cancelAuth()}
            >
              {t("luchikey.auth.browserAuth.cancel")}
            </PillButton>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {providers.length > 0 && (
            <div
              className={
                providers.length >= 4
                  ? "grid grid-cols-3 gap-1.5"
                  : "grid grid-cols-2 gap-2"
              }
            >
              {providers.map((item) => {
                const fullLabel = t("luchikey.auth.browserAuth.continueWith", {
                  provider: item.label,
                });
                const compact = providers.length >= 4;
                return (
                  <PillButton
                    key={item.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    icon={Globe}
                    disabled={busy}
                    aria-label={fullLabel}
                    title={compact ? fullLabel : undefined}
                    className={
                      providers.length === 1
                        ? "col-span-2"
                        : compact
                          ? "px-2.5"
                          : undefined
                    }
                    onClick={() => void startAuth("oauth", item.id, item.label)}
                  >
                    <span className="truncate">
                      {compact ? item.label : fullLabel}
                    </span>
                  </PillButton>
                );
              })}
            </div>
          )}

          {showPasskey && (
            <PillButton
              type="button"
              variant="outline"
              size="sm"
              fullWidth
              icon={Fingerprint}
              disabled={busy}
              onClick={() =>
                void startAuth(
                  "passkey",
                  null,
                  t("luchikey.auth.browserAuth.passkey"),
                )
              }
            >
              {t("luchikey.auth.browserAuth.passkey")}
            </PillButton>
          )}

          {showCaptcha && (
            <PillButton
              type="button"
              variant={emphasizeCaptcha ? "primary" : "soft"}
              size={emphasizeCaptcha ? "lg" : "sm"}
              fullWidth
              icon={ShieldCheck}
              trailingIcon={ExternalLink}
              disabled={busy}
              onClick={() => void startAuth("captcha", null, captchaLabel)}
            >
              {captchaLabel}
            </PillButton>
          )}

          {preferSwitchAccountHint && (providers.length > 0 || showPasskey) && (
            <p
              data-testid="lk-browser-auth-pre-switch-hint"
              className="m-0 pt-0.5 text-[11.5px] leading-4 text-[var(--lk-ink-3)]"
            >
              {t("luchikey.auth.browserAuth.switchAccountPreHint")}
            </p>
          )}
        </div>
      )}

      {error && <FormAlert>{error}</FormAlert>}
    </div>
  );
}
