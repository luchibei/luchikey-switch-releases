import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Gauge, X } from "lucide-react";
import { IconCircleButton, PillButton } from "@/components/luchikey/kit";
import { RELAY_APPS, type RelayAppId } from "@/config/edition";
import { useSettingsQuery } from "@/lib/query";
import { useToolRelayState } from "./useToolTile";

const DISMISSED_STORAGE_KEY = "luchikey-local-routing-tip-dismissed";

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

interface LocalRoutingTipBannerProps {
  onOpenApp: (app: RelayAppId) => void;
}

/**
 * 首页一次性轻量引导：当用户仍以「直连模式」使用中转站时，提示开启本地路由以获得
 * zstd-3 请求压缩、WebSocket permessage-deflate 与 5 域自动故障转移。
 * 与 CodexWsReminder 同款 Apple 简洁胶囊风格；点击「×」后不再打扰。
 */
export function LocalRoutingTipBanner({
  onOpenApp,
}: LocalRoutingTipBannerProps) {
  const { t } = useTranslation();
  const { data: settings } = useSettingsQuery();
  const [dismissed, setDismissed] = useState(readDismissed);

  const codex = useToolRelayState("codex", undefined, undefined, false);
  const claude = useToolRelayState("claude", undefined, undefined, false);
  const gemini = useToolRelayState("gemini", undefined, undefined, false);

  const invitationPending =
    settings?.localRoutingNoticeConfirmed !== true ||
    settings.codexAutoLocalRoutingPending === true;
  if (dismissed || invitationPending) {
    return null;
  }

  const states = [
    { id: "codex" as RelayAppId, s: codex },
    { id: "claude" as RelayAppId, s: claude },
    { id: "gemini" as RelayAppId, s: gemini },
  ];
  const directTarget = states.find(
    ({ id, s }) =>
      RELAY_APPS.includes(id) &&
      s.mode === "relay" &&
      s.appMode === "direct",
  );
  if (!directTarget) {
    return null;
  }

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISSED_STORAGE_KEY, "1");
    } catch {
      // ignore storage errors
    }
  };

  return (
    <div
      role="status"
      data-testid="lk-local-routing-tip"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[20px] bg-[var(--lk-fill)] py-2.5 pe-2.5 ps-4"
    >
      <Gauge
        aria-hidden="true"
        className="lk-icon h-[18px] w-[18px] shrink-0 text-[var(--lk-ink-2)]"
      />
      <p className="m-0 min-w-0 flex-[1_1_240px] text-[13px] leading-5 text-[var(--lk-ink-1)]">
        <strong className="font-extrabold">
          {t("luchikey.tools.localRoutingTipTitle")}
        </strong>
        <span className="ms-1.5 text-[var(--lk-ink-2)]">
          {t("luchikey.tools.localRoutingTipDesc")}
        </span>
      </p>
      <div className="flex shrink-0 items-center gap-1.5">
        <PillButton
          size="sm"
          icon={Gauge}
          onClick={() => onOpenApp(directTarget.id)}
        >
          {t("luchikey.tools.localRoutingTipAction")}
        </PillButton>
        <IconCircleButton
          aria-label={t("luchikey.tools.localRoutingTipDismiss")}
          icon={X}
          variant="ghost"
          size={32}
          onClick={dismiss}
        />
      </div>
    </div>
  );
}
