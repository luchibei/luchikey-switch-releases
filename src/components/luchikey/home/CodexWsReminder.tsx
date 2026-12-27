import { useState } from "react";
import { useTranslation } from "react-i18next";
import { X, Zap } from "lucide-react";
import { IconCircleButton, PillButton } from "@/components/luchikey/kit";
import { useSettingsQuery } from "@/lib/query";
import { useUpgradeCodexWebSocket } from "../useRelayActions";
import { useToolRelayState } from "./useToolTile";

const DISMISSED_STORAGE_KEY = "luchikey-codex-ws-reminder-dismissed";

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * 首页顶上的一次性提醒：Codex 直连中转站、配置是老的、每轮都在重传全部历史时，请用户升级到
 * WebSocket。工具卡片上的小链接很多人没注意到，这里说一次；点「×」，或试连没通过（这个网络
 * 走不了），以后都不再提醒，卡片上的入口还在。
 * 本地路由的邀请弹窗还没处理时先不出来，免得同时劝两件事。
 */
export function CodexWsReminder() {
  const { t } = useTranslation();
  const { data: settings } = useSettingsQuery();
  const { mode, codexWebSocket } = useToolRelayState(
    "codex",
    undefined,
    undefined,
    false,
  );
  const { upgrading, upgrade } = useUpgradeCodexWebSocket();
  const [dismissed, setDismissed] = useState(readDismissed);

  const invitationPending =
    settings?.localRoutingNoticeConfirmed !== true ||
    settings.codexAutoLocalRoutingPending === true;
  if (
    dismissed ||
    invitationPending ||
    mode !== "relay" ||
    codexWebSocket !== "upgradable"
  ) {
    return null;
  }

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISSED_STORAGE_KEY, "1");
    } catch {
      // 存不进去：这次不再显示就行
    }
  };
  const startUpgrade = async () => {
    if ((await upgrade()) === "kept") dismiss();
  };

  return (
    <div
      role="status"
      data-testid="lk-codex-ws-reminder"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[20px] bg-[var(--lk-fill)] py-2.5 pe-2.5 ps-4"
    >
      <Zap
        aria-hidden="true"
        className="lk-icon h-[18px] w-[18px] shrink-0 text-[var(--lk-ink-2)]"
      />
      <p className="m-0 min-w-0 flex-[1_1_240px] text-[13px] leading-5 text-[var(--lk-ink-1)]">
        <strong className="font-extrabold">
          {t("luchikey.tools.codexWsReminderTitle")}
        </strong>
        <span className="ms-1.5 text-[var(--lk-ink-2)]">
          {t("luchikey.tools.codexWsUpgradeTip")}
        </span>
      </p>
      <div className="flex shrink-0 items-center gap-1.5">
        <PillButton
          size="sm"
          icon={Zap}
          loading={upgrading}
          onClick={() => void startUpgrade()}
        >
          {upgrading
            ? t("luchikey.tools.codexWsUpgrading")
            : t("luchikey.tools.codexWsUpgrade")}
        </PillButton>
        <IconCircleButton
          aria-label={t("luchikey.tools.codexWsReminderDismiss")}
          icon={X}
          variant="ghost"
          size={32}
          onClick={dismiss}
        />
      </div>
    </div>
  );
}
