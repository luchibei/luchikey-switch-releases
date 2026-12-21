import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SegmentedSwitch } from "@/components/luchikey/kit";
import { PageTabs } from "@/components/ui/page-tabs";
import {
  V2_MONITOR_RANGES,
  type V2MatrixData,
  type V2MonitorRange,
} from "@/lib/api/relayStatus";
import { usePublicSettings } from "../account/queries";
import { V2BootstrapBanner } from "./V2BootstrapBanner";
import { V2ErrorsList, type V2EmptyContext } from "./V2Breakdowns";
import { V2FilterBar } from "./V2FilterBar";
import { V2GroupsView } from "./V2GroupsView";
import { V2ModelsTable } from "./V2ModelsTable";
import { V2SnapshotTiles } from "./V2SnapshotTiles";
import { V2StatusLine } from "./V2StatusLine";
import { V2TrendView } from "./V2TrendView";
import { V2UsersTable } from "./V2UsersTable";
import { rangeLabel } from "./statusFormat";
import type { GroupImpact } from "./statusImpact";
import {
  DEFAULT_GROUP_BY,
  snapshotRefreshMs,
  useV2Dimensions,
  useV2Errors,
  useV2Models,
  useV2RangeMatrix,
  useV2Snapshot,
  useV2Users,
  v2AnalysisMatrixParams,
  type V2GroupBy,
  type V2TimelineMode,
} from "./statusRangeQueries";
import { useClearGoneGroups } from "./useClearGoneGroups";
import { useV2Filters } from "./useV2Filters";
import { hasV2Filters, modelSelectable, visibleGroups } from "./v2Filters";
import type { V2HealthMode } from "./v2Health";

type V2View = "groups" | "trend" | "models" | "errors" | "users";

function scrollToTop(el: HTMLElement | null) {
  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el?.scrollIntoView?.({
    block: "start",
    behavior: reduced ? "auto" : "smooth",
  });
}

/**
 * 渠道状态 V2 分析：时间范围、平台 / 分组 / 模型筛选、状态行（更新时间、倒计时、覆盖）、
 * 回填横幅、整体指标，以及视图（按分组、趋势、按模型、错误分布，站点没隐藏时还有用户排行）。
 * 90 分钟、默认维度、无筛选的分组数据直接用首页那份（不重复请求），其余组合和视图按需再取。
 */
export function V2Section({
  liveMatrix,
  locale,
  impactByGroupId,
  highlightedGroupId,
  onReportIssue,
}: {
  liveMatrix: V2MatrixData;
  locale: string;
  impactByGroupId?: ReadonlyMap<number, GroupImpact>;
  highlightedGroupId?: number | null;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const topRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<V2MonitorRange>("90m");
  const [chosenView, setView] = useState<V2View>("groups");
  const [groupBy, setGroupBy] = useState<V2GroupBy>(DEFAULT_GROUP_BY);
  const [mode, setMode] = useState<V2HealthMode>("overall");
  const [chosenTimelineMode, setChosenTimelineMode] =
    useState<V2TimelineMode | null>(null);
  const settings = usePublicSettings();
  const showThroughput = settings.data?.channelMonitorHideThroughput === false;
  // 设置读到之前、或站点隐藏排行时没有这一页；停在排行时被隐藏就回到「按分组」
  const showUsers = settings.data?.channelMonitorHideUserRanking === false;
  const view: V2View =
    chosenView === "users" && !showUsers ? "groups" : chosenView;
  const dims = useV2Dimensions(range, true);
  const { filters, settled, setFilters, applyNow, reset } = useV2Filters(
    dims.data,
    Boolean(dims.data) && !dims.isPlaceholderData,
  );
  const filtered = hasV2Filters(settled);
  const snapshot = useV2Snapshot(range, settled, true);
  const timelineMode: V2TimelineMode =
    chosenTimelineMode ??
    (snapshot.data?.config.cardTimelineMode === "samples"
      ? "samples"
      : "windows");
  const useLive =
    range === "90m" &&
    groupBy === DEFAULT_GROUP_BY &&
    !filtered &&
    timelineMode === "windows";
  const matrixParams = v2AnalysisMatrixParams(range, groupBy, settled, {
    recentSamples: timelineMode === "samples",
  });
  const rangeMatrix = useV2RangeMatrix(
    range,
    matrixParams,
    view === "groups" && !useLive,
  );
  const models = useV2Models(range, settled, view === "models");
  const errors = useV2Errors(range, settled, view === "errors");
  const users = useV2Users(range, settled, view === "users");
  const availableGroupIds = useMemo(
    () =>
      dims.data && !dims.isPlaceholderData
        ? dims.data.groups.map((g) => g.id)
        : undefined,
    [dims.data, dims.isPlaceholderData],
  );
  const notice = useClearGoneGroups(
    [
      snapshot.error,
      rangeMatrix.error,
      models.error,
      errors.error,
      users.error,
    ],
    settled,
    applyNow,
    availableGroupIds,
  );

  const bootstrapping = Boolean(snapshot.data?.coverage.bootstrap?.active);
  const ctx: V2EmptyContext = useMemo(
    () => ({
      range,
      filtered,
      bootstrapping,
      onReset: reset,
    }),
    [range, filtered, bootstrapping, reset],
  );
  const onlyModel =
    settled.platforms.length === 1 && settled.models.length === 1
      ? `${settled.platforms[0]}:${settled.models[0]}`
      : null;
  const drill = useCallback(
    (platform: string, model: string) => {
      if (!modelSelectable(model)) return;
      const allowed = dims.data ? visibleGroups(dims.data, [platform]) : [];
      applyNow({
        platforms: [platform],
        groupIds: settled.groupIds.filter((id) =>
          allowed.some((g) => g.id === id),
        ),
        models: [model],
      });
      setView("groups");
      scrollToTop(topRef.current);
    },
    [dims.data, settled.groupIds, applyNow],
  );

  return (
    <div ref={topRef} className="flex scroll-mt-4 flex-col gap-4">
      <PageTabs<V2View>
        aria-label={t("luchikey.status.views.label")}
        idPrefix="lk-status-v2-view"
        controls="lk-status-v2-panel"
        value={view}
        onValueChange={setView}
        items={[
          { value: "groups", label: t("luchikey.status.views.groups") },
          { value: "trend", label: t("luchikey.statusV2.views.trend") },
          { value: "models", label: t("luchikey.status.views.models") },
          { value: "errors", label: t("luchikey.status.views.errors") },
          ...(showUsers
            ? [
                {
                  value: "users" as const,
                  label: t("luchikey.statusV2.views.users"),
                },
              ]
            : []),
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedSwitch<V2MonitorRange>
          ariaLabel={t("luchikey.status.range.label")}
          value={range}
          onChange={setRange}
          busyValue={
            snapshot.isFetching || rangeMatrix.isFetching ? range : null
          }
          options={V2_MONITOR_RANGES.map((value) => ({
            value,
            label: rangeLabel(t, value),
          }))}
        />
      </div>
      <V2FilterBar
        filters={filters}
        onChange={setFilters}
        onReset={reset}
        dimensions={dims}
      />
      {notice && (
        <p
          role="status"
          className="m-0 rounded-2xl bg-[var(--lk-notice-bg)] px-4 py-2 text-[12.5px] text-[var(--lk-ink-2)]"
        >
          {notice}
        </p>
      )}
      <V2StatusLine
        snapshot={snapshot}
        intervalMs={snapshotRefreshMs(range, snapshot.data)}
        locale={locale}
      />
      <V2BootstrapBanner coverage={snapshot.data?.coverage} />
      <V2SnapshotTiles
        query={snapshot}
        range={range}
        filtered={filtered}
        showThroughput={showThroughput}
      />

      <div
        id="lk-status-v2-panel"
        role="tabpanel"
        aria-labelledby={`lk-status-v2-view-${view}`}
        className="flex flex-col gap-4"
      >
        {view === "groups" && (
          <V2GroupsView
            range={range}
            liveMatrix={useLive ? liveMatrix : null}
            query={rangeMatrix}
            groupBy={groupBy}
            onGroupByChange={setGroupBy}
            mode={mode}
            onModeChange={setMode}
            timelineMode={timelineMode}
            onTimelineModeChange={setChosenTimelineMode}
            impactByGroupId={impactByGroupId}
            highlightedGroupId={highlightedGroupId}
            ctx={ctx}
            locale={locale}
            onReportIssue={onReportIssue}
          />
        )}
        {view === "trend" && (
          <V2TrendView
            query={snapshot}
            range={range}
            locale={locale}
            ctx={ctx}
          />
        )}
        {view === "models" && (
          <V2ModelsTable
            query={models}
            ctx={ctx}
            showThroughput={showThroughput}
            onlyModel={onlyModel}
            onDrill={drill}
          />
        )}
        {view === "users" && (
          <V2UsersTable
            query={users}
            ctx={ctx}
            showThroughput={showThroughput}
          />
        )}
        {view === "errors" && (
          <V2ErrorsList
            query={errors}
            ctx={ctx}
            hasSamples={
              snapshot.isPlaceholderData
                ? undefined
                : snapshot.data?.metrics.hasSamples
            }
          />
        )}
      </div>
    </div>
  );
}
