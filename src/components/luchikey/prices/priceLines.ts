import type { TFunction } from "i18next";
import type { PricingGroup, PricingModel } from "@/lib/api/relayPricing";
import {
  formatMultiplier,
  formatSiteCnyAmount,
  type EffectiveRates,
} from "@/lib/luchikey/modelPrice";
import { isInputOnlyModel, resolveMediaTiers } from "@/lib/luchikey/priceTiers";

export interface PrimaryPriceLines {
  lines: string[];
  tiers: boolean;
  specialBadge: string | null;
}

export type PriceTokenUnit = "1M" | "1K";

export function tokenScaleForUnit(unit: PriceTokenUnit = "1M"): number {
  return unit === "1K" ? 1e3 : 1e6;
}

function tokenUnitSuffix(
  key: string,
  price: string,
  unit: PriceTokenUnit,
  t: TFunction,
): string {
  const text = t(key, { price });
  return unit === "1K" ? text.replace(/\/\s*1M\b/g, "/ 1K") : text;
}

/**
 * 生成模型行右侧主报价文案（含图片 1K/2K/4K、视频 480p/720p/1080p、按次分档、token 含图片输入输出与仅输入计费）。
 */
export function buildPrimaryLines(
  group: PricingGroup,
  model: PricingModel,
  rates: EffectiveRates,
  t: TFunction,
  formatSite: (amount: number) => string = formatSiteCnyAmount,
  tokenUnit: PriceTokenUnit = "1M",
): PrimaryPriceLines {
  const pricing = model.pricing;
  const fmt = formatSite;
  const scale = tokenScaleForUnit(tokenUnit);
  const noPrice = t("luchikey.pricing.noPrice");

  if (!pricing) {
    return { lines: [noPrice], tiers: false, specialBadge: null };
  }

  if (pricing.billingMode === "per_request") {
    const mediaTiers = resolveMediaTiers(pricing, rates.standardRate);
    if (mediaTiers.length > 0) {
      return {
        lines: mediaTiers.map((tier) =>
          t("luchikey.pricing.requestTierPrice", {
            label: tier.label,
            price: fmt(tier.price),
          }),
        ),
        tiers: true,
        specialBadge: null,
      };
    }
    return {
      lines:
        pricing.perRequestPrice !== null
          ? [
              t("luchikey.pricing.perRequestPrice", {
                price: fmt(pricing.perRequestPrice * rates.standardRate),
              }),
            ]
          : [noPrice],
      tiers: false,
      specialBadge: null,
    };
  }

  if (pricing.billingMode === "image") {
    const specialBadge = group.imageRateIndependent
      ? t("luchikey.pricing.imageIndependentRate", {
          rate: formatMultiplier(group.imageRateMultiplier),
        })
      : null;
    const mediaTiers = resolveMediaTiers(pricing, rates.imageRate);
    let lines: string[] = [];
    let tiers = false;
    if (mediaTiers.length > 0) {
      lines = mediaTiers.map((tier) =>
        t("luchikey.pricing.imageTierPrice", {
          label: tier.label,
          price: fmt(tier.price),
        }),
      );
      tiers = true;
    } else if (pricing.perRequestPrice !== null) {
      lines = [
        t("luchikey.pricing.perImagePrice", {
          price: fmt(pricing.perRequestPrice * rates.imageRate),
        }),
      ];
    } else {
      if (pricing.inputPrice !== null) {
        lines.push(
          tokenUnitSuffix(
            "luchikey.pricing.inputPerM",
            fmt(pricing.inputPrice * scale * rates.imageRate),
            tokenUnit,
            t,
          ),
        );
      }
      if (pricing.outputPrice !== null) {
        lines.push(
          tokenUnitSuffix(
            "luchikey.pricing.outputPerM",
            fmt(pricing.outputPrice * scale * rates.imageRate),
            tokenUnit,
            t,
          ),
        );
      }
      if (pricing.imageInputPrice !== null) {
        lines.push(
          tokenUnitSuffix(
            "luchikey.pricing.imageInPerM",
            fmt(pricing.imageInputPrice * scale * rates.imageRate),
            tokenUnit,
            t,
          ),
        );
      }
      if (pricing.imageOutputPrice !== null) {
        lines.push(
          tokenUnitSuffix(
            "luchikey.pricing.imageOutPerM",
            fmt(pricing.imageOutputPrice * scale * rates.imageRate),
            tokenUnit,
            t,
          ),
        );
      }
    }
    if (pricing.imageMinimumCharge !== null) {
      lines.push(
        t("luchikey.pricing.imageMinCharge", {
          price: fmt(pricing.imageMinimumCharge),
        }),
      );
    }
    if (lines.length === 0) lines = [noPrice];
    return { lines, tiers, specialBadge };
  }

  if (pricing.billingMode === "video") {
    const specialBadge = group.videoRateIndependent
      ? t("luchikey.pricing.videoIndependentRate", {
          rate: formatMultiplier(group.videoRateMultiplier),
        })
      : null;
    const mediaTiers = resolveMediaTiers(pricing, rates.videoRate);
    if (mediaTiers.length > 0) {
      return {
        lines: mediaTiers.map((tier) =>
          t("luchikey.pricing.videoTierPrice", {
            label: tier.label,
            price: fmt(tier.price),
          }),
        ),
        tiers: true,
        specialBadge,
      };
    }
    const lines: string[] = [];
    if (pricing.perRequestPrice !== null) {
      lines.push(
        t("luchikey.pricing.videoPrice", {
          price: fmt(pricing.perRequestPrice * rates.videoRate),
        }),
      );
    } else if (pricing.outputPrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.videoPerM",
          fmt(pricing.outputPrice * scale * rates.videoRate),
          tokenUnit,
          t,
        ),
      );
    } else if (pricing.inputPrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.videoPerM",
          fmt(pricing.inputPrice * scale * rates.videoRate),
          tokenUnit,
          t,
        ),
      );
    } else {
      lines.push(noPrice);
    }
    return { lines, tiers: false, specialBadge };
  }

  if (pricing.billingMode === "token") {
    const lines: string[] = [];
    const inputOnly = isInputOnlyModel(model);
    if (pricing.inputPrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.inputPerM",
          fmt(pricing.inputPrice * scale * rates.standardRate),
          tokenUnit,
          t,
        ),
      );
    }
    if (!inputOnly && pricing.outputPrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.outputPerM",
          fmt(pricing.outputPrice * scale * rates.standardRate),
          tokenUnit,
          t,
        ),
      );
    }
    if (pricing.cacheWritePrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.cacheWritePerM",
          fmt(pricing.cacheWritePrice * scale * rates.standardRate),
          tokenUnit,
          t,
        ),
      );
    }
    if (pricing.cacheWrite1hPrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.cacheWrite1hPerM",
          fmt(pricing.cacheWrite1hPrice * scale * rates.standardRate),
          tokenUnit,
          t,
        ),
      );
    }
    if (pricing.cacheWrite12hPrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.cacheWrite12hPerM",
          fmt(pricing.cacheWrite12hPrice * scale * rates.standardRate),
          tokenUnit,
          t,
        ),
      );
    }
    if (pricing.cacheReadPrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.cacheReadPerM",
          fmt(pricing.cacheReadPrice * scale * rates.standardRate),
          tokenUnit,
          t,
        ),
      );
    }
    if (pricing.imageInputPrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.imageInPerM",
          fmt(pricing.imageInputPrice * scale * rates.standardRate),
          tokenUnit,
          t,
        ),
      );
    }
    if (pricing.imageOutputPrice !== null) {
      lines.push(
        tokenUnitSuffix(
          "luchikey.pricing.imageOutPerM",
          fmt(pricing.imageOutputPrice * scale * rates.standardRate),
          tokenUnit,
          t,
        ),
      );
    }
    if (pricing.imageMinimumCharge !== null) {
      lines.push(
        t("luchikey.pricing.imageMinCharge", {
          price: fmt(pricing.imageMinimumCharge),
        }),
      );
    }
    if (lines.length === 0) lines.push(noPrice);
    return { lines, tiers: false, specialBadge: null };
  }

  return {
    lines: [t("luchikey.pricing.otherBillingMode")],
    tiers: false,
    specialBadge: null,
  };
}
