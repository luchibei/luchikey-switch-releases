import { isRelayError } from "@/lib/api/relayAccount";
import type { Page } from "@/lib/api/relayGateway";
import type { UsageLog } from "@/lib/api/relayUsage";
import { localDaySpan, type DateSpan } from "./usageRange";

/**
 * 用量明细导出成 CSV（和网页控制台的列一样，表格软件直接打开）：开头带 UTF-8 BOM，
 * 文字以 `= + - @` 等开头的加单引号（防公式注入）；Type 写成控制台那样（Stream、WS……），
 * 计费方式写成本地化的名字。一页一页地取（每页 1000 条，从旧到新：导出途中新来的请求排在
 * 后面，不会把前面读过的挤到下一页重复出现；按 id 去重兜底），被限流时按网关说的秒数等一下
 * 再取同一页；文件里从新到旧排。
 */

const BOM = "\uFEFF";
const LINE_END = "\r\n";
/** 文字以这些字符开头时表格软件会当公式 */
const FORMULA_START = /^[\t\r\n ]*[=+\-@\t\r]/;

/** 最多导出多少条（约 100 页；再多请缩短时间段分几次导） */
export const MAX_EXPORT_ROWS = 100_000;
/** 一页被限流后最多重试几次 */
const MAX_RETRIES = 3;
/** 等待秒数的上下限 */
const MIN_WAIT_SECONDS = 1;
const MAX_WAIT_SECONDS = 60;
/** 网关没说等多久时等几秒 */
const DEFAULT_WAIT_SECONDS = 10;

/** 一格：文字要防公式、有逗号 / 引号 / 换行时加引号 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const HEADER = [
  "Time",
  "API Key Name",
  "Model",
  "Reasoning Effort",
  "Inbound Endpoint",
  "IP Address",
  "Type",
  "Billing Mode",
  "Input Tokens",
  "Output Tokens",
  "Cache Read Tokens",
  "Cache Creation Tokens",
  "Rate Multiplier",
  "Billed Cost",
  "Original Cost",
  "First Token (ms)",
  "Duration (ms)",
] as const;

/** 请求方式写成网页控制台导出的样子 */
const TYPE_TEXT: Record<string, string> = {
  cyber: "Cyber",
  live: "Live",
  ws_v2: "WS",
  stream: "Stream",
  sync: "Sync",
};

function typeText(log: Pick<UsageLog, "requestType" | "stream">): string {
  const type = log.requestType?.trim().toLowerCase();
  // 老记录没有 request_type（或是 unknown）：按 stream 判断
  if (!type || type === "unknown") return log.stream ? "Stream" : "Sync";
  return TYPE_TEXT[type] ?? "Unknown";
}

/** 计费方式的名字（没有时按 tokens，和网页控制台一样） */
export type BillingLabel = (mode: string) => string;

/** 和网页控制台一样：Billed Cost 是扣费金额（退款前），8 位小数 */
function row(log: UsageLog, billingLabel: BillingLabel): string {
  return [
    log.createdAt,
    log.apiKeyName,
    log.model,
    log.reasoningEffort,
    log.endpoint,
    log.ipAddress,
    typeText(log),
    billingLabel(log.billingMode ?? "token"),
    log.inputTokens,
    log.outputTokens,
    log.cacheReadTokens,
    log.cacheCreationTokens,
    log.rateMultiplier,
    log.actualCost.toFixed(8),
    log.totalCost.toFixed(8),
    log.firstTokenMs,
    log.durationMs,
  ]
    .map(csvCell)
    .join(",");
}

export function buildUsageCsv(
  logs: readonly UsageLog[],
  billingLabel: BillingLabel = (mode) => mode,
): string {
  return (
    BOM +
    [HEADER.join(","), ...logs.map((log) => row(log, billingLabel))].join(
      LINE_END,
    ) +
    LINE_END
  );
}

export function usageCsvName(span: DateSpan): string {
  const days = localDaySpan(span);
  return `usage_${days.startDate}_to_${days.endDate}.csv`;
}

export interface ExportProgress {
  /** 已经取到第几页 */
  page: number;
  /** 一共几页（第一页回来之后才知道） */
  pages: number;
}

export interface ExportResult {
  logs: UsageLog[];
  /** 超过上限、后面的没导出 */
  truncated: boolean;
}

export class ExportCancelled extends Error {
  constructor() {
    super("export cancelled");
    this.name = "ExportCancelled";
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ExportCancelled());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ExportCancelled());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

function waitSeconds(error: unknown): number {
  const asked =
    isRelayError(error) && error.retryAfter
      ? error.retryAfter
      : DEFAULT_WAIT_SECONDS;
  return Math.min(MAX_WAIT_SECONDS, Math.max(MIN_WAIT_SECONDS, asked));
}

/** 取一页；被限流时等网关说的秒数再试（最多 3 次） */
async function fetchWithRetry(
  fetchPage: (page: number) => Promise<Page<UsageLog>>,
  page: number,
  signal?: AbortSignal,
): Promise<Page<UsageLog>> {
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw new ExportCancelled();
    try {
      return await fetchPage(page);
    } catch (error) {
      const limited = isRelayError(error) && error.kind === "rateLimited";
      if (!limited || attempt >= MAX_RETRIES) throw error;
      await sleep(waitSeconds(error) * 1000, signal);
    }
  }
}

/** 一页一页地取完（一页接一页，不并发：这组接口限流很紧） */
export async function collectUsage(
  fetchPage: (page: number) => Promise<Page<UsageLog>>,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: ExportProgress) => void;
    maxRows?: number;
  } = {},
): Promise<ExportResult> {
  const maxRows = options.maxRows ?? MAX_EXPORT_ROWS;
  const logs: UsageLog[] = [];
  const seen = new Set<number>();
  let pages = 1;
  for (let page = 1; page <= pages; page += 1) {
    const result = await fetchWithRetry(fetchPage, page, options.signal);
    // 取这一页的时候点了取消：不再往下（也不弹保存对话框）
    if (options.signal?.aborted) throw new ExportCancelled();
    pages = Math.max(1, result.pages);
    // 分页是按偏移量的：途中有新记录时同一条可能出现两次
    for (const log of result.items) {
      if (seen.has(log.id)) continue;
      seen.add(log.id);
      logs.push(log);
    }
    options.onProgress?.({ page, pages });
    if (logs.length >= maxRows) {
      return {
        logs: logs.slice(0, maxRows),
        truncated: logs.length > maxRows || page < pages,
      };
    }
    if (result.items.length === 0) break;
  }
  return { logs, truncated: false };
}
