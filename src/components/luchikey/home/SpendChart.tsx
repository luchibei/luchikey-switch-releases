import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { CircleAlert, CloudOff } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  SPEND_WEEK_DAYS,
  buildSpendWeek,
  formatTick,
  niceScale,
  type SpendDay,
  type SpendWeek,
} from "@/lib/luchikey/spendWeek";
import { getCachedDateTimeFormat } from "@/lib/luchikey/intlCache";
import { staleText } from "../account/staleText";
import { useRelayUsageTrend } from "../account/queries";

/** 骨架柱子的高度（占图高的百分比），看起来像一周的起伏 */
const SKELETON_HEIGHTS = [38, 62, 46, 78, 30, 52, 58] as const;
/** 有花费但少得画不出来的那天也留一条细线 */
const MIN_BAR_PX = 2;

/** 星期几：按网关给的日期算（UTC 解析，不随本机时区偏一天）；最后一天叫「今天」 */
function dayLabel(t: TFunction, day: SpendDay, locale: string): string {
  if (day.isToday) return t("luchikey.home.weekToday");
  return getCachedDateTimeFormat(
    locale,
    {
      weekday: "short",
      timeZone: "UTC",
    },
    `${locale}::weekday-short-utc`,
  ).format(new Date(`${day.date}T00:00:00Z`));
}

/**
 * 首页「近 7 天花费」：灰色面板里的柱状图，今天那根是藏青的、顶上标金额，往日是浅蓝的；
 * 右上角是 7 天合计。读屏读整张图的一句话（每天多少钱），柱子本身不读。
 */
export function SpendChart() {
  const { t, i18n } = useTranslation();
  const trend = useRelayUsageTrend();
  const titleId = useId();
  const locale = i18n.language;
  const week = trend.data
    ? buildSpendWeek(trend.data.days, trend.data.endDate)
    : null;
  const stale = staleText(t, trend, locale);

  return (
    <section
      aria-labelledby={titleId}
      aria-busy={(!trend.data && !trend.isError) || undefined}
      className="lk-panel flex min-h-[200px] min-w-0 flex-col pb-3 pe-[18px] ps-[18px] pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3
            id={titleId}
            className="m-0 truncate text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
          >
            {t("luchikey.home.weekTitle")}
          </h3>
          {week && stale && (
            <span title={stale} className="inline-flex shrink-0">
              <CloudOff
                aria-hidden="true"
                className="lk-icon h-3.5 w-3.5 text-[var(--lk-status-warn-fg)]"
              />
              <span className="sr-only">{stale}</span>
            </span>
          )}
        </div>
        {week && (
          <p className="m-0 whitespace-nowrap text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
            {t("luchikey.home.weekTotal")}{" "}
            <span className="lk-num text-[14px] font-extrabold text-[var(--lk-ink-1)]">
              {formatUsd(week.total, locale)}
            </span>
          </p>
        )}
      </div>
      {week ? (
        <WeekBars week={week} locale={locale} />
      ) : trend.isError ? (
        <WeekError
          message={t("luchikey.home.weekLoadFailed", {
            error: relayErrorMessage(t, trend.error),
          })}
          retrying={trend.isFetching}
          onRetry={() => void trend.refetch()}
        />
      ) : trend.data ? (
        // 网关给的「今天」认不出来：不画图，也不报错（别的数据照常）
        <p className="m-0 mt-3 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.home.weekUnavailable")}
        </p>
      ) : (
        <WeekSkeleton />
      )}
    </section>
  );
}

/** 图的格子：左边 34px 写刻度，顶上留 18px 给今天的金额，底下 24px 写星期 */
const PLOT_BOX = "absolute bottom-6 end-0 start-[48px] top-[18px]";

function WeekBars({ week, locale }: { week: SpendWeek; locale: string }) {
  const { t } = useTranslation();
  const max = Math.max(...week.days.map((day) => day.cost));
  const scale = niceScale(max);
  const labels = week.days.map((day) => dayLabel(t, day, locale));
  const summary = week.days
    .map((day, index) => `${labels[index]} ${formatUsd(day.cost, locale)}`)
    .join(t("luchikey.home.weekListSeparator"));

  return (
    <div
      role="img"
      aria-label={t("luchikey.home.weekChartLabel", { days: summary })}
      className="relative mt-2 min-h-[132px] flex-1"
    >
      <div aria-hidden="true" className={PLOT_BOX}>
        {scale.ticks.map((tick, index) => (
          <span
            key={tick}
            className={
              index === 0
                ? "lk-chart-line absolute inset-x-0 h-px bg-[var(--lk-chart-axis)]"
                : "lk-chart-line absolute inset-x-0 h-px bg-[var(--lk-chart-grid)]"
            }
            style={{ bottom: `${(tick / scale.top) * 100}%` }}
          />
        ))}
      </div>
      <div
        aria-hidden="true"
        className="absolute bottom-6 start-0 top-[18px] w-[42px]"
      >
        {scale.ticks.map((tick) => (
          <span
            key={tick}
            className="lk-num absolute end-0 translate-y-1/2 whitespace-nowrap text-[11px] leading-[14px] text-[var(--lk-ink-3)]"
            style={{ bottom: `${(tick / scale.top) * 100}%` }}
          >
            {formatTick(tick, locale)}
          </span>
        ))}
      </div>
      <div aria-hidden="true" className={`${PLOT_BOX} flex items-stretch`}>
        {week.days.map((day, index) => (
          <div
            key={day.date}
            title={`${labels[index]} · ${formatUsd(day.cost, locale)}`}
            className="flex min-w-0 flex-1 flex-col items-center justify-end"
          >
            {day.isToday && (
              <span className="lk-num mb-1 whitespace-nowrap text-center text-[11.5px] font-extrabold leading-[14px] text-[var(--lk-ink-1)]">
                {formatUsd(day.cost, locale)}
              </span>
            )}
            <span
              data-today={day.isToday || undefined}
              className={
                day.isToday
                  ? "lk-chart-bar w-[22px] max-w-[70%] shrink-0 rounded-t-[4px] bg-[var(--lk-chart-today)]"
                  : "lk-chart-bar w-[22px] max-w-[70%] shrink-0 rounded-t-[4px] bg-[var(--lk-chart-past)]"
              }
              style={{
                height: `${(day.cost / scale.top) * 100}%`,
                minHeight: day.cost > 0 ? MIN_BAR_PX : 0,
              }}
            />
          </div>
        ))}
      </div>
      <div
        aria-hidden="true"
        className="absolute bottom-0 end-0 start-[48px] flex h-[18px]"
      >
        {week.days.map((day, index) => (
          <span
            key={day.date}
            className={
              day.isToday
                ? "min-w-0 flex-1 truncate text-center text-[11px] font-extrabold leading-[18px] text-[var(--lk-ink-1)]"
                : "min-w-0 flex-1 truncate text-center text-[11px] leading-[18px] text-[var(--lk-ink-3)]"
            }
          >
            {labels[index]}
          </span>
        ))}
      </div>
    </div>
  );
}

function WeekError({
  message,
  retrying,
  onRetry,
}: {
  message: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const messageId = useId();
  return (
    <div className="mt-3 flex flex-1 flex-col items-start gap-2">
      <p
        id={messageId}
        className="m-0 flex min-w-0 items-start gap-1.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
      >
        <CircleAlert
          aria-hidden="true"
          className="lk-icon mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--lk-danger-fg)]"
        />
        <span className="min-w-0">{message}</span>
      </p>
      <PillButton
        variant="link"
        size="sm"
        loading={retrying}
        aria-describedby={messageId}
        className="-ms-2.5"
        onClick={onRetry}
      >
        {t("luchikey.home.retry")}
      </PillButton>
    </div>
  );
}

/** 第一次加载：7 根灰柱（减少动态效果时不闪） */
function WeekSkeleton() {
  return (
    <div aria-hidden="true" className="relative mt-2 min-h-[132px] flex-1">
      <div className={`${PLOT_BOX} flex items-end`}>
        {Array.from({ length: SPEND_WEEK_DAYS }, (_, index) => (
          <div
            key={index}
            className="flex h-full flex-1 items-end justify-center"
          >
            <span
              className="w-[22px] max-w-[70%] rounded-t-[4px] bg-[var(--lk-line)] motion-safe:animate-pulse"
              style={{ height: `${SKELETON_HEIGHTS[index]}%` }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
