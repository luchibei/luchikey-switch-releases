import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Activity,
  ChevronRight,
  CircleAlert,
  Clock,
  CloudOff,
  Coins,
  Gauge,
  Gift,
  Hash,
  Layers,
  RotateCw,
  type LucideIcon,
} from "lucide-react";
import {
  PillButton,
  StatTile,
  type BadgeTone,
  type StatHintTone,
} from "@/components/luchikey/kit";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { formatUtcOffset, serverOffsetMinutes } from "@/lib/luchikey/serverDay";
import { formatTokens } from "@/lib/luchikey/usageFormat";
import { cn } from "@/lib/utils";
import { bonusText } from "../account/bonusText";
import { usePublicSettings, useRelayDashboard } from "../account/queries";
import { useBonusClock } from "../account/useBonusClock";
import { formatSpend, standardDiffers } from "./homeFormat";
import { HomeSection } from "./HomeSection";
import { ModelDistribution } from "./ModelDistribution";
import { PlatformBreakdown } from "./PlatformBreakdown";
import { SpendChart } from "./SpendChart";
import { UsageRankStrip } from "./UsageRankStrip";

/** 「用量概览」标题的 id（首页的今日概况条要滚到这里） */
export const USAGE_HEADING_ID = "lk-home-usage";
/**
 * 左边 2×2 的指标格、右边「近 7 天花费」图。一栏至少这么宽，一格才放得下「$1,234.56」这样的
 * 金额：默认的 1100 宽窗口（白纸里约 716px）并排；最小的 1000×640 窗口（约 620px）放不下，
 * 图换到指标格下面。
 */
const USAGE_COLUMN_MIN_WIDTH = 330;
const USAGE_GRID_STYLE: CSSProperties = {
  gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${USAGE_COLUMN_MIN_WIDTH}px), 1fr))`,
};
const SKELETON_GROUPS = ["tokens", "totals"] as const;
const SKELETON_TILES = ["first", "second"] as const;

interface StatSpec {
  id: string;
  label: string;
  value: string;
  icon: LucideIcon;
  tone: BadgeTone;
  hint?: string;
  hintTone?: StatHintTone;
}

interface StatGroup {
  id: string;
  tiles: readonly StatSpec[];
}

/**
 * 四格：今日 Token、累计 Token 一组，累计花费、累计请求一组。今日花费、今日请求、可用 Key 在
 * 第一屏的今日概况条（TodayStrip）里，这里不重复。老网关不给 Token 和累计请求时是 0。
 */
function tokenSplitHint(
  t: TFunction,
  locale: string,
  input?: number,
  output?: number,
  cacheCreate?: number,
  cacheRead?: number,
): string | undefined {
  if (
    input === undefined &&
    output === undefined &&
    cacheCreate === undefined &&
    cacheRead === undefined
  ) {
    return undefined;
  }
  const i = input ?? 0;
  const o = output ?? 0;
  const c = (cacheCreate ?? 0) + (cacheRead ?? 0);
  if (i + o + c <= 0) return undefined;
  return t("luchikey.dashboard.tokenSplit", {
    input: formatTokens(i, locale),
    output: formatTokens(o, locale),
    cache: formatTokens(c, locale),
  });
}

function statGroups(
  t: TFunction,
  data: RelayDashboardStats,
  locale: string,
): StatGroup[] {
  const showTotalStandard = standardDiffers(
    data.totalActualCost,
    data.totalCost,
  );
  return [
    {
      id: "tokens",
      tiles: [
        {
          id: "todayTokens",
          label: t("luchikey.homeGlance.todayTokens"),
          value: formatCount(data.todayTokens ?? 0, locale),
          icon: Hash,
          tone: "purple",
          hint: tokenSplitHint(
            t,
            locale,
            data.todayInputTokens,
            data.todayOutputTokens,
            data.todayCacheCreationTokens,
            data.todayCacheReadTokens,
          ),
        },
        {
          id: "totalTokens",
          label: t("luchikey.homeGlance.totalTokens"),
          value: formatCount(data.totalTokens ?? 0, locale),
          icon: Layers,
          tone: "blue",
          hint: tokenSplitHint(
            t,
            locale,
            data.totalInputTokens,
            data.totalOutputTokens,
            data.totalCacheCreationTokens,
            data.totalCacheReadTokens,
          ),
        },
      ],
    },
    {
      id: "totals",
      tiles: [
        {
          id: "totalCost",
          label: t("luchikey.home.totalCost"),
          value: formatSpend(data.totalActualCost, locale),
          icon: Coins,
          tone: "cyan",
          hint: showTotalStandard
            ? t("luchikey.dashboard.standardCost", {
                amount: formatSpend(data.totalCost!, locale),
              })
            : undefined,
        },
        {
          id: "totalRequests",
          label: t("luchikey.homeGlance.totalRequests"),
          value: formatCount(data.totalRequests ?? 0, locale),
          icon: Activity,
          tone: "green",
        },
      ],
    },
  ];
}

interface UsageOverviewProps {
  /** 「查看用量明细」：在控制台窗口里打开使用记录 */
  onOpenDetails: () => void;
}

/**
 * 首页「用量概览」（登录后才有）：今日 Token、累计 Token、累计花费、累计请求四格，旁边是近 7 天
 * 花费的柱状图（数据单独取，取不到时只有图那一块报错），下面是签到赠送和「数据不是最新」的说明。
 */
export function UsageOverview({ onOpenDetails }: UsageOverviewProps) {
  const { t, i18n } = useTranslation();
  const dashboard = useRelayDashboard();
  const { data, error, isError } = dashboard;

  return (
    <HomeSection
      id={USAGE_HEADING_ID}
      title={t("luchikey.home.usageTitle")}
      busy={!data && !isError}
      aside={
        <PillButton
          variant="link"
          trailingIcon={ChevronRight}
          // 36px 的点击区域不撑高标题行；右边的箭头和内容右沿对齐
          className="-my-2 -me-1.5 gap-1 pe-1.5 ps-2.5 text-[13px] leading-none"
          onClick={onOpenDetails}
        >
          {t("luchikey.home.usageDetails")}
        </PillButton>
      }
    >
      <div className="grid gap-3.5" style={USAGE_GRID_STYLE}>
        {data ? (
          <StatPanel data={data} locale={i18n.language} />
        ) : isError ? (
          <UsageError
            message={t("luchikey.home.usageLoadFailed", {
              error: relayErrorMessage(t, error),
            })}
            retrying={dashboard.isFetching}
            onRetry={() => void dashboard.refetch()}
          />
        ) : (
          <StatSkeleton />
        )}
        <SpendChart />
      </div>
      {data && <LiveRateStrip data={data} locale={i18n.language} />}
      {data && <UsageRankStrip data={data} locale={i18n.language} />}
      {data && <PlatformBreakdown stats={data} />}
      {data && <ModelDistribution />}
      {data && (
        <UsageNotes
          data={data}
          locale={i18n.language}
          staleSince={isError ? dashboard.dataUpdatedAt : null}
        />
      )}
    </HomeSection>
  );
}

interface StatPanelProps {
  data: RelayDashboardStats;
  locale: string;
}

function formatAvgDuration(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${Math.round(ms)}ms`;
}

function LiveRateStrip({
  data,
  locale,
}: {
  data: RelayDashboardStats;
  locale: string;
}) {
  const { t } = useTranslation();
  const rpm = data.rpm ?? 0;
  const tpm = data.tpm ?? 0;
  const avgMs = data.averageDurationMs ?? 0;
  if (rpm <= 0 && tpm <= 0 && avgMs <= 0) return null;

  return (
    <div
      data-testid="lk-home-live-rate"
      className="lk-panel mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2 text-[12.5px] text-[var(--lk-ink-2)]"
    >
      <span className="flex items-center gap-1.5 font-semibold text-[var(--lk-ink-1)]">
        <Gauge
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 text-[var(--lk-badge-blue-fg)]"
        />
        {t("luchikey.dashboard.loadLabel")}
      </span>
      <span className="lk-num font-bold text-[var(--lk-ink-1)]">
        {t("luchikey.dashboard.loadValue", { rpm: formatCount(rpm, locale) })}
      </span>
      <span className="lk-num text-[var(--lk-ink-3)]">
        {t("luchikey.dashboard.loadHint", { tpm: formatTokens(tpm, locale) })}
      </span>
      {avgMs > 0 && (
        <span className="lk-num ms-auto text-[var(--lk-ink-3)]">
          {t("luchikey.dashboard.avgDuration", {
            duration: formatAvgDuration(avgMs),
          })}
        </span>
      )}
    </div>
  );
}

/** 四格：Token 一行、累计一行（2×2） */
function StatPanel({ data, locale }: StatPanelProps) {
  const { t } = useTranslation();
  return (
    <div className="lk-panel grid min-w-0 content-start gap-1.5 p-1.5">
      {statGroups(t, data, locale).map((group) => (
        <div key={group.id} className="grid min-w-0 grid-cols-2 gap-1.5">
          {group.tiles.map((tile) => (
            <StatTile
              key={tile.id}
              label={tile.label}
              value={tile.value}
              icon={tile.icon}
              tone={tile.tone}
              hint={tile.hint}
              hintTone={tile.hintTone}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

interface UsageNotesProps {
  data: RelayDashboardStats;
  locale: string;
  /** 刷新失败、显示的是上次的数据时：上次成功的时间 */
  staleSince: number | null;
}

/** 四格和图下面的小字：数据不是最新、余额里有签到赠送、服务器时区口径 */
function UsageNotes({ data, locale, staleSince }: UsageNotesProps) {
  const { t } = useTranslation();
  const bonusNowMs = useBonusClock(data);
  const bonus = bonusText(t, data, locale, "hint", bonusNowMs);
  const publicSettings = usePublicSettings().data;
  const serverOffset = serverOffsetMinutes(
    publicSettings?.serverTimezone,
    publicSettings?.serverUtcOffset,
  );
  const localOffset = -new Date().getTimezoneOffset();
  const serverDayNote =
    serverOffset !== null && serverOffset !== localOffset
      ? t("luchikey.dashboard.serverDayNote", {
          offset: formatUtcOffset(serverOffset),
        })
      : null;
  const stale =
    staleSince === null
      ? null
      : t("luchikey.home.staleData", {
          time: new Date(staleSince).toLocaleTimeString(locale),
        });
  if (!stale && !bonus && !serverDayNote) return null;
  return (
    <div className="mt-2.5 flex flex-col gap-1 px-1">
      {stale && (
        <UsageNote
          icon={CloudOff}
          iconClassName="text-[var(--lk-status-warn-fg)]"
        >
          {stale}
        </UsageNote>
      )}
      {bonus && (
        <UsageNote icon={Gift} iconClassName="text-[var(--lk-badge-amber-fg)]">
          {bonus}
        </UsageNote>
      )}
      {serverDayNote && (
        <UsageNote icon={Clock} iconClassName="text-[var(--lk-ink-3)]">
          {serverDayNote}
        </UsageNote>
      )}
    </div>
  );
}

function UsageNote({
  icon: Icon,
  iconClassName,
  children,
}: {
  icon: LucideIcon;
  iconClassName: string;
  children: ReactNode;
}) {
  return (
    <p className="m-0 flex min-w-0 items-start gap-1.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
      <Icon
        aria-hidden="true"
        className={cn("lk-icon mt-0.5 h-3.5 w-3.5 shrink-0", iconClassName)}
      />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

function UsageError({
  message,
  retrying,
  onRetry,
}: {
  message: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="lk-panel flex flex-wrap items-center gap-x-3 gap-y-2 py-3 pe-3 ps-4">
      <CircleAlert
        aria-hidden="true"
        className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-danger-fg)]"
      />
      <p className="m-0 min-w-0 flex-[1_1_200px] text-[13px] leading-5 text-[var(--lk-ink-2)]">
        {message}
      </p>
      <PillButton
        variant="outline"
        icon={RotateCw}
        loading={retrying}
        onClick={onRetry}
      >
        {t("luchikey.home.retry")}
      </PillButton>
    </div>
  );
}

/** 第一次加载：四格灰块（和指标格一样高），减少动态效果时不闪 */
function StatSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="lk-panel grid min-w-0 content-start gap-1.5 p-1.5"
    >
      {SKELETON_GROUPS.map((group) => (
        <div key={group} className="grid min-w-0 grid-cols-2 gap-1.5">
          {SKELETON_TILES.map((tile) => (
            <div
              key={tile}
              className="lk-shadow-card h-24 rounded-[17px] bg-[var(--lk-page)] motion-safe:animate-pulse"
            />
          ))}
        </div>
      ))}
    </div>
  );
}
