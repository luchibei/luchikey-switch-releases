import { useTranslation } from "react-i18next";
import {
  ChevronRight,
  CircleAlert,
  Image as ImageIcon,
  RotateCw,
  Sparkles,
} from "lucide-react";
import { PillButton, RoundBadge, StatusPill } from "@/components/luchikey/kit";
import { useNow } from "@/components/quota/QuotaLines";
import type { UsageLog } from "@/lib/api/relayUsage";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  formatTokens,
  modelChain,
  netCost,
  refundBadge,
} from "@/lib/luchikey/usageFormat";
import { relativeNoticeTime } from "../notices/noticeTime";
import { formatRowCost } from "./homeFormat";
import { HomeSection } from "./HomeSection";
import { useHomeRecentUsage } from "./useRecentUsage";

const SKELETON_ROWS = [0, 1, 2] as const;

interface RecentUsageProps {
  onOpenAll: () => void;
}

/** 首页「最近使用」：近 7 天最新 5 条请求，及跳往用量页的「查看全部」 */
export function RecentUsage({ onOpenAll }: RecentUsageProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const recent = useHomeRecentUsage();
  const { data, error, isError } = recent;
  const items = data?.items ?? [];
  const hasItems = items.length > 0;
  const nowMs = useNow(hasItems);

  return (
    <HomeSection
      id="lk-home-recent"
      title={t("luchikey.dashboard.recentTitle")}
      busy={!data && !isError}
      aside={
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-[var(--lk-fill)] px-2 py-0.5 text-[12px] font-medium leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.usage.range.7d")}
          </span>
          <PillButton
            variant="link"
            trailingIcon={ChevronRight}
            className="-my-2 -me-1.5 gap-1 pe-1.5 ps-2.5 text-[13px] leading-none"
            onClick={onOpenAll}
          >
            {t("luchikey.dashboard.recentViewAll")}
          </PillButton>
        </div>
      }
    >
      {data ? (
        hasItems ? (
          <div className="lk-panel p-1.5">
            <ul
              aria-label={t("luchikey.dashboard.recentListLabel")}
              className="m-0 flex list-none flex-col gap-1.5 p-0"
            >
              {items.map((log) => (
                <RecentRow
                  key={log.id}
                  log={log}
                  locale={locale}
                  nowMs={nowMs}
                />
              ))}
            </ul>
          </div>
        ) : (
          <div className="lk-panel px-4 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
            {t("luchikey.dashboard.recentEmpty")}
          </div>
        )
      ) : isError ? (
        <div className="lk-panel flex flex-wrap items-center gap-x-3 gap-y-2 py-3 pe-3 ps-4">
          <CircleAlert
            aria-hidden="true"
            className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-danger-fg)]"
          />
          <p className="m-0 min-w-0 flex-[1_1_200px] text-[13px] leading-5 text-[var(--lk-ink-2)]">
            {t("luchikey.dashboard.recentLoadFailed", {
              error: relayErrorMessage(t, error),
            })}
          </p>
          <PillButton
            variant="outline"
            icon={RotateCw}
            loading={recent.isFetching}
            onClick={() => void recent.refetch()}
          >
            {t("luchikey.home.retry")}
          </PillButton>
        </div>
      ) : (
        <div
          aria-hidden="true"
          className="lk-panel flex flex-col gap-1.5 p-1.5"
        >
          {SKELETON_ROWS.map((row) => (
            <div
              key={row}
              className="lk-shadow-card h-[52px] rounded-[14px] bg-[var(--lk-page)] motion-safe:animate-pulse"
            />
          ))}
        </div>
      )}
    </HomeSection>
  );
}

function RecentRow({
  log,
  locale,
  nowMs,
}: {
  log: UsageLog;
  locale: string;
  nowMs: number;
}) {
  const { t } = useTranslation();
  const isImage = log.imageCount > 0;
  const models = modelChain(log.model);
  const fullTime = formatDateTime(log.createdAt, locale);
  const relTime =
    relativeNoticeTime(log.createdAt, locale, t, nowMs) ?? fullTime;
  const keyName = log.apiKeyName ?? t("luchikey.usage.records.noKey");
  const actualCost = formatRowCost(netCost(log), locale);
  const standardCost = formatRowCost(log.totalCost, locale);
  const refund = refundBadge(log);

  return (
    <li className="lk-shadow-card grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-[14px] bg-[var(--lk-page)] px-3 py-2.5">
      <RoundBadge
        icon={isImage ? ImageIcon : Sparkles}
        tone={isImage ? "purple" : "blue"}
        size={32}
      />
      <div className="flex min-w-0 flex-col">
        <span
          title={log.model}
          className="truncate text-[13.5px] font-bold leading-[18px] text-[var(--lk-ink-1)]"
        >
          {models.join(" → ") || "—"}
        </span>
        <span className="truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
          <span title={fullTime}>{relTime}</span>
          {" · "}
          <span>{keyName}</span>
        </span>
      </div>
      <div className="flex flex-col items-end">
        <div className="flex items-center gap-1.5">
          <span
            title={t("luchikey.dashboard.recentCostTitle", {
              actual: actualCost,
              standard: standardCost,
            })}
            className="lk-num text-[13.5px] font-extrabold leading-[18px] text-[var(--lk-ink-1)]"
          >
            {actualCost}
          </span>
          {refund && (
            <StatusPill
              tone={
                refund === "pending" || refund === "partial" ? "warn" : "ok"
              }
              size="sm"
            >
              {t(`luchikey.usage.refund.${refund}`)}
            </StatusPill>
          )}
          {log.billingType === 1 && (
            <StatusPill tone="cyan" size="sm">
              {t("luchikey.usage.records.subscription")}
            </StatusPill>
          )}
        </div>
        <span className="lk-num text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {isImage
            ? t("luchikey.usage.records.images", { count: log.imageCount })
            : t("luchikey.usage.records.tokensInOut", {
                input: formatTokens(log.inputTokens, locale),
                output: formatTokens(log.outputTokens, locale),
              })}
        </span>
      </div>
    </li>
  );
}
