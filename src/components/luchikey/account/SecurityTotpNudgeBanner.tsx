import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldAlert, X } from "lucide-react";
import { IconCircleButton, PillButton } from "@/components/luchikey/kit";
import { formatUsd } from "@/lib/luchikey/format";
import type { GlobalPage } from "@/lib/navigation";
import { requestAccountSection } from "../accountPage/accountSections";
import { navigateInApp } from "../appNavigation";
import { useProfile } from "./accountQueries";
import { usePublicSettings, useRelayDashboard } from "./queries";
import { useRelayAccount } from "./RelayAccountProvider";

const NUDGE_BALANCE_THRESHOLD_USD = 20;
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DISMISS_KEY_PREFIX = "luchikey_2fa_nudge_dismissed_until:";

function dismissKey(userId: number): string {
  return `${DISMISS_KEY_PREFIX}${userId}`;
}

function isNudgeDismissed(userId: number, now = Date.now()): boolean {
  try {
    const raw = window.localStorage.getItem(dismissKey(userId));
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && until > now;
  } catch {
    return false;
  }
}

function saveNudgeDismissal(userId: number, now = Date.now()): void {
  try {
    window.localStorage.setItem(
      dismissKey(userId),
      String(now + DISMISS_TTL_MS),
    );
  } catch {
    // 存储不可用时仅在本次渲染内隐藏
  }
}

interface SecurityTotpNudgeBannerProps {
  onNavigate?: (page: GlobalPage) => void;
}

/**
 * 高余额（>= $20）未开启两步验证（2FA）安全提醒横幅：
 * 仅在站点开启 TOTP、当前账号资料确认未开启且余额达到阈值时展示，支持按账号本地静默 7 天。
 */
export function SecurityTotpNudgeBanner({
  onNavigate,
}: SecurityTotpNudgeBannerProps) {
  const { t, i18n } = useTranslation();
  const { signedIn, status } = useRelayAccount();
  const settings = usePublicSettings();
  const dashboard = useRelayDashboard();
  const profile = useProfile();
  const [hiddenForUserId, setHiddenForUserId] = useState<number | null>(null);

  const userId = status?.user?.id;
  if (!signedIn || userId === undefined || userId === null) return null;
  if (settings.data?.totpEnabled !== true) return null;

  const availableBalance = dashboard.data?.availableBalance;
  if (
    typeof availableBalance !== "number" ||
    !Number.isFinite(availableBalance) ||
    availableBalance < NUDGE_BALANCE_THRESHOLD_USD
  ) {
    return null;
  }

  const ownProfile = profile.data?.id === userId ? profile.data : undefined;
  if (!ownProfile || ownProfile.totpEnabled === true) return null;

  if (hiddenForUserId === userId || isNudgeDismissed(userId)) return null;

  const dismiss = () => {
    saveNudgeDismissal(userId);
    setHiddenForUserId(userId);
  };

  const openSecurity = () => {
    requestAccountSection("security");
    if (onNavigate) onNavigate("lkAccount");
    else navigateInApp("lkAccount");
  };

  return (
    <div
      role="status"
      data-testid="lk-security-totp-nudge-banner"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[20px] bg-[var(--lk-status-warn-bg)] py-2.5 pe-2.5 ps-4 forced-colors:border forced-colors:border-[CanvasText]"
    >
      <ShieldAlert
        aria-hidden="true"
        className="lk-icon h-[18px] w-[18px] shrink-0 text-[var(--lk-status-warn-fg)]"
      />
      <p className="m-0 min-w-0 flex-[1_1_240px] text-[13px] leading-5 text-[var(--lk-ink-1)]">
        <strong className="font-extrabold">
          {t("luchikey.securityNudge.title", {
            defaultValue: "建议开启两步验证",
          })}
        </strong>
        <span className="ms-1.5 text-[var(--lk-ink-2)]">
          {t("luchikey.securityNudge.body", {
            balance: formatUsd(availableBalance, i18n.language),
            defaultValue:
              "当前账户余额较高（{{balance}}），开启两步验证（2FA）可有效保护账户与余额安全。",
          })}
        </span>
      </p>
      <div className="flex shrink-0 items-center gap-1.5">
        <PillButton
          type="button"
          size="sm"
          icon={ShieldAlert}
          onClick={openSecurity}
        >
          {t("luchikey.securityNudge.cta", { defaultValue: "前往开启" })}
        </PillButton>
        <IconCircleButton
          type="button"
          aria-label={t("luchikey.securityNudge.dismiss", {
            defaultValue: "7 天内不再提醒",
          })}
          icon={X}
          variant="ghost"
          size={32}
          onClick={dismiss}
        />
      </div>
    </div>
  );
}
