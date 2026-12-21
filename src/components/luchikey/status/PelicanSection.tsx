import { useTranslation } from "react-i18next";
import { ChevronRight, RotateCw } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type {
  PelicanShowcase,
  PelicanShowcaseGroup,
} from "@/lib/api/relayPelican";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { openPelicanPage } from "../pelican/pelicanIntent";
import { usePelicanList } from "../pelican/pelicanQueries";
import { formatDayClock } from "./statusFormat";

/** 最多显示几个分组、每组几个作品（其余在作品页里看） */
const MAX_GROUPS = 8;
const ITEMS_PER_GROUP = 3;
const KNOWN_EFFORTS = new Set(["minimal", "low", "medium", "high", "xhigh"]);

/**
 * 鹈鹕测智作品摘要：只列分组、模型、推理强度、耗时和生成时间，摘要里不加载作品。作品在
 * 应用的鹈鹕测智页里看（静态沙箱，不运行模型写的脚本，见 pelican/PelicanFrame.tsx）；点分组卡
 * 直接跳到那一组。
 */
export function PelicanSection({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const query = usePelicanList(enabled);

  return (
    <section
      aria-labelledby="lk-pelican-title"
      className="lk-row rounded-[22px] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2
            id="lk-pelican-title"
            className="m-0 text-[14px] font-bold text-[var(--lk-ink-1)]"
          >
            {t("luchikey.status.pelicanTitle")}
          </h2>
          <p className="m-0 mt-0.5 text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.pelican.subtitle")}
          </p>
        </div>
        <PillButton
          size="sm"
          variant="outline"
          trailingIcon={ChevronRight}
          onClick={() => openPelicanPage()}
        >
          {t("luchikey.pelican.summary.viewAll")}
        </PillButton>
      </div>
      <PelicanBody query={query} />
    </section>
  );
}

function PelicanBody({ query }: { query: ReturnType<typeof usePelicanList> }) {
  const { t } = useTranslation();
  if (query.isLoading) {
    return (
      <div
        role="status"
        className="mt-3 h-16 rounded-xl bg-[var(--lk-fill)] motion-safe:animate-pulse"
      >
        <span className="sr-only">{t("luchikey.pelican.stage.loading")}</span>
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--lk-status-exhausted-fg)]">
        <span>
          {t("luchikey.status.pelican.loadFailed", {
            error: relayErrorMessage(t, query.error),
          })}
        </span>
        <PillButton
          size="sm"
          variant="outline"
          icon={RotateCw}
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {t("luchikey.status.retry")}
        </PillButton>
      </div>
    );
  }
  const data = query.data;
  if (!data) return null;
  return <PelicanGroups data={data} />;
}

function PelicanGroups({ data }: { data: PelicanShowcase }) {
  const { t } = useTranslation();
  if (!data.enabled) {
    return (
      <p className="m-0 mt-3 text-[12.5px] text-[var(--lk-ink-3)]">
        {t("luchikey.status.pelican.disabled")}
      </p>
    );
  }
  const groups = data.groups.filter((group) => group.items.length > 0);
  const total = data.groups.reduce((sum, g) => sum + g.items.length, 0);
  if (groups.length === 0) {
    return (
      <p className="m-0 mt-3 text-[12.5px] text-[var(--lk-ink-3)]">
        {t("luchikey.status.pelican.empty")}
      </p>
    );
  }
  const rules = [
    t("luchikey.status.pelican.itemCount", { count: total }),
    data.maxItems > 0
      ? t("luchikey.status.pelican.keepRule", { count: data.maxItems })
      : null,
    data.retentionDays > 0
      ? t("luchikey.status.pelican.retentionRule", {
          count: data.retentionDays,
        })
      : null,
  ].filter(Boolean);
  return (
    <div className="mt-3 flex flex-col gap-2">
      <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
        {rules.join(" · ")}
      </p>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-2 p-0">
        {groups.slice(0, MAX_GROUPS).map((group) => (
          <PelicanGroupCard key={group.id} group={group} />
        ))}
      </ul>
      {groups.length > MAX_GROUPS && (
        <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.pelican.summary.moreGroups", {
            n: groups.length - MAX_GROUPS,
          })}
        </p>
      )}
    </div>
  );
}

function PelicanGroupCard({ group }: { group: PelicanShowcaseGroup }) {
  const { t, i18n } = useTranslation();
  const name = group.name
    ? formatLocalizedGroupName(group.name, i18n.language)
    : formatPlatformName(group.platform, t);
  const openLabel = t("luchikey.pelican.summary.openGroup", { group: name });
  return (
    <li className="min-w-0">
      {/* 整张卡直接作为 button：既能全卡点击，又不遮挡内部分组名和模型名的悬停 title */}
      <button
        type="button"
        aria-label={openLabel}
        title={openLabel}
        onClick={() => openPelicanPage(group.id)}
        className="flex w-full min-w-0 flex-col gap-1.5 rounded-xl bg-[var(--lk-fill)] px-3 py-2 text-start hover:bg-[var(--lk-fill-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)] motion-safe:transition-colors"
      >
        <span className="flex w-full min-w-0 items-center justify-between gap-2">
          <span
            title={name}
            className="truncate text-[12.5px] font-bold text-[var(--lk-ink-1)]"
          >
            {name}
          </span>
          {group.platform && (
            <StatusPill tone="off" size="sm">
              {formatPlatformName(group.platform, t)}
            </StatusPill>
          )}
        </span>
        <span className="flex w-full flex-col gap-1">
          {group.items.slice(0, ITEMS_PER_GROUP).map((item) => {
            const effort = item.reasoningEffort?.trim().toLowerCase() ?? "";
            const modelTitle = KNOWN_EFFORTS.has(effort)
              ? `${item.model} · ${t(`luchikey.status.pelican.effort.${effort}`)}`
              : item.model;
            return (
              <span
                key={item.id}
                className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 gap-y-0.5 text-[12px]"
              >
                <span
                  title={modelTitle}
                  className="truncate text-[var(--lk-ink-2)]"
                >
                  {modelTitle}
                </span>
                <span className="lk-num shrink-0 text-[var(--lk-ink-3)]">
                  {[
                    item.latencyMs && item.latencyMs > 0
                      ? t("luchikey.status.pelican.duration", {
                          seconds: (item.latencyMs / 1000).toFixed(1),
                        })
                      : null,
                    formatDayClock(item.generatedAt, i18n.language),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            );
          })}
        </span>
      </button>
    </li>
  );
}
