import { isRelayError } from "@/lib/api/relayAccount";
import type { Page } from "@/lib/api/relayGateway";
import type { UsageExportLog } from "@/lib/api/relayUsage";
import { ExportCancelled, csvCell } from "@/lib/luchikey/usageCsv";
import { netCost } from "@/lib/luchikey/usageFormat";

/**
 * 用量明细导出 CSV，列和数字格式与网页控制台（网关 334db3191 的 UsageView 导出）一致：
 * 比原来的 17 列多了 Cache Rate（站点给用户看缓存命中率时）、Image Count、Image Size、
 * Refund Status、Refunded Amount、Net Billed Cost，以及 Upstream Response Model（站点给用户看
 * 上游回应模型时，排在 Model 后面）。
 *
 * 省内存：一页取回来就转成 CSV 行（只留字符串，不留整条记录），边取边算字节数，超过上限
 * 立刻停，不会先攒 10 万条再发现文件太大。
 */

const BOM = "﻿";
const LINE_END = "\r\n";
/** 最多导出多少条（和 usageCsv 一样） */
export const MAX_EXPORT_ROWS = 100_000;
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
    ...(columns.cacheRate ? ["Cache Rate"] : []),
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

/** 一行（不带换行） */
export function exportRow(
  log: UsageExportLog,
  columns: ExportColumns,
  labels: ExportLabels,
): string {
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
    ...(columns.cacheRate ? [formatCacheRate(log)] : []),
    log.rateMultiplier,
    log.actualCost.toFixed(8),
    log.totalCost.toFixed(8),
    log.firstTokenMs,
    log.durationMs,
    ...imageCells(log, labels),
    log.refundStatus ?? "",
    log.refundedAmount !== null ? log.refundedAmount.toFixed(8) : "",
    netCost(log).toFixed(8),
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

type FetchPage = (page: number) => Promise<Page<UsageExportLog>>;

/** 取一页；被限流时等网关说的秒数再试（最多 3 次） */
async function fetchWithRetry(
  fetchPage: FetchPage,
  page: number,
  signal?: AbortSignal,
): Promise<Page<UsageExportLog>> {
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

export interface BuildOptions {
  columns: ExportColumns;
  labels: ExportLabels;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
  maxRows?: number;
  maxBytes?: number;
}

/**
 * 一页一页地取（从旧到新、不并发；按 id 去重），边取边转成 CSV 行；返回从新到旧排好的文件。
 * 没有记录时 rows=0。超过字节上限抛 ExportTooLarge，取消抛 ExportCancelled。
 */
export async function buildUsageExport(
  fetchPage: FetchPage,
  options: BuildOptions,
): Promise<CsvExport> {
  const maxRows = options.maxRows ?? MAX_EXPORT_ROWS;
  const maxBytes = options.maxBytes ?? MAX_CSV_BYTES;
  const header = exportHeader(options.columns).map(csvCell).join(",");
  const lines: string[] = [];
  const seen = new Set<number>();
  let bytes = byteLength(BOM + header + LINE_END);
  let pages = 1;
  let truncated = false;
  for (let page = 1; page <= pages; page += 1) {
    const result = await fetchWithRetry(fetchPage, page, options.signal);
    if (options.signal?.aborted) throw new ExportCancelled();
    pages = Math.max(1, result.pages);
    for (const log of result.items) {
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
    options.onProgress?.({ page, pages });
    if (truncated || (lines.length >= maxRows && page < pages)) {
      truncated = true;
      break;
    }
    if (result.items.length === 0) break;
  }
  if (lines.length === 0) return { csv: "", rows: 0, truncated: false };
  // 文件里从新到旧排
  const body = lines.reverse().join(LINE_END);
  return {
    csv: BOM + header + LINE_END + body + LINE_END,
    rows: lines.length,
    truncated,
  };
}
