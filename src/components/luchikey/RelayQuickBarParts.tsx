import { useTranslation } from "react-i18next";
import { MemberCard } from "@/components/luchikey/kit";
import type { RelayAppId } from "@/config/edition";
import { formatUsd } from "@/lib/luchikey/format";
import type { RelayMode } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import { useRelayDashboard, useRelaySignedIn } from "./account/queries";
import { staleText } from "./account/staleText";

/** 「当前：…」小胶囊的字色和圆点：中转站青、官方蓝、别的供应商灰；还没选是空心圈 */
const MODE_TONE: Record<RelayMode, { text: string; dot: string }> = {
  relay: {
    text: "text-[var(--lk-status-cyan-fg)]",
    dot: "bg-[var(--lk-status-cyan-dot)]",
  },
  official: {
    text: "text-[var(--lk-status-info-fg)]",
    dot: "bg-[var(--lk-status-info-dot)]",
  },
  other: {
    text: "text-[var(--lk-status-off-fg)]",
    dot: "bg-[var(--lk-status-off-dot)]",
  },
  none: {
    text: "text-[var(--lk-status-off-fg)]",
    dot: "border-[1.5px] border-[var(--lk-status-off-dot)] bg-transparent",
  },
};

interface RelayModeChipProps {
  mode: RelayMode;
  /** 整句，如「当前：中转站」（供应商名字很长时截断，悬停看全文） */
  label: string;
}

/** 横幅标题旁的白色小胶囊：这个工具现在用的是哪边。颜色只是辅助，文字总在。 */
export function RelayModeChip({ mode, label }: RelayModeChipProps) {
  const tone = MODE_TONE[mode];
  return (
    <span
      data-testid="relay-mode"
      data-mode={mode}
      title={label}
      className={cn(
        "lk-shadow-hairline inline-flex h-6 min-w-0 max-w-full items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--lk-page)] px-2.5 text-[12px] font-bold",
        tone.text,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("h-[7px] w-[7px] shrink-0 rounded-full", tone.dot)}
      />
      <span className="truncate">{label}</span>
    </span>
  );
}

interface RelayBalanceCardProps {
  /** 当前工具页：小卡后面斜放的那张 Key 卡用这个工具的颜色 */
  appId: RelayAppId;
}

/**
 * 横幅左边斜放的小会员卡（套件 MemberCard 的 mini）：登录了才显示，余额和首页同一份数据；
 * 还没取到时卡上是「—」。纯装饰（aria-hidden），能读出来的余额在钱包栏的会员卡上。
 */
export function RelayBalanceCard({ appId }: RelayBalanceCardProps) {
  const { t, i18n } = useTranslation();
  const signedIn = useRelaySignedIn();
  const dashboard = useRelayDashboard();
  const { data } = dashboard;
  if (!signedIn) return null;
  return (
    <MemberCard
      variant="mini"
      signedIn={data !== undefined}
      balance={data ? formatUsd(data.availableBalance, i18n.language) : ""}
      // 连不上时和钱包栏的卡一样标出是旧数据
      stale={staleText(t, dashboard, i18n.language)}
      peekKeys={[appId === "claude-desktop" ? "claude" : appId]}
    />
  );
}
