import {
  normalizeAllowedModels,
  validateAllowedModels,
  type KeyUpdate,
} from "@/lib/api/relayKeyEdit";
import { ipList, limitValue } from "./editKeyForm";
import { fromLocalInput } from "./expiryModel";

export interface BulkEditFormValues {
  applyGroup: boolean;
  groupId: string;
  applyExtraGroups: boolean;
  extraGroupIds: readonly number[];
  applyStatus: boolean;
  active: boolean;
  applyQuota: boolean;
  quota: string;
  applyConcurrency: boolean;
  concurrencyLimit: string;
  applyRate5h: boolean;
  rateLimit5h: string;
  applyRate1d: boolean;
  rateLimit1d: string;
  applyRate7d: boolean;
  rateLimit7d: string;
  applyExpiry: boolean;
  neverExpires: boolean;
  expiryAt: string;
  applyIpWhitelist: boolean;
  ipWhitelist: string;
  applyIpBlacklist: boolean;
  ipBlacklist: string;
  applyAllowedModels?: boolean;
  allowedModels?: readonly string[];
}

export const INITIAL_BULK_EDIT_VALUES: BulkEditFormValues = {
  applyGroup: false,
  groupId: "",
  applyExtraGroups: false,
  extraGroupIds: [],
  applyStatus: false,
  active: true,
  applyQuota: false,
  quota: "",
  applyConcurrency: false,
  concurrencyLimit: "",
  applyRate5h: false,
  rateLimit5h: "",
  applyRate1d: false,
  rateLimit1d: "",
  applyRate7d: false,
  rateLimit7d: "",
  applyExpiry: false,
  neverExpires: true,
  expiryAt: "",
  applyIpWhitelist: false,
  ipWhitelist: "",
  applyIpBlacklist: false,
  ipBlacklist: "",
  applyAllowedModels: false,
  allowedModels: [],
};

export type BulkEditProblem =
  | "nothingChecked"
  | "needGroup"
  | "badQuota"
  | "badConcurrency"
  | "badRateLimit"
  | "badExpiry"
  | "badIp"
  | "badAllowedModelsCount"
  | "badAllowedModelLength"
  | "badAllowedModelChars";

export function buildBulkKeyUpdate(
  baseUpdate: KeyUpdate,
  target: { groupId?: number | null; groupIds?: readonly number[] | null },
  values: Pick<
    BulkEditFormValues,
    "applyGroup" | "groupId" | "applyExtraGroups" | "extraGroupIds"
  >,
): KeyUpdate {
  if (!values.applyGroup || !values.groupId || values.applyExtraGroups) {
    return baseUpdate;
  }
  const primary = Number(values.groupId);
  const existingExtra = (target.groupIds ?? []).filter(
    (id) => id !== target.groupId && id !== primary,
  );
  return {
    ...baseUpdate,
    groupId: primary,
    groupIds: [...new Set([primary, ...existingExtra])],
  };
}

export function bulkUpdateFromForm(
  values: BulkEditFormValues,
  now = Date.now(),
): { update: KeyUpdate } | { problem: BulkEditProblem; model?: string } {
  const update: KeyUpdate = {};
  let hasAny = false;

  if (values.applyGroup) {
    if (!values.groupId) return { problem: "needGroup" };
    const primary = Number(values.groupId);
    update.groupId = primary;
    if (values.applyExtraGroups) {
      update.groupIds = [
        ...new Set([
          primary,
          ...values.extraGroupIds.filter((id) => id !== primary),
        ]),
      ];
    }
    hasAny = true;
  }

  if (values.applyStatus) {
    update.status = values.active ? "active" : "inactive";
    hasAny = true;
  }

  if (values.applyQuota) {
    const quota = limitValue(values.quota);
    if (quota === null) return { problem: "badQuota" };
    update.quota = quota;
    hasAny = true;
  }

  if (values.applyConcurrency) {
    const concurrency = limitValue(values.concurrencyLimit, true);
    if (concurrency === null) return { problem: "badConcurrency" };
    update.concurrencyLimit = concurrency;
    hasAny = true;
  }

  if (values.applyRate5h) {
    const rate5h = limitValue(values.rateLimit5h);
    if (rate5h === null) return { problem: "badRateLimit" };
    update.rateLimit5h = rate5h;
    hasAny = true;
  }

  if (values.applyRate1d) {
    const rate1d = limitValue(values.rateLimit1d);
    if (rate1d === null) return { problem: "badRateLimit" };
    update.rateLimit1d = rate1d;
    hasAny = true;
  }

  if (values.applyRate7d) {
    const rate7d = limitValue(values.rateLimit7d);
    if (rate7d === null) return { problem: "badRateLimit" };
    update.rateLimit7d = rate7d;
    hasAny = true;
  }

  if (values.applyExpiry) {
    if (values.neverExpires) {
      update.expiresAt = null;
    } else {
      const iso = fromLocalInput(values.expiryAt);
      if (!iso || Date.parse(iso) <= now) return { problem: "badExpiry" };
      update.expiresAt = iso;
    }
    hasAny = true;
  }

  if (values.applyIpWhitelist) {
    const list = ipList(values.ipWhitelist);
    if (list === null) return { problem: "badIp" };
    update.ipWhitelist = list;
    hasAny = true;
  }

  if (values.applyIpBlacklist) {
    const list = ipList(values.ipBlacklist);
    if (list === null) return { problem: "badIp" };
    update.ipBlacklist = list;
    hasAny = true;
  }

  if (values.applyAllowedModels) {
    const normalized = normalizeAllowedModels(values.allowedModels);
    const modelsErr = validateAllowedModels(normalized);
    if (modelsErr) {
      return {
        problem:
          modelsErr.kind === "tooMany"
            ? "badAllowedModelsCount"
            : modelsErr.kind === "tooLong"
              ? "badAllowedModelLength"
              : "badAllowedModelChars",
        ...(modelsErr.kind !== "tooMany" && { model: modelsErr.model }),
      };
    }
    update.allowedModels = normalized;
    hasAny = true;
  }

  if (!hasAny) return { problem: "nothingChecked" };
  return { update };
}
