import { useCallback, useState } from "react";
import { z } from "zod";

export const PRICE_PREFS_STORAGE_KEY = "luchikey.prices.filters.v1";
export const PRICE_CURRENCY_STORAGE_KEY = "luchikey.prices.currency.v1";
export const PRICE_FAVORITES_STORAGE_KEY = "luchikey.prices.favorites.v1";

export type PriceCurrencyOverride = "auto" | "CNY" | "USD";
export type PriceBillingModeFilter =
  | "all"
  | "token"
  | "per_request"
  | "image"
  | "video";
export type PriceSortOption = "default" | "priceAsc" | "priceDesc" | "name";

export interface PricePrefs {
  mode: "byGroup" | "byModel";
  platform: string;
  groupId: number | "all";
  rate: string;
  imageOnly: boolean;
  tokenUnit?: "1M" | "1K";
  billingMode?: PriceBillingModeFilter;
  sortBy?: PriceSortOption;
  favoritesOnly?: boolean;
}

export const DEFAULT_PRICE_PREFS: PricePrefs = {
  mode: "byGroup",
  platform: "all",
  groupId: "all",
  rate: "all",
  imageOnly: false,
};

const RateSchema = z.union([
  z.literal("all"),
  z.string().regex(/^\d+(\.\d{1,4})?$/),
]);

const GroupIdSchema = z.union([z.literal("all"), z.number().int().positive()]);

const PricePrefsSchema = z.object({
  mode: z.enum(["byGroup", "byModel"]).catch(DEFAULT_PRICE_PREFS.mode),
  platform: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .catch(DEFAULT_PRICE_PREFS.platform),
  groupId: GroupIdSchema.catch(DEFAULT_PRICE_PREFS.groupId),
  rate: RateSchema.catch(DEFAULT_PRICE_PREFS.rate),
  imageOnly: z.boolean().catch(DEFAULT_PRICE_PREFS.imageOnly),
  tokenUnit: z.enum(["1M", "1K"]).optional().catch(undefined),
  billingMode: z
    .enum(["all", "token", "per_request", "image", "video"])
    .optional()
    .catch(undefined),
  sortBy: z
    .enum(["default", "priceAsc", "priceDesc", "name"])
    .optional()
    .catch(undefined),
  favoritesOnly: z.boolean().optional().catch(undefined),
});

export function loadPriceCurrencyOverride(): PriceCurrencyOverride {
  try {
    const raw = window.localStorage.getItem(PRICE_CURRENCY_STORAGE_KEY);
    if (raw === "CNY" || raw === "USD" || raw === "auto") return raw;
    return "auto";
  } catch {
    return "auto";
  }
}

export function savePriceCurrencyOverride(value: PriceCurrencyOverride): void {
  try {
    if (value === "auto") {
      window.localStorage.removeItem(PRICE_CURRENCY_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PRICE_CURRENCY_STORAGE_KEY, value);
    }
  } catch {
    // 忽略受限环境写入失败
  }
}

export function loadPriceFavorites(): string[] {
  try {
    const raw = window.localStorage.getItem(PRICE_FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    ).slice(0, 200);
  } catch {
    return [];
  }
}

export function savePriceFavorites(items: readonly string[]): void {
  try {
    window.localStorage.setItem(
      PRICE_FAVORITES_STORAGE_KEY,
      JSON.stringify(items.slice(0, 200)),
    );
  } catch {
    // 忽略受限环境写入失败
  }
}

export function loadPricePrefs(): PricePrefs {
  try {
    const raw = window.localStorage.getItem(PRICE_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRICE_PREFS };
    const parsed: unknown = JSON.parse(raw);
    return PricePrefsSchema.parse(parsed);
  } catch {
    return { ...DEFAULT_PRICE_PREFS };
  }
}

export function savePricePrefs(prefs: PricePrefs): boolean {
  try {
    window.localStorage.setItem(PRICE_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

export function usePricePrefs(): [
  PricePrefs,
  (updater: Partial<PricePrefs> | ((prev: PricePrefs) => PricePrefs)) => void,
] {
  const [prefs, setPrefsState] = useState<PricePrefs>(() => loadPricePrefs());
  const updatePrefs = useCallback(
    (updater: Partial<PricePrefs> | ((prev: PricePrefs) => PricePrefs)) => {
      setPrefsState((prev) => {
        const next =
          typeof updater === "function"
            ? updater(prev)
            : { ...prev, ...updater };
        savePricePrefs(next);
        return next;
      });
    },
    [],
  );
  return [prefs, updatePrefs];
}
