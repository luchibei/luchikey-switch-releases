import type { TFunction } from "i18next";
import type {
  PricingGroup,
  PricingModel,
  RelayGroupRates,
} from "@/lib/api/relayPricing";
import { formatMultiplier, resolveBaseRate } from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";

const IMAGE_NAME_RE = /(image|dall-e|imagen|flux|grok-imagine|nano-banana)/i;

export interface GroupOption {
  id: number;
  label: string;
  disabled: boolean;
}

export interface RateOption {
  value: string;
  label: string;
  disabled: boolean;
}

export function rateKey(rate: number): string {
  return formatMultiplier(rate);
}

export function isImageModel(model: PricingModel): boolean {
  const p = model.pricing;
  return (
    p?.billingMode === "image" ||
    (p?.imageOutputPrice !== null && p?.imageOutputPrice !== undefined) ||
    IMAGE_NAME_RE.test(model.name)
  );
}

export function groupMatchesPlatform(
  group: PricingGroup,
  platform: string,
): boolean {
  if (platform === "all") return true;
  const gp = (group.platform ?? "").trim().toLowerCase();
  if (gp === platform) return true;
  return group.models.some(
    (m) => (m.platform ?? "").trim().toLowerCase() === platform,
  );
}

function billingModeText(mode: string | undefined, t: TFunction): string[] {
  if (!mode) return [];
  if (mode === "token") {
    return ["token", t("luchikey.pricing.billingMode.token")];
  }
  if (mode === "per_request") {
    return ["per_request", t("luchikey.pricing.billingMode.perRequest")];
  }
  if (mode === "image") {
    return ["image", t("luchikey.pricing.billingMode.image")];
  }
  if (mode === "video") {
    return ["video", t("luchikey.pricing.billingMode.video")];
  }
  return [mode, t("luchikey.pricing.otherBillingMode")];
}

export function buildSearchText(
  group: PricingGroup,
  model: PricingModel,
  t: TFunction,
): string {
  const gp = (group.platform ?? "").trim().toLowerCase();
  const mp = (model.platform ?? "").trim().toLowerCase();
  const parts: string[] = [
    model.name,
    mp,
    mp ? formatPlatformName(mp, t) : "",
    group.name,
    group.description,
    gp,
    gp ? formatPlatformName(gp, t) : "",
    ...billingModeText(model.pricing?.billingMode, t),
  ];
  if (mp === "anthropic" || gp === "anthropic") {
    parts.push("claude");
  }
  return parts.filter(Boolean).join(" ").toLowerCase();
}

export function buildGroupOptions(
  groups: readonly PricingGroup[],
  platform: string,
  activeRate: string,
  groupRates: RelayGroupRates | undefined,
  t: TFunction,
): GroupOption[] {
  const matched = groups
    .filter((g) => groupMatchesPlatform(g, platform))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));

  const nameCounts = new Map<string, number>();
  for (const g of matched) {
    nameCounts.set(g.name, (nameCounts.get(g.name) ?? 0) + 1);
  }

  return matched.map((g) => {
    const dup = (nameCounts.get(g.name) ?? 0) > 1;
    const platName = g.platform ? formatPlatformName(g.platform, t) : "";
    const label = dup && platName ? `${g.name} · ${platName}` : g.name;
    const r = rateKey(resolveBaseRate(g, groupRates));
    return {
      id: g.id,
      label,
      disabled: activeRate !== "all" && r !== activeRate,
    };
  });
}

export function buildRateOptions(
  groups: readonly PricingGroup[],
  platform: string,
  activeGroupId: number | "all",
  groupRates: RelayGroupRates | undefined,
): RateOption[] {
  const matched = groups.filter((g) => groupMatchesPlatform(g, platform));
  const selectedGroup =
    activeGroupId === "all"
      ? undefined
      : matched.find((g) => g.id === activeGroupId);
  const selectedRate = selectedGroup
    ? rateKey(resolveBaseRate(selectedGroup, groupRates))
    : null;

  const byKey = new Map<string, number>();
  for (const g of matched) {
    const r = resolveBaseRate(g, groupRates);
    const k = rateKey(r);
    if (!byKey.has(k)) byKey.set(k, r);
  }

  return Array.from(byKey.entries())
    .sort(([, a], [, b]) => a - b)
    .map(([value, num]) => ({
      value,
      label: `${formatMultiplier(num)}×`,
      disabled: selectedRate !== null && value !== selectedRate,
    }));
}
