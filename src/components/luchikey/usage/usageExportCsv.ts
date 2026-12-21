import { isRelayError } from "@/lib/api/relayAccount";
import type { Page } from "@/lib/api/relayGateway";
import type {
  ErrorRequest,
  UsageExportLog,
  UsageListCursor,
} from "@/lib/api/relayUsage";
import { ExportCancelled, csvCell } from "@/lib/luchikey/usageCsv";
import { customerCostSnapshot } from "@/lib/luchikey/usageCustomerCost";
import { netCost } from "@/lib/luchikey/usageFormat";
import {
  CLIENT_DISCONNECTED_STATUS_CODE,
  FALLBACK_UPSTREAM_MSG,
  sanitizeClientVisibleErrorText,
  sanitizeClientVisiblePlatform,
} from "./usageText";

/**
 * 用量明细 & 错误请求导出 CSV，列顺序与数字格式对齐 live Web Console (`UsageView.vue:1165-1350`)：
 * - 补齐 12 个缺失列：`Cache Creation 5m/1h Tokens`、`Service Tier`、`Image Size Source/Breakdown`、
 *   `Image Input/Output Tokens`、`Image Minimum Charge`、`Usage ID`、`Request ID`、`API Key ID`、`Group ID`
 * - `Original Cost` 优先取 `customerCostSnapshot(log)?.total_cost ?? log.totalCost`
 * - 支持稳定游标分页 (`export_by_id=true&export_before_id=<cursor>`)，避免导出中新增请求造成重复/漏行
 * - 支持错误请求列表导出 CSV（经过第三方供应商泄露清洗）
 */

const BOM = "\uFEFF";
const LINE_END = "\r\n";
/** 最多导出多少条（和 usageCsv 一样） */
export const MAX_EXPORT_ROWS = 100_000;
/** 错误请求导出默认最多 50 页（对齐 UsageView.vue:1267） */
export const MAX_ERROR_EXPORT_PAGES = 50;
/** 与 Rust 端 `MAX_CSV_BYTES` 保持一致（64 MiB） */
export const MAX_CSV_BYTES = 64 * 1024 * 1024;
const MAX_RETRIES = 3;
const MIN_WAIT_SECONDS = 1;
const MAX_WAIT_SECONDS = 60;
const DEFAULT_WAIT_SECONDS = 10;

export interface ExportColumns {
  /** 站点允许用户看缓存命中率 */
  cacheRate: boolean;
  /** 站点允许用户看上游回应的模型 */
  upstreamModel: boolean;
}

export interface ExportLabels {
  /** 计费方式的本地化名字 */
  billingMode: (mode: string) => string;
  /** 图片尺寸没记录时 */
  imageSizeNotRecorded: string;
  /** 历史上的非标准尺寸前缀 */
  imageSizeLegacy: string;
}

export function exportHeader(columns: ExportColumns): string[] {
  return [
    "Time",
    "API Key Name",
    "Model",
    ...(columns.upstreamModel ? ["Upstream Response Model"] : []),
    "Reasoning Effort",
    "Inbound Endpoint",
    "IP Address",
    "Type",
    "Billing Mode",
    "Input Tokens",
    "Output Tokens",
    "Cache Read Tokens",
    "Cache Creation Tokens",
    "Cache Creation 5m Tokens",
    "Cache Creation 1h Tokens",
    ...(columns.cacheRate ? ["Cache Rate"] : []),
    "Service Tier",
    "Rate Multiplier",
    "Billed Cost",
    "Original Cost",
    "First Token (ms)",
    "Duration (ms)",
    "Image Count",
    "Image Size",
    "Refund Status",
    "Refunded Amount",
    "Net Billed Cost",
    "Image Size Source",
    "Image Size Breakdown",
    "Image Input Tokens",
    "Image Output Tokens",
    "Image Minimum Charge",
    "Usage ID",
    "Request ID",
    "API Key ID",
    "Group ID",
  ];
}

const TYPE_TEXT: Record<string, string> = {
  cyber: "Cyber",
  live: "Live",
  ws_v2: "WS",
  stream: "Stream",
  sync: "Sync",
};

function typeText(log: UsageExportLog): string {
  const type = log.requestType?.trim().toLowerCase();
  if (!type || type === "unknown") return log.stream ? "Stream" : "Sync";
  return TYPE_TEXT[type] ?? "Unknown";
}

/** 显示用的计费方式（网页的 getDisplayBillingMode：有图片又没写计费方式的算按张） */
export function displayBillingMode(log: UsageExportLog): string {
  const mode = log.billingMode;
  if (mode === "video" || mode === "token") return mode;
  if (log.imageCount > 0 && !mode) return "image";
  return mode ?? "token";
}

/** 每条的缓存命中率：读缓存 ÷（输入 + 读缓存 + 写缓存），写法和网页一样；不适用时 "" */
export function formatCacheRate(
  log: Pick<
    UsageExportLog,
    "inputTokens" | "cacheReadTokens" | "cacheCreationTokens"
  >,
): string {
  const input = log.inputTokens;
  const read = log.cacheReadTokens;
  const write = log.cacheCreationTokens;
  if (![input, read, write].every((v) => Number.isFinite(v) && v >= 0)) {
    return "";
  }
  const total = input + read + write;
  if (total <= 0) return "";
  const rate = read / total;
  if (rate === 0) return "0%";
  const rounded = Math.round(rate * 1000) / 10;
  if (rounded <= 0) return "<0.1%";
  if (rounded >= 100) return "100%";
  return `${rounded.toFixed(1)}%`;
}

const STANDARD_IMAGE_SIZES = new Set(["1K", "2K", "4K", "mixed"]);

function imageSizeText(log: UsageExportLog, labels: ExportLabels): string {
  const size = log.imageSize?.trim() ?? "";
  if (!size) return labels.imageSizeNotRecorded;
  if (STANDARD_IMAGE_SIZES.has(size)) return size;
  return `${labels.imageSizeLegacy}: ${size}`;
}

function imageCells(log: UsageExportLog, labels: ExportLabels) {
  const isImage = displayBillingMode(log) === "image";
  return [
    log.imageCount > 0 || isImage ? log.imageCount : "",
    log.imageCount > 0 || log.imageSize || isImage
      ? imageSizeText(log, labels)
      : "",
  ];
}

function formatImageSizeBreakdown(log: UsageExportLog): string {
  if (!log.imageSizeBreakdown) return "";
  const entries = Object.entries(log.imageSizeBreakdown).filter(
    ([k, v]) => k.trim() !== "" && Number.isFinite(v) && v > 0,
  );
  if (entries.length === 0) return "";
  return entries.map(([size, count]) => `${size}×${count}`).join(", ");
}

/** 一行（不带换行） */
export function exportRow(
  log: UsageExportLog,
  columns: ExportColumns,
  labels: ExportLabels,
): string {
  const snap = customerCostSnapshot(log);
  const originalCost = snap?.total_cost ?? log.totalCost;
  const minCharge = log.customerCostDetails?.image_minimum_charge;
  return [
    log.createdAt,
    log.apiKeyName,
    log.model,
    ...(columns.upstreamModel ? [log.upstreamResponseModel ?? ""] : []),
    log.reasoningEffort,
    log.endpoint,
    log.ipAddress,
    typeText(log),
    labels.billingMode(displayBillingMode(log)),
    log.inputTokens,
    log.outputTokens,
    log.cacheReadTokens,
    log.cacheCreationTokens,
    log.cacheCreation.m5 || "",
    log.cacheCreation.h1 || "",
    ...(columns.cacheRate ? [formatCacheRate(log)] : []),
    log.serviceTier ?? "",
    log.rateMultiplier,
    log.actualCost.toFixed(8),
    originalCost.toFixed(8),
    log.firstTokenMs,
    log.durationMs,
    ...imageCells(log, labels),
    log.refundStatus ?? "",
    log.refundedAmount !== null ? log.refundedAmount.toFixed(8) : "",
    netCost(log).toFixed(8),
    log.imageSizeSource ?? "",
    formatImageSizeBreakdown(log),
    log.imageInputTokens || "",
    log.imageOutputTokens || "",
    minCharge !== null && minCharge !== undefined && Number.isFinite(minCharge)
      ? minCharge.toFixed(8)
      : "",
    log.id,
    log.requestId || "",
    log.apiKeyId ?? "",
    log.groupId ?? "",
  ]
    .map(csvCell)
    .join(",");
}

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

export interface ExportProgress {
  page: number;
  pages: number;
}

export interface CsvExport {
  /** 完整的 CSV（带 BOM，从新到旧） */
  csv: string;
  rows: number;
  /** 超过条数上限、后面的没导出 */
  truncated: boolean;
}

/** 文件超过字节上限：调用方提示缩短时间段 */
export class ExportTooLarge extends Error {
  constructor() {
    super("export too large");
    this.name = "ExportTooLarge";
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ExportCancelled());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ExportCancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

function waitSeconds(error: unknown): number {
  const asked =
    isRelayError(error) && error.retryAfter
      ? error.retryAfter
      : DEFAULT_WAIT_SECONDS;
  return Math.min(MAX_WAIT_SECONDS, Math.max(MIN_WAIT_SECONDS, asked));
}

type FetchPage<T = UsageExportLog> = (
  page: number,
  cursor?: UsageListCursor,
) => Promise<Page<T>>;

/** 取一页；被限流时等网关说的秒数再试（最多 3 次） */
async function fetchWithRetry<T>(
  fetchPage: FetchPage<T>,
  page: number,
  cursor?: UsageListCursor,
  signal?: AbortSignal,
): Promise<Page<T>> {
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw new ExportCancelled();
    try {
      return await fetchPage(page, cursor);
    } catch (error) {
      const limited = isRelayError(error) && error.kind === "rateLimited";
      if (!limited || attempt >= MAX_RETRIES) throw error;
      await sleep(waitSeconds(error) * 1000, signal);
    }
  }
}

export interface BuildOptions {
  columns: ExportColumns;
  labels: ExportLabels;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
  maxRows?: number;
  maxBytes?: number;
  /** 使用 `export_by_id=true&export_before_id=<id>` 稳定游标分页（从新到旧） */
  useCursor?: boolean;
  pageSize?: number;
}

/**
 * 逐页拉取明细并流式拼装 CSV（按 id 去重）：
 * - `useCursor: true` 时使用 `export_by_id=true` + `export_before_id` 稳定游标分页（已从新到旧，无漂移）
 * - 默认兼容旧版偏移分页（从旧到新拉取后翻转为从新到旧）
 */
export async function buildUsageExport(
  fetchPage: FetchPage<UsageExportLog>,
  options: BuildOptions,
): Promise<CsvExport> {
  const maxRows = options.maxRows ?? MAX_EXPORT_ROWS;
  const maxBytes = options.maxBytes ?? MAX_CSV_BYTES;
  const useCursor = options.useCursor === true;
  const header = exportHeader(options.columns).map(csvCell).join(",");
  const lines: string[] = [];
  const seen = new Set<number>();
  let bytes = byteLength(BOM + header + LINE_END);
  let pages = 1;
  let truncated = false;
  let beforeId: number | null = null;
  const pageSize = options.pageSize ?? 100;

  for (let page = 1; useCursor || page <= pages; page += 1) {
    const cursor: UsageListCursor | undefined = useCursor
      ? { exportById: true, exportBeforeId: beforeId }
      : undefined;
    const result: Page<UsageExportLog> = await fetchWithRetry(
      fetchPage,
      page,
      cursor,
      options.signal,
    );
    if (options.signal?.aborted) throw new ExportCancelled();
    if (!useCursor) {
      pages = Math.max(1, result.pages);
    } else if (page === 1 && result.pages > 0) {
      pages = Math.max(1, result.pages);
    }
    let minIdInPage: number | null = null;
    for (const log of result.items) {
      if (log.id > 0 && (minIdInPage === null || log.id < minIdInPage)) {
        minIdInPage = log.id;
      }
      if (seen.has(log.id)) continue;
      if (lines.length >= maxRows) {
        truncated = true;
        break;
      }
      seen.add(log.id);
      const line = exportRow(log, options.columns, options.labels);
      bytes += byteLength(line) + LINE_END.length;
      if (bytes > maxBytes) throw new ExportTooLarge();
      lines.push(line);
    }
    options.onProgress?.({ page, pages: Math.max(page, pages) });
    if (
      truncated ||
      (lines.length >= maxRows &&
        (useCursor ? result.items.length >= pageSize : page < pages))
    ) {
      truncated = true;
      break;
    }
    if (result.items.length === 0) break;
    if (useCursor) {
      if (result.items.length < pageSize) break;
      if (
        minIdInPage === null ||
        (beforeId !== null && minIdInPage >= beforeId)
      ) {
        break;
      }
      beforeId = minIdInPage;
    }
  }
  if (lines.length === 0) return { csv: "", rows: 0, truncated: false };
  const body = (useCursor ? lines : lines.reverse()).join(LINE_END);
  return {
    csv: BOM + header + LINE_END + body + LINE_END,
    rows: lines.length,
    truncated,
  };
}

export const ERROR_EXPORT_HEADER = [
  "Time",
  "Request ID",
  "API Key",
  "Model",
  "Platform",
  "Endpoint",
  "Status Code",
  "Category",
  "Message",
] as const;

export function errorExportRow(row: ErrorRequest): string {
  const safePlatform = sanitizeClientVisiblePlatform(row.platform) ?? "";
  const safeMessage =
    row.category === "transport_error"
      ? row.statusCode === CLIENT_DISCONNECTED_STATUS_CODE
        ? "Client disconnected"
        : FALLBACK_UPSTREAM_MSG
      : sanitizeClientVisibleErrorText(row.message, row.category);
  return [
    row.createdAt,
    "",
    row.keyName ?? "",
    row.model || "",
    safePlatform,
    row.endpoint ?? "",
    row.statusCode,
    row.category || "",
    safeMessage,
  ]
    .map(csvCell)
    .join(",");
}

export interface BuildErrorExportOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
  maxPages?: number;
  maxRows?: number;
  maxBytes?: number;
}

/** 导出错误请求列表 CSV（对齐 UsageView.vue:1268-1350） */
export async function buildErrorRequestsExport(
  fetchPage: (page: number) => Promise<Page<ErrorRequest>>,
  options: BuildErrorExportOptions = {},
): Promise<CsvExport> {
  const maxPages = options.maxPages ?? MAX_ERROR_EXPORT_PAGES;
  const maxRows = options.maxRows ?? MAX_EXPORT_ROWS;
  const maxBytes = options.maxBytes ?? MAX_CSV_BYTES;
  const header = ERROR_EXPORT_HEADER.map(csvCell).join(",");
  const lines: string[] = [];
  const seen = new Set<number>();
  let bytes = byteLength(BOM + header + LINE_END);
  let pages = 1;
  let truncated = false;

  for (let page = 1; page <= pages && page <= maxPages; page += 1) {
    const result = await fetchWithRetry(
      (p) => fetchPage(p),
      page,
      undefined,
      options.signal,
    );
    if (options.signal?.aborted) throw new ExportCancelled();
    pages = Math.max(1, result.pages);
    for (const item of result.items) {
      if (seen.has(item.id)) continue;
      if (lines.length >= maxRows) {
        truncated = true;
        break;
      }
      seen.add(item.id);
      const line = errorExportRow(item);
      bytes += byteLength(line) + LINE_END.length;
      if (bytes > maxBytes) throw new ExportTooLarge();
      lines.push(line);
    }
    options.onProgress?.({ page, pages: Math.min(pages, maxPages) });
    if (truncated || (page === maxPages && pages > maxPages)) {
      truncated = true;
      break;
    }
    if (result.items.length === 0) break;
  }

  if (lines.length === 0) return { csv: "", rows: 0, truncated: false };
  return {
    csv: BOM + header + LINE_END + lines.join(LINE_END) + LINE_END,
    rows: lines.length,
    truncated,
  };
}
