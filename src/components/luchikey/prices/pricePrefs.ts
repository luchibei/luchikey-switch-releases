import { useCallback, useState } from "react";
import { z } from "zod";

export const PRICE_PREFS_STORAGE_KEY = "luchikey.prices.filters.v1";

export interface PricePrefs {
  mode: "byGroup" | "byModel";
  platform: string;
  groupId: number | "all";
  rate: string;
  imageOnly: boolean;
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
});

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
