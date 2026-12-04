import type { StatusStripCell } from "@/components/luchikey/kit";
import type { UnifiedChannelHealth } from "@/lib/api/relayStatus";
import {
  formatV3Bucket,
  formatV3Rate,
  formatV3Slot,
  v3CellStart,
  type V3Component,
} from "./v3Format";

type Translate = (key: string, options?: Record<string, unknown>) => string;
type V3Cell = NonNullable<V3Component["cells"][number]>;

const P = "luchikey.status.v3";

/** 网关的错误分类（未知分类用 other，不显示原始代码） */
const ERROR_CATEGORIES = new Set([
  "content_policy",
  "authentication",
  "context_limit",
  "invalid_request",
  "model_unsupported",
  "group_access",
  "quota_or_balance",
  "account_pool_unavailable",
  "rate_or_capacity",
  "timeout",
  "transport_or_stream",
  "upstream_forbidden",
  "not_found",
  "client_cancelled",
  "upstream_5xx",
  "internal",
  "other",
]);

/** 错误分类的短标签：未知或缺失时「其他」 */
export function v3ErrorLabel(t: Translate, code?: string | null): string {
  const key = code && ERROR_CATEGORIES.has(code) ? code : "other";
  return t(`luchikey.status.errorCategory.${key}`);
}

/** 组件 / 格子状态的文字：正常、性能下降、服务异常、暂无近期数据 */
export function v3HealthText(t: Translate, health: UnifiedChannelHealth) {
  return health === "unknown"
    ? t(`${P}.componentStatus.unknown`)
    : t(`${P}.cellStatus.${health}`);
}

export interface V3CellContext {
  windowStart: string;
  intervalMinutes: number;
  minRequests: number;
  /** 置顶卡片或正在看最新时段：最后一格请求不足时算「还在统计中」 */
  live: boolean;
}

function cellNote(
  t: Translate,
  cell: V3Cell | null,
  collecting: boolean,
  min: number,
): string | null {
  if (collecting) return t(`${P}.collecting`);
  if (!cell) return null;
  if (cell.insufficient) return t(`${P}.insufficientNote`, { min });
  if (cell.health !== "down" && cell.health !== "degraded") return null;
  if (cell.topError) return v3ErrorLabel(t, cell.topError);
  return cell.health === "degraded" ? t(`${P}.slowNote`) : null;
}

function cellDetail(t: Translate, cell: V3Cell | null, note: string | null) {
  const status = !cell
    ? t(`${P}.cellStatus.empty`)
    : cell.insufficient
      ? t(`${P}.cellStatus.insufficient`)
      : v3HealthText(t, cell.health);
  const judged = cell !== null && !cell.insufficient;
  return [
    status,
    judged
      ? t(`${P}.successRate`, { value: formatV3Rate(cell.successRate) })
      : null,
    cell?.ttftP50Ms
      ? t(`${P}.ttftP50`, { value: formatV3Bucket(cell.ttftP50Ms) })
      : null,
    cell?.probed && cell.probeLatencyMs
      ? t("luchikey.status.probedBadge", {
          ms: Math.round(cell.probeLatencyMs),
        })
      : null,
    note,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 一个组件的状态条：时段、状态、成功率、首 Token 桶、探测、说明（照网页 StatusPage.vue:215-252） */
export function buildV3Cells(
  t: Translate,
  comp: V3Component,
  ctx: V3CellContext,
): StatusStripCell[] {
  const last = comp.cells.length - 1;
  return comp.cells.map((cell, idx) => {
    const start =
      cell?.start || v3CellStart(ctx.windowStart, idx, ctx.intervalMinutes);
    const collecting =
      ctx.live && idx === last && (cell === null || cell.insufficient);
    const note = cellNote(t, cell, collecting, ctx.minRequests);
    return {
      key: `${start ?? "slot"}-${idx}`,
      state: cell ? cell.health : "unknown",
      label: start ? formatV3Slot(start, ctx.intervalMinutes) : "—",
      detail: cellDetail(t, cell, note),
      pulse: collecting,
    };
  });
}
