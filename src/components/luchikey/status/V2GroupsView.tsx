import { useTranslation } from "react-i18next";
import type { V2MatrixData, V2MonitorRange } from "@/lib/api/relayStatus";
import { cn } from "@/lib/utils";
import { V2EmptyState, V2LoadError, type V2EmptyContext } from "./V2Breakdowns";
import { V2HealthLegend, V2MatrixControls } from "./V2MatrixControls";
import { V2MatrixView } from "./V2MatrixView";
import type { V2GroupBy } from "./statusRangeQueries";
import type { V2HealthMode } from "./v2Health";

interface MatrixQuery {
  data?: V2MatrixData;
  isError: boolean;
  isFetching: boolean;
  isPlaceholderData: boolean;
  error: unknown;
  refetch: () => unknown;
}

/**
 * 按分组视图：上方「展示维度」「健康显示」和图例，下面是矩阵。90 分钟、默认维度、无筛选时
 * 直接用首页那份矩阵（`liveMatrix`），其余组合用 `query`。
 */
export function V2GroupsView({
  range,
  liveMatrix,
  query,
  groupBy,
  onGroupByChange,
  mode,
  onModeChange,
  ctx,
  locale,
  onReportIssue,
}: {
  range: V2MonitorRange;
  /** 有值时直接用这份（不再看 query） */
  liveMatrix: V2MatrixData | null;
  query: MatrixQuery;
  groupBy: V2GroupBy;
  onGroupByChange: (value: V2GroupBy) => void;
  mode: V2HealthMode;
  onModeChange: (value: V2HealthMode) => void;
  ctx: V2EmptyContext;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <V2MatrixControls
        groupBy={groupBy}
        onGroupByChange={onGroupByChange}
        mode={mode}
        onModeChange={onModeChange}
      />
      <MatrixBody
        range={range}
        liveMatrix={liveMatrix}
        query={query}
        groupBy={groupBy}
        mode={mode}
        ctx={ctx}
        locale={locale}
        onReportIssue={onReportIssue}
      />
    </div>
  );
}

function MatrixBody({
  range,
  liveMatrix,
  query,
  groupBy,
  mode,
  ctx,
  locale,
  onReportIssue,
}: {
  range: V2MonitorRange;
  liveMatrix: V2MatrixData | null;
  query: MatrixQuery;
  groupBy: V2GroupBy;
  mode: V2HealthMode;
  ctx: V2EmptyContext;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const data = liveMatrix ?? query.data;
  if (!liveMatrix && query.isError && !query.data) {
    return (
      <V2LoadError
        error={query.error}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (!data) {
    return (
      <div
        role="status"
        aria-label={t("luchikey.status.loadingDetail")}
        className="flex flex-col gap-3"
      >
        {[0, 1].map((i) => (
          <div
            key={i}
            className="lk-row h-24 rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }
  const busy = !liveMatrix && query.isPlaceholderData;
  return (
    <div
      aria-busy={busy}
      className={cn(
        "flex flex-col gap-3 motion-safe:transition-opacity",
        busy && "opacity-60",
      )}
    >
      <V2MatrixView
        data={data}
        range={range}
        locale={locale}
        groupBy={groupBy}
        mode={mode}
        empty={<V2EmptyState ctx={ctx} />}
        onReportIssue={onReportIssue}
      />
      <V2HealthLegend />
    </div>
  );
}
