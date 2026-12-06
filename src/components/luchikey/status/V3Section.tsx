import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCw } from "lucide-react";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import type { V3StatusData } from "@/lib/api/relayStatus";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { V3FeaturedCard } from "./V3FeaturedCard";
import { V3SearchBox } from "./V3SearchBox";
import { V3StatusView } from "./V3StatusView";
import { V3WindowNav } from "./V3WindowNav";
import { useV3Window, type V3JumpRequest } from "./useV3Window";
import { filterV3Categories } from "./v3Format";

const P = "luchikey.status.v3";

/**
 * 渠道状态 V3（组件状态页）：置顶卡片、「系统状态」翻页工具条、搜索、可折叠的分类、页脚说明。
 * 最新时段直接用首页共用的总览（不重复请求）；翻过的时段按需再取。换号时由外层的 key 整体重置。
 */
export function V3Section({
  live,
  locale,
  onReportIssue,
  jump,
}: {
  live: V3StatusData;
  locale: string;
  onReportIssue?: (name: string) => void;
  jump?: V3JumpRequest;
}) {
  const { t } = useTranslation();
  const nav = useV3Window(live, jump);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const toggle = (id: number) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const shown = nav.shown;
  const configured = live.featured !== null || live.categories.length > 0;
  const filtered = filterV3Categories(shown.categories, query);
  const errorText = t(`${P}.windowLoadFailed`, {
    error: relayErrorMessage(t, nav.error),
  });

  const list =
    filtered.length > 0 ? (
      <V3StatusView
        categories={filtered}
        cellContext={{
          windowStart: shown.window.start,
          intervalMinutes: shown.intervalMinutes,
          minRequests: shown.minRequests,
          live: nav.latest,
        }}
        collapsed={collapsed}
        onToggle={toggle}
        onReportIssue={nav.latest ? onReportIssue : undefined}
      />
    ) : shown.categories.length > 0 ? (
      <div className="lk-row flex flex-wrap items-center gap-2 rounded-[20px] p-4 text-[13px] text-[var(--lk-ink-2)]">
        <span>{t(`${P}.noMatch`, { query: query.trim() })}</span>
        <PillButton size="sm" variant="link" onClick={() => setQuery("")}>
          {t(`${P}.clearSearch`)}
        </PillButton>
      </div>
    ) : (
      <V3EmptyRow />
    );

  return (
    <div className="flex flex-col gap-4">
      {!configured && <V3EmptyRow />}
      {live.featured && (
        <V3FeaturedCard
          featured={live.featured}
          live={live}
          locale={locale}
          onReportIssue={onReportIssue}
        />
      )}
      {live.categories.length > 0 &&
        (nav.errorNoData ? (
          <div className="lk-row flex flex-wrap items-center gap-2 rounded-[20px] p-4">
            <p className="m-0 min-w-0 flex-1 text-[13px] text-[var(--lk-ink-1)]">
              {errorText}
            </p>
            <PillButton
              size="sm"
              variant="outline"
              icon={RotateCw}
              loading={nav.fetching}
              onClick={nav.retry}
            >
              {t("luchikey.status.retry")}
            </PillButton>
            <PillButton size="sm" variant="link" onClick={nav.backToLatest}>
              {t(`${P}.backToLatest`)}
            </PillButton>
          </div>
        ) : (
          <>
            <V3WindowNav
              shown={shown}
              latest={nav.latest}
              canPage={nav.canPage}
              fetching={nav.fetching}
              locale={locale}
              onOlder={nav.goOlder}
              onNewer={nav.goNewer}
              onBackToLatest={nav.backToLatest}
            />
            {nav.errorWithData && (
              <FormErrorAlert>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{errorText}</span>
                  <PillButton
                    size="sm"
                    variant="outline"
                    icon={RotateCw}
                    loading={nav.fetching}
                    onClick={nav.retry}
                  >
                    {t("luchikey.status.retry")}
                  </PillButton>
                </div>
              </FormErrorAlert>
            )}
            <div className="flex justify-start">
              <V3SearchBox query={query} onQueryChange={setQuery} />
            </div>
            <div
              aria-busy={nav.busy || undefined}
              className={cn(
                "motion-safe:transition-opacity",
                nav.busy && "opacity-60",
              )}
            >
              {list}
            </div>
          </>
        ))}
      <p className="m-0 whitespace-pre-line text-pretty text-[12px] text-[var(--lk-ink-3)]">
        {live.footerNote.trim() ? live.footerNote : t(`${P}.defaultFooter`)}
      </p>
    </div>
  );
}

function V3EmptyRow() {
  const { t } = useTranslation();
  return (
    <div className="lk-row rounded-[20px] p-4 text-[13px] text-[var(--lk-ink-2)]">
      {t(`${P}.empty`)}
    </div>
  );
}
