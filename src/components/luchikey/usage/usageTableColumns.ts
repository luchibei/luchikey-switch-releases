import type { UsageSortField } from "@/lib/api/relayUsage";

export type UsageColumnId =
  | "time"
  | "model"
  | "key"
  | "group"
  | "type"
  | "billing"
  | "tokens"
  | "cost"
  | "latency"
  | "reasoning"
  | "endpoint"
  | "ip"
  | "userAgent";

export interface UsageColumnDef {
  id: UsageColumnId;
  labelKey: string;
  /** 固定列不可隐藏（时间、模型、费用） */
  fixed?: boolean;
  /** 可服务端排序的列 */
  sortField?: UsageSortField;
  defaultOrder?: "asc" | "desc";
  align?: "start" | "end";
}

export const USAGE_TABLE_COLUMNS: readonly UsageColumnDef[] = [
  {
    id: "time",
    labelKey: "luchikey.usageDetail.table.time",
    fixed: true,
    sortField: "created_at",
    defaultOrder: "desc",
  },
  {
    id: "model",
    labelKey: "luchikey.usageDetail.table.model",
    fixed: true,
    sortField: "model",
    defaultOrder: "asc",
  },
  { id: "key", labelKey: "luchikey.usageDetail.table.key" },
  { id: "group", labelKey: "luchikey.usageDetail.table.group" },
  { id: "type", labelKey: "luchikey.usageDetail.table.type" },
  { id: "billing", labelKey: "luchikey.usageDetail.table.billing" },
  { id: "tokens", labelKey: "luchikey.usageDetail.table.tokens" },
  {
    id: "cost",
    labelKey: "luchikey.usageDetail.table.cost",
    fixed: true,
    sortField: "actual_cost",
    defaultOrder: "desc",
    align: "end",
  },
  { id: "latency", labelKey: "luchikey.usageDetail.table.latency" },
  { id: "reasoning", labelKey: "luchikey.usageDetail.table.reasoning" },
  { id: "endpoint", labelKey: "luchikey.usageDetail.table.endpoint" },
  { id: "ip", labelKey: "luchikey.usageDetail.table.ip" },
  { id: "userAgent", labelKey: "luchikey.usageDetail.table.userAgent" },
];

export const DEFAULT_HIDDEN_USAGE_COLUMNS: readonly UsageColumnId[] = [
  "reasoning",
  "endpoint",
  "ip",
  "userAgent",
];

const TOGGLEABLE_IDS = new Set<string>(
  USAGE_TABLE_COLUMNS.filter((c) => !c.fixed).map((c) => c.id),
);

export const USAGE_TABLE_COLUMNS_STORAGE_KEY = "luchikey-usage-table-columns";

export function readHiddenUsageColumns(): UsageColumnId[] {
  try {
    const raw = window.localStorage.getItem(USAGE_TABLE_COLUMNS_STORAGE_KEY);
    if (!raw) return [...DEFAULT_HIDDEN_USAGE_COLUMNS];
    const parsed = JSON.parse(raw) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as { hidden?: unknown }).hidden)
    ) {
      return [...DEFAULT_HIDDEN_USAGE_COLUMNS];
    }
    return (parsed as { hidden: unknown[] }).hidden.filter(
      (id): id is UsageColumnId =>
        typeof id === "string" && TOGGLEABLE_IDS.has(id),
    );
  } catch {
    return [...DEFAULT_HIDDEN_USAGE_COLUMNS];
  }
}

export function writeHiddenUsageColumns(
  hidden: readonly UsageColumnId[],
): void {
  try {
    const filtered = hidden.filter((id) => TOGGLEABLE_IDS.has(id));
    window.localStorage.setItem(
      USAGE_TABLE_COLUMNS_STORAGE_KEY,
      JSON.stringify({ hidden: filtered }),
    );
  } catch {
    // 忽略存储异常
  }
}
