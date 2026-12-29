import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Activity,
  ChevronDown,
  CircleAlert,
  KeyRound,
  Receipt,
  RotateCw,
  type LucideIcon,
} from "lucide-react";
import {
  PillButton,
  RoundBadge,
  type BadgeTone,
} from "@/components/luchikey/kit";
import type { RelayApiKey, RelayDashboardStats } from "@/lib/api/relayAccount";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useRelayTransientState } from "../account/RelayAccountProvider";
import { useRelayDashboard, useRelayKeys } from "../account/queries";
import { formatSpend, standardDiffers } from "./homeFormat";

const QUOTA_EXHAUSTED = "quota_exhausted";
const SKELETON_ITEMS = ["cost", "requests", "keys"] as const;

interface GlanceItem {
  id: string;
  label: string;
  value: string;
  icon: LucideIcon;
  tone: BadgeTone;
  /** 数值后面的橙色小字（如「1 张已用完」）或灰色小字（标准价） */
  hint?: string;
  hintTone?: "exhausted" | "muted";
}

function glanceItems(
  t: TFunction,
  data: RelayDashboardStats,
  keys: readonly RelayApiKey[] | undefined,
  locale: string,
): GlanceItem[] {
  const exhausted = (keys ?? []).filter(
    (key) => key.status === QUOTA_EXHAUSTED,
  ).length;
  const showStandard = standardDiffers(data.todayActualCost, data.todayCost);
  return [
    {
      id: "todayCost",
      label: t("luchikey.home.todayCost"),
      value: formatSpend(data.todayActualCost, locale),
      icon: Receipt,
      tone: "green",
      hint: showStandard
        ? t("luchikey.dashboard.standardCost", {
            amount: formatSpend(data.todayCost!, locale),
          })
        : undefined,
      hintTone: showStandard ? "muted" : undefined,
    },
    {
      id: "todayRequests",
      label: t("luchikey.home.todayRequests"),
      value: formatCount(data.todayRequests, locale),
      icon: Activity,
      tone: "purple",
    },
    {
      id: "keys",
      label: t("luchikey.home.activeKeys"),
      value: t("luchikey.home.keysValue", {
        active: formatCount(data.activeApiKeys, locale),
        total: formatCount(data.totalApiKeys, locale),
      }),
      icon: KeyRound,
      tone: "blue",
      hint:
        exhausted > 0
          ? t("luchikey.home.keysExhausted", { count: exhausted })
          : undefined,
    },
  ];
}

interface TodayStripProps {
  /** 「看用量概览」：滚到下面的用量概览（7 天图、累计数） */
  onShowOverview: () => void;
}

/**
 * 首页第一屏的今日概况（登录后才有）：今日花费、今日请求、可用 Key 一行排开，
 * 窄了自动换行。详细的用量概览和近 7 天图还在页面下面。
 */
function offlineGlanceItems(t: TFunction): GlanceItem[] {
  return [
    {
      id: "todayCost",
      label: t("luchikey.home.todayCost"),
      value: "—",
      icon: Receipt,
      tone: "green",
    },
    {
      id: "todayRequests",
      label: t("luchikey.home.todayRequests"),
      value: "—",
      icon: Activity,
      tone: "purple",
    },
    {
      id: "keys",
      label: t("luchikey.home.activeKeys"),
      value: "—",
      icon: KeyRound,
      tone: "blue",
    },
  ];
}

export function TodayStrip({ onShowOverview }: TodayStripProps) {
  const { t, i18n } = useTranslation();
  const { gatewayError } = useRelayTransientState();
  const dashboard = useRelayDashboard();
  const keys = useRelayKeys();
  const { data, isError } = dashboard;

  if (!data && isError && !gatewayError) {
    return (
      <div
        role="alert"
        className="lk-panel flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 pe-2.5 ps-4"
      >
        <CircleAlert
          aria-hidden="true"
          className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-danger-fg)]"
        />
        <p className="m-0 min-w-0 flex-[1_1_200px] text-[13px] leading-5 text-[var(--lk-ink-2)]">
          {t("luchikey.homeGlance.stripLoadFailed", {
            error: relayErrorMessage(t, dashboard.error),
          })}
        </p>
        <PillButton
          variant="outline"
          size="sm"
          icon={RotateCw}
          loading={dashboard.isFetching}
          onClick={() => void dashboard.refetch()}
        >
          {t("luchikey.homeGlance.retry")}
        </PillButton>
      </div>
    );
  }

  return (
    <section
      aria-label={t("luchikey.homeGlance.stripLabel")}
      aria-busy={(!data && !gatewayError) || undefined}
      data-testid="lk-home-today"
      className="lk-panel flex flex-wrap items-center gap-x-2 gap-y-1 py-2 pe-2 ps-3"
    >
      {data || gatewayError ? (
        <ul className="m-0 flex min-w-0 flex-[1_1_420px] list-none flex-wrap gap-x-2 gap-y-1 p-0">
          {(data
            ? glanceItems(t, data, keys.data, i18n.language)
            : offlineGlanceItems(t)
          ).map((item) => (
            <GlanceCell key={item.id} item={item} />
          ))}
        </ul>
      ) : (
        <GlanceSkeleton />
      )}
      <PillButton
        variant="link"
        size="sm"
        trailingIcon={ChevronDown}
        className="ms-auto gap-1 pe-2"
        onClick={onShowOverview}
      >
        {t("luchikey.homeGlance.stripMore")}
      </PillButton>
    </section>
  );
}

function GlanceCell({ item }: { item: GlanceItem }) {
  const mutedHint = item.hintTone === "muted";
  return (
    <li
      data-testid={`lk-home-today-${item.id}`}
      className="flex min-w-[150px] flex-1 items-center gap-2.5 rounded-[14px] px-1.5 py-1"
    >
      <RoundBadge icon={item.icon} tone={item.tone} size={32} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {item.label}
        </span>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
          <span
            title={item.value}
            className={cn(
              "lk-num text-[17px] font-extrabold leading-[22px] tracking-[-0.01em] text-[var(--lk-ink-1)]",
              mutedHint ? "shrink-0" : "truncate",
            )}
          >
            {item.value}
          </span>
          {item.hint && (
            <span
              title={mutedHint ? item.hint : undefined}
              className={cn(
                "text-[11.5px] font-semibold leading-4",
                mutedHint
                  ? "whitespace-nowrap text-[var(--lk-ink-3)]"
                  : "shrink-0 text-[var(--lk-status-exhausted-fg)]",
              )}
            >
              {item.hint}
            </span>
          )}
        </span>
      </span>
    </li>
  );
}

/** 第一次加载：三格灰块，和数值格一样高 */
function GlanceSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="flex min-w-0 flex-[1_1_420px] flex-wrap gap-x-2 gap-y-1"
    >
      {SKELETON_ITEMS.map((item) => (
        <span
          key={item}
          className="h-[46px] min-w-[150px] flex-1 rounded-[14px] bg-[var(--lk-page)] motion-safe:animate-pulse"
        />
      ))}
    </div>
  );
}
