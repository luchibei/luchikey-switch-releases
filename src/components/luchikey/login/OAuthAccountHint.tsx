import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { useGatewaySettings } from "../account/queries";
import { useOpenRelayConsole } from "../useOpenRelayConsole";

interface OAuthAccountHintProps {
  onForgot: () => void;
  forgotClosed: boolean;
  disabled?: boolean;
}

/** 登录页底部的第三方账号说明：按站点公开设置动态展示 */
export function OAuthAccountHint({
  onForgot,
  forgotClosed,
  disabled = false,
}: OAuthAccountHintProps) {
  const { t } = useTranslation();
  const settingsQuery = useGatewaySettings(true);
  const openConsole = useOpenRelayConsole();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const detailsRef = useRef<HTMLDivElement>(null);

  if (settingsQuery.isPending) return null;

  if (settingsQuery.isError || !settingsQuery.data) {
    return (
      <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
        {t("luchikey.auth.oauth.fallback")}
      </p>
    );
  }

  const data = settingsQuery.data;
  const emailProviders: string[] = [];
  if (data.githubOAuthEnabled === true) emailProviders.push("GitHub");
  if (data.googleOAuthEnabled === true) emailProviders.push("Google");

  const others: string[] = [];
  const pushOther = (label: string) => {
    if (!others.includes(label)) others.push(label);
  };
  if (data.qqOAuthEnabled === true) {
    pushOther(t("luchikey.profile.providers.qq"));
  }
  for (const p of data.otherOAuthProviders ?? []) {
    if (p === "linuxdo") pushOther("LinuxDo");
    else if (p === "wechat") pushOther(t("luchikey.auth.oauth.wechat"));
    else if (p === "dingtalk") pushOther(t("luchikey.auth.oauth.dingtalk"));
    else pushOther(data.oidcProviderName ?? "OIDC");
  }

  if (emailProviders.length === 0 && others.length === 0) return null;

  const sep = t("luchikey.auth.listSeparator");
  const emailProvidersText = emailProviders.join(sep);
  const othersText = others.join(sep);

  const toggleExpand = () => {
    const next = !expanded;
    setExpanded(next);
    if (next) {
      window.requestAnimationFrame(() => {
        detailsRef.current?.scrollIntoView({ block: "nearest" });
      });
    }
  };

  return (
    <div className="flex flex-col gap-1.5 text-[12px] leading-[17px] text-[var(--lk-ink-3)] [@media(max-height:860px)]:gap-1 [@media(max-height:860px)]:text-[11.5px] [@media(max-height:860px)]:leading-4">
      {emailProviders.length > 0 && (
        <div>
          <p className="m-0">
            {t("luchikey.auth.oauth.summary", {
              providers: emailProvidersText,
            })}{" "}
            <PillButton
              type="button"
              variant="link"
              size="sm"
              disabled={disabled}
              aria-expanded={expanded}
              aria-controls={detailsId}
              className="h-auto p-0 align-baseline text-[12px]"
              onClick={toggleExpand}
            >
              {expanded
                ? t("luchikey.auth.oauth.collapse")
                : t("luchikey.auth.oauth.howToSignIn")}
            </PillButton>
          </p>
          {expanded && (
            <div
              id={detailsId}
              ref={detailsRef}
              className="mt-2 flex flex-col gap-1.5 rounded-[14px] bg-[var(--lk-fill)] px-3 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
            >
              <p className="m-0">
                {t("luchikey.auth.oauth.stepEmail", {
                  providers: emailProvidersText,
                })}
              </p>
              <p className="m-0">
                {t("luchikey.auth.oauth.stepPassword", {
                  providers: emailProvidersText,
                })}
              </p>
              {forgotClosed ? (
                <p className="m-0 text-[var(--lk-ink-3)]">
                  {t("luchikey.auth.oauth.forgotClosed")}
                </p>
              ) : (
                <PillButton
                  type="button"
                  variant="link"
                  size="sm"
                  disabled={disabled}
                  className="-ms-2 h-auto self-start px-2 py-0.5 text-[12.5px]"
                  onClick={onForgot}
                >
                  {t("luchikey.auth.oauth.resetPassword")}
                </PillButton>
              )}
              <PillButton
                type="button"
                variant="link"
                size="sm"
                trailingIcon={ArrowUpRight}
                disabled={disabled}
                className="-ms-2 h-auto self-start px-2 py-0.5 text-[12.5px]"
                onClick={() => void openConsole("profile")}
              >
                {t("luchikey.auth.oauth.consoleSignIn", {
                  providers: emailProvidersText,
                })}
              </PillButton>
              <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
                {t("luchikey.auth.oauth.consoleNote")}
              </p>
            </div>
          )}
        </div>
      )}

      {others.length > 0 && (
        <p className="m-0">
          {t("luchikey.auth.oauth.others", { providers: othersText })}{" "}
          <PillButton
            type="button"
            variant="link"
            size="sm"
            disabled={disabled}
            className="h-auto p-0 align-baseline text-[12px]"
            onClick={() => void openConsole("profile")}
          >
            {t("luchikey.auth.oauth.openProfile")}
          </PillButton>
        </p>
      )}
    </div>
  );
}
