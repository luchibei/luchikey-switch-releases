import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Medal, Search } from "lucide-react";
import { StatusPill } from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import type { V2UsersData } from "@/lib/api/relayStatus";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import {
  QueryShell,
  V2EmptyState,
  type BreakdownQuery,
  type V2EmptyContext,
} from "./V2Breakdowns";
import {
  formatLatency,
  formatLatencyDetail,
  formatMonitorPercent,
  formatRate,
  formatTps,
  rangeLabel,
} from "./statusFormat";

type UserRow = V2UsersData["items"][number];

const TH_CLASS = "px-3 py-2 font-semibold";
const SUB_CLASS = "block text-[11px] text-[var(--lk-ink-3)]";

/**
 * 前三名的奖牌（金 / 银 / 铜），色相照网页 MonitorRankBadge 的三档；颜色是 theme.css 的
 * --lk-medal-*（浅色加深以达到对比度）。只有图标带奖牌色，名次数字用正文色
 */
const MEDALS = {
  1: { key: "gold", className: "text-[var(--lk-medal-gold)]" },
  2: { key: "silver", className: "text-[var(--lk-medal-silver)]" },
  3: { key: "bronze", className: "text-[var(--lk-medal-bronze)]" },
} as const;

/** 网关给别人的匿名名是「Other user #N」：取出 N，界面自己翻译；取不到就用行序 */
function anonymousNumber(label: string, index: number): number {
  const match = /#(\d+)\s*$/.exec(label);
  return match ? Number(match[1]) : index + 1;
}

/**
 * 用户排行：前 10 名加本人（本人高亮，没上榜时排名写「—」）。别的用户网关已匿名，
 * 这里只显示「其他用户 #N」；列和按模型一样，吞吐两列只在站点允许时出现。
 * 被限流（每人 10 秒 30 次）时保留上次的数据，表格上方说一句没能更新。
 */
export const V2UsersTable = memo(function V2UsersTable({
  query,
  ctx,
  showThroughput,
}: {
  query: BreakdownQuery<V2UsersData>;
  ctx: V2EmptyContext;
  showThroughput: boolean;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  return (
    <QueryShell
      query={query}
      isEmpty={(d) => d.items.length === 0}
      empty={
        ctx.bootstrapping ? (
          <V2EmptyState ctx={ctx} />
        ) : (
          // 站点开着排行时网关总会附上本人那行，空列表就是排行被关掉了
          <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
            {t("luchikey.statusV2.users.unavailable")}
          </p>
        )
      }
    >
      {(data) => {
        const filteredRows = data.items
          .map((row, index) => ({ row, index }))
          .filter(({ row, index }) => {
            if (!needle) return true;
            const localizedName = row.isSelf
              ? t("luchikey.statusV2.users.me")
              : t("luchikey.statusV2.users.other", {
                  n: anonymousNumber(row.displayLabel, index),
                });
            return (
              String(row.rank).includes(needle) ||
              row.displayLabel.toLowerCase().includes(needle) ||
              localizedName.toLowerCase().includes(needle)
            );
          });
        return (
          <div className="flex flex-col gap-2">
            {query.isError && (
              <p
                role="status"
                className="m-0 rounded-2xl bg-[var(--lk-notice-bg)] px-4 py-2 text-[12.5px] text-[var(--lk-ink-2)]"
              >
                {t("luchikey.statusV2.users.stale", {
                  error: relayErrorMessage(t, query.error),
                })}
              </p>
            )}
            <div className="relative max-w-xs">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--lk-ink-3)]"
              />
              <Input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("luchikey.statusV2.users.searchPlaceholder")}
                aria-label={t("luchikey.statusV2.users.searchPlaceholder")}
                className="h-8 rounded-full pl-8 text-[12.5px]"
              />
            </div>
            <div className="lk-row overflow-x-auto rounded-[20px] p-2">
              {filteredRows.length === 0 ? (
                <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
                  {t("luchikey.statusV2.filters.noMatch")}
                </p>
              ) : (
                <table
                  className={cn(
                    "w-full border-collapse text-[12.5px]",
                    showThroughput ? "min-w-[640px]" : "min-w-[520px]",
                  )}
                >
                  <caption className="sr-only">
                    {t("luchikey.statusV2.users.caption", {
                      range: rangeLabel(t, ctx.range),
                    })}
                  </caption>
                  <UsersHead showThroughput={showThroughput} />
                  <tbody>
                    {filteredRows.map(({ row, index }) => (
                      <UserRowView
                        key={row.isSelf ? "self" : `${row.rank}:${index}`}
                        row={row}
                        index={index}
                        showThroughput={showThroughput}
                      />
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <p className="m-0 px-1 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.statusV2.users.note")}
            </p>
          </div>
        );
      }}
    </QueryShell>
  );
});

function UsersHead({ showThroughput }: { showThroughput: boolean }) {
  const { t } = useTranslation();
  return (
    <thead>
      <tr className="text-[12px] text-[var(--lk-ink-3)]">
        <th scope="col" className={cn(TH_CLASS, "w-20 text-start")}>
          {t("luchikey.statusV2.users.rank")}
        </th>
        <th scope="col" className={cn(TH_CLASS, "text-start")}>
          {t("luchikey.statusV2.users.user")}
        </th>
        <th scope="col" className={cn(TH_CLASS, "text-end")}>
          {t("luchikey.status.metrics.successRate")}
        </th>
        <th scope="col" className={cn(TH_CLASS, "text-end")}>
          {t("luchikey.status.metrics.ttftP50")}
        </th>
        {showThroughput && (
          <th
            scope="col"
            className={cn(TH_CLASS, "text-end")}
            title={t("luchikey.statusV2.kpi.tpsHint")}
          >
            {t("luchikey.statusV2.kpi.tps")}
          </th>
        )}
        <th scope="col" className={cn(TH_CLASS, "text-end")}>
          {t("luchikey.status.metrics.cacheRate")}
        </th>
        {showThroughput && (
          <th
            scope="col"
            className={cn(TH_CLASS, "text-end")}
            title={t("luchikey.statusV2.kpi.rpmHint")}
          >
            {t("luchikey.statusV2.kpi.rpm")}
          </th>
        )}
      </tr>
    </thead>
  );
}

function RankBadge({ rank }: { rank: number }) {
  const { t } = useTranslation();
  if (rank <= 0) {
    const unranked = t("luchikey.statusV2.users.unranked");
    return (
      <span title={unranked} className="text-[var(--lk-ink-3)]">
        <span aria-hidden="true">—</span>
        <span className="sr-only">{unranked}</span>
      </span>
    );
  }
  const medal = MEDALS[rank as keyof typeof MEDALS];
  if (!medal) {
    return <span className="lk-num text-[var(--lk-ink-2)]">{rank}</span>;
  }
  const label = t("luchikey.statusV2.users.medal", {
    rank,
    medal: t(`luchikey.statusV2.users.medals.${medal.key}`),
  });
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex items-center gap-1 font-bold",
        medal.className,
      )}
    >
      <Medal aria-hidden="true" className="h-4 w-4" />
      <span aria-hidden="true" className="lk-num text-[var(--lk-ink-1)]">
        {rank}
      </span>
    </span>
  );
}

const UserRowView = memo(function UserRowView({
  row,
  index,
  showThroughput,
}: {
  row: UserRow;
  index: number;
  showThroughput: boolean;
}) {
  const { t } = useTranslation();
  const m = row.metrics;
  const has = m.hasSamples;
  const p50 = m.ttft?.p50Ms ?? null;
  const latencySub =
    p50 === null
      ? ""
      : formatLatencyDetail(m.ttft?.avgMs, null, m.ttft?.p90Ms, m.ttft?.p95Ms);
  const name = row.isSelf
    ? t("luchikey.statusV2.users.me")
    : t("luchikey.statusV2.users.other", {
        n: anonymousNumber(row.displayLabel, index),
      });
  return (
    <tr
      aria-current={row.isSelf ? "true" : undefined}
      className={cn(
        "border-t border-[var(--lk-line)]",
        row.isSelf
          ? "bg-[var(--lk-status-info-bg)]"
          : "hover:bg-[var(--lk-fill)]",
      )}
    >
      <td className="px-3 py-2">
        <RankBadge rank={row.rank} />
      </td>
      <th scope="row" className="px-3 py-2 text-start font-normal">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "truncate font-semibold",
              row.isSelf
                ? "text-[var(--lk-status-info-fg)]"
                : "text-[var(--lk-ink-1)]",
            )}
          >
            {name}
          </span>
          {row.isSelf && (
            <StatusPill tone="info" size="sm">
              {t("luchikey.statusV2.users.currentUser")}
            </StatusPill>
          )}
        </span>
      </th>
      <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-1)]">
        {has ? formatMonitorPercent(1 - m.errorRate) : "—"}
        {has && (
          <span className={SUB_CLASS}>
            {t("luchikey.status.metrics.errorRateValue", {
              value: formatMonitorPercent(m.errorRate),
            })}
          </span>
        )}
      </td>
      <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
        {formatLatency(p50)}
        {latencySub && <span className={SUB_CLASS}>{latencySub}</span>}
      </td>
      {showThroughput && (
        <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
          {has ? formatTps(m.tpm) : "—"}
        </td>
      )}
      <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
        {has ? formatMonitorPercent(m.cacheRate) : "—"}
      </td>
      {showThroughput && (
        <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
          {has ? formatRate(m.rpm) : "—"}
        </td>
      )}
    </tr>
  );
});
