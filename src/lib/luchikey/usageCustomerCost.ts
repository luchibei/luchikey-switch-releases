import type { CustomerCostDetails, UsageLog } from "@/lib/api/relayUsage";
import { pricePerMillion } from "./usageFormat";
import { billedServiceTier } from "./usageTier";

export interface CustomerCachePriceRow {
  kind: string;
  tokens: number;
  unitPrice: number | null;
}

const VALID_CACHE_KINDS = new Set([
  "read",
  "read_image",
  "write",
  "write_5m",
  "write_30m",
  "write_1h",
  "write_12h",
]);

function isFiniteNonNeg(v: number | null | undefined): v is number {
  return v !== null && v !== undefined && Number.isFinite(v) && v >= 0;
}

function isFinitePos(v: number | null | undefined): v is number {
  return v !== null && v !== undefined && Number.isFinite(v) && v > 0;
}

export function closeMoney(a: number, b: number): boolean {
  return Math.abs(a - b) <= 5.00001e-9 + Math.abs(b) * 1e-12;
}

export function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-10 + Math.abs(b) * 1e-12;
}

function validateCacheDetails(
  details: CustomerCostDetails,
  log: Pick<UsageLog, "cacheReadTokens" | "cacheCreationTokens">,
): boolean {
  const rows = details.cache_cost_details;
  if (rows === undefined) return true;
  const seenKinds = new Set<string>();
  let readTokens = 0;
  let writeTokens = 0;

  for (const row of rows) {
    if (!VALID_CACHE_KINDS.has(row.kind)) return false;
    if (seenKinds.has(row.kind)) return false;
    seenKinds.add(row.kind);

    if (!isFiniteNonNeg(row.tokens)) return false;
    if (row.unit_price !== null && !isFiniteNonNeg(row.unit_price)) {
      return false;
    }
    if (row.kind === "read" || row.kind === "read_image") {
      readTokens += row.tokens;
    } else {
      writeTokens += row.tokens;
    }
  }

  if (rows.length > 0) {
    if (!close(readTokens, log.cacheReadTokens)) return false;
    if (!close(writeTokens, log.cacheCreationTokens)) return false;
  }
  return true;
}

/**
 * 校验并返回下单/结算时保存的客户费用快照；无效或缺失返回 null。
 * 绝不读取当前分组或目录价格。
 */
export function customerCostSnapshot(
  log: Pick<
    UsageLog,
    | "customerCostDetails"
    | "serviceTier"
    | "billingTier"
    | "totalCost"
    | "actualCost"
    | "cacheReadTokens"
    | "cacheCreationTokens"
  >,
): CustomerCostDetails | null {
  const d = log.customerCostDetails;
  if (!d) return null;

  if (
    !isFiniteNonNeg(d.input_cost) ||
    !isFiniteNonNeg(d.output_cost) ||
    !isFiniteNonNeg(d.image_input_cost) ||
    !isFiniteNonNeg(d.image_output_cost) ||
    !isFiniteNonNeg(d.cache_creation_cost) ||
    !isFiniteNonNeg(d.cache_read_cost) ||
    !isFiniteNonNeg(d.total_cost) ||
    !isFiniteNonNeg(d.actual_cost) ||
    !isFiniteNonNeg(d.multiplier)
  ) {
    return null;
  }

  if (!closeMoney(d.total_cost, log.totalCost)) return null;
  if (!closeMoney(d.actual_cost, log.actualCost)) return null;

  const sumComponents =
    d.input_cost +
    d.output_cost +
    d.image_input_cost +
    d.image_output_cost +
    d.cache_creation_cost +
    d.cache_read_cost;

  if (d.version === 4) {
    const pp = d.probe_penalty;
    if (!pp) return null;
    if (
      !isFiniteNonNeg(pp.minimum_charge) ||
      !isFiniteNonNeg(pp.adjustment) ||
      !isFiniteNonNeg(pp.actual_cost) ||
      !isFiniteNonNeg(pp.original_output_tokens) ||
      !isFiniteNonNeg(pp.billing_output_tokens) ||
      !isFiniteNonNeg(pp.output_token_price)
    ) {
      return null;
    }
    if (!closeMoney(pp.actual_cost, d.actual_cost)) return null;
    if (!validateCacheDetails(d, log)) return null;
    return d;
  }

  if (d.version !== 1 && d.version !== 2 && d.version !== 3) {
    return null;
  }

  const billedTier = billedServiceTier(log);
  const freePriority = billedTier === "priority" && d.free_fast;
  const freeUltrafast = billedTier === "ultrafast" && d.free_ultrafast;
  const v3StandardMin =
    d.version === 3 &&
    (billedTier === "standard" || billedTier === null) &&
    isFinitePos(d.image_minimum_charge);

  if (!freePriority && !freeUltrafast && !v3StandardMin) {
    return null;
  }

  if (v3StandardMin) {
    const adj = d.image_minimum_charge_adjustment ?? 0;
    if (!isFiniteNonNeg(adj)) return null;
    if (!closeMoney(d.total_cost, sumComponents + adj)) return null;
  } else {
    if (!closeMoney(d.total_cost, sumComponents)) return null;
  }

  if ((d.version === 2 || d.version === 3) && !validateCacheDetails(d, log)) {
    return null;
  }

  return d;
}

/** 存在快照对象但无法通过校验（无法还原当时报价与单价） */
export function customerCostsUnknown(
  log: Parameters<typeof customerCostSnapshot>[0],
): boolean {
  return log.customerCostDetails !== null && customerCostSnapshot(log) === null;
}

/** 缓存单价明细行（按快照或回退到普通记录的读写缓存均价） */
export function customerCachePrices(
  log: Pick<
    UsageLog,
    | "customerCostDetails"
    | "serviceTier"
    | "billingTier"
    | "totalCost"
    | "actualCost"
    | "cacheReadTokens"
    | "cacheReadCost"
    | "cacheCreationTokens"
    | "cacheCreationCost"
    | "cacheCreation"
  >,
): CustomerCachePriceRow[] {
  if (customerCostsUnknown(log)) return [];
  const snap = customerCostSnapshot(log);

  if (snap) {
    if (snap.cache_cost_details !== undefined) {
      return snap.cache_cost_details
        .filter((row) => (row.tokens ?? 0) > 0)
        .map((row) => ({
          kind: row.kind,
          tokens: row.tokens ?? 0,
          unitPrice: row.unit_price,
        }));
    }
    if (snap.version === 1) {
      const rows: CustomerCachePriceRow[] = [];
      if (log.cacheReadTokens > 0) {
        rows.push({
          kind: "read",
          tokens: log.cacheReadTokens,
          unitPrice: null,
        });
      }
      const buckets: Array<[string, number]> = [
        ["write_5m", log.cacheCreation.m5],
        ["write_30m", log.cacheCreation.m30],
        ["write_1h", log.cacheCreation.h1],
        ["write_12h", log.cacheCreation.h12],
      ];
      let hasBucket = false;
      for (const [kind, tokens] of buckets) {
        if (tokens > 0) {
          hasBucket = true;
          rows.push({ kind, tokens, unitPrice: null });
        }
      }
      if (!hasBucket && log.cacheCreationTokens > 0) {
        rows.push({
          kind: "write",
          tokens: log.cacheCreationTokens,
          unitPrice: null,
        });
      }
      return rows;
    }
    return [];
  }

  const rows: CustomerCachePriceRow[] = [];
  if (log.cacheReadTokens > 0) {
    rows.push({
      kind: "read",
      tokens: log.cacheReadTokens,
      unitPrice: pricePerMillion(log.cacheReadCost, log.cacheReadTokens),
    });
  }
  if (log.cacheCreationTokens > 0) {
    rows.push({
      kind: "write",
      tokens: log.cacheCreationTokens,
      unitPrice: pricePerMillion(
        log.cacheCreationCost,
        log.cacheCreationTokens,
      ),
    });
  }
  return rows;
}
