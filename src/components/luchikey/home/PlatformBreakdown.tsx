import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useNow } from "@/components/quota/QuotaLines";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { formatCount } from "@/lib/luchikey/format";
import {
  buildPlatformCards,
  platformCount,
  shouldShowBreakdown,
  type PlatformCardItem,
} from "@/lib/luchikey/platformBreakdown";
import { hasResetCountdown } from "@/lib/luchikey/platformQuota";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { formatTokens } from "@/lib/luchikey/usageFormat";
import { cn } from "@/lib/utils";
import { usePlatformQuotas } from "../account/subscriptionQueries";
import { PlatformQuotaBars } from "../wallet/PlatformQuotaBars";
import { formatSpend } from "./homeFormat";

const PLATFORM_GRID_STYLE: CSSProperties = {
  gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 200px), 1fr))",
};

const PLATFORM_DOT_COLOR: Record<string, string> = {
  anthropic: "var(--lk-mark-claude)",
  openai: "var(--lk-mark-codex)",
  gemini: "var(--lk-mark-gemini-from)",
};

/** 首页「用量概览」内的按平台花费与限额拆分 */
export function PlatformBreakdown({ stats }: { stats: RelayDashboardStats }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const quotasQuery = usePlatformQuotas();
  const quotas = quotasQuery.data ?? [];
  const cards = buildPlatformCards(stats, quotas);
  const needsCountdown = hasResetCountdown(
    cards.flatMap((c) => (c.quota ? [c.quota] : [])),
  );
  const nowMs = useNow(needsCountdown);

  if (!shouldShowBreakdown(cards)) return null;

  const count = platformCount(cards);

  return (
    <div className="mt-3.5">
      <div className="mb-2 flex items-baseline justify-between gap-2 px-1">
        <h3 className="m-0 text-[13.5px] font-extrabold leading-[18px] text-[var(--lk-ink-1)]">
          {t("luchikey.dashboard.platformTitle")}
        </h3>
        <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.dashboard.platformCount", { count })}
        </span>
      </div>
      <ul
        aria-label={t("luchikey.dashboard.platformTitle")}
        className="lk-panel m-0 grid list-none gap-1.5 p-1.5"
        style={PLATFORM_GRID_STYLE}
      >
        {cards.map((card) => (
          <PlatformCard
            key={card.platform}
            card={card}
            locale={locale}
            nowMs={nowMs}
          />
        ))}
      </ul>
    </div>
  );
}

function PlatformCard({
  card,
  locale,
  nowMs,
}: {
  card: PlatformCardItem;
  locale: string;
  nowMs: number;
}) {
  const { t } = useTranslation();
  const dotColor = PLATFORM_DOT_COLOR[card.platform] ?? "var(--lk-ink-3)";
  const name = card.isOther
    ? t("luchikey.dashboard.platformOther")
    : formatPlatformName(card.platform, t);

  return (
    <li
      data-testid={`lk-home-platform-${card.platform}`}
      title={
        card.isOther ? t("luchikey.dashboard.platformOtherHint") : undefined
      }
      className={cn(
        "flex min-w-0 flex-col rounded-[17px] px-3.5 py-3",
        card.isOther
          ? "border border-dashed border-[var(--lk-line-strong)] bg-transparent shadow-none"
          : "lk-shadow-card bg-[var(--lk-page)]",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          {!card.isOther && (
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: dotColor }}
            />
          )}
          <span className="truncate text-[13.5px] font-bold text-[var(--lk-ink-1)]">
            {name}
          </span>
        </span>
        <span
          title={t("luchikey.home.totalCost")}
          className="lk-num shrink-0 text-[14px] font-extrabold text-[var(--lk-ink-1)]"
        >
          {formatSpend(card.totalActualCost, locale)}
        </span>
      </div>

      <dl className="m-0 mt-2 flex flex-col gap-1 text-[12.5px]">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-[var(--lk-ink-3)]">
            {t("luchikey.home.todayCost")}
          </dt>
          <dd className="lk-num m-0 font-medium text-[var(--lk-ink-1)]">
            {formatSpend(card.todayActualCost, locale)}
          </dd>
        </div>
        {!card.isOther && (
          <>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[var(--lk-ink-3)]">
                {t("luchikey.dashboard.platformRequests")}
              </dt>
              <dd className="lk-num m-0 font-medium text-[var(--lk-ink-1)]">
                {card.totalRequests && card.totalRequests > 0
                  ? formatCount(card.totalRequests, locale)
                  : "—"}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[var(--lk-ink-3)]">
                {t("luchikey.dashboard.platformTokens")}
              </dt>
              <dd className="lk-num m-0 font-medium text-[var(--lk-ink-1)]">
                {card.totalTokens && card.totalTokens > 0
                  ? formatTokens(card.totalTokens, locale)
                  : "—"}
              </dd>
            </div>
          </>
        )}
      </dl>

      {card.quota && (
        <div className="mt-2 border-t border-[var(--lk-line)] pt-2">
          <PlatformQuotaBars quota={card.quota} nowMs={nowMs} />
        </div>
      )}
    </li>
  );
}
