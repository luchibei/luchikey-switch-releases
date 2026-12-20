import type { TFunction } from "i18next";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";

export type CapabilityTone = "amber" | "purple" | "blue" | "slate";

export interface GroupCapability {
  id: string;
  label: string;
  title?: string;
  tone: CapabilityTone;
}

function parsePeakClockMinutes(raw: string): number | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3] ?? "0");
  if (
    h < 0 ||
    h > 24 ||
    m < 0 ||
    m > 59 ||
    s < 0 ||
    s > 59 ||
    (h === 24 && (m > 0 || s > 0))
  ) {
    return null;
  }
  return h * 60 + m + s / 60;
}

export function isValidPeakWindow(
  start: string | null | undefined,
  end: string | null | undefined,
): boolean {
  if (!start || !end) return false;
  const startMin = parsePeakClockMinutes(start);
  const endMin = parsePeakClockMinutes(end);
  return startMin !== null && endMin !== null && startMin !== endMin;
}

export function normalizeUtcOffset(
  offset: string | null | undefined,
): string | null {
  const raw = offset?.trim();
  if (!raw) return null;
  const match = /^(?:UTC)?([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(raw);
  if (!match) return raw;
  const [, sign, hours, mins = "00"] = match;
  return `UTC${sign}${hours.padStart(2, "0")}:${mins}`;
}

/**
 * 按固定优先级提取分组能力标签（值空或 0 不出现）：
 * 1. 仅 Claude Code  2. 高峰时段  3. 支持生图  4. Fast 倍率  5. RPM  6. 思考上限
 */
export function groupCapabilities(
  t: TFunction,
  group: RelayGroup | null | undefined,
  serverUtcOffset?: string | null,
): GroupCapability[] {
  if (!group) return [];
  const list: GroupCapability[] = [];

  if (group.claudeCodeOnly) {
    list.push({
      id: "claudeCodeOnly",
      label: t("luchikey.keyTools.groupCaps.claudeOnly"),
      title: t("luchikey.keyTools.groupCaps.claudeOnlyTip"),
      tone: "amber",
    });
  }

  if (
    group.subscriptionType !== "standard" &&
    group.peakRateEnabled &&
    group.peakRateMultiplier != null &&
    group.peakRateMultiplier > 0 &&
    isValidPeakWindow(group.peakStart, group.peakEnd)
  ) {
    const start = group.peakStart!.trim();
    const end = group.peakEnd!.trim();
    const multiplier = formatMultiplier(group.peakRateMultiplier);
    const tz = normalizeUtcOffset(serverUtcOffset);
    list.push({
      id: "peak",
      label: t("luchikey.keyTools.groupCaps.peak", { start, end, multiplier }),
      title: tz
        ? t("luchikey.keyTools.groupCaps.peakTipTz", {
            start,
            end,
            tz,
            multiplier,
          })
        : t("luchikey.keyTools.groupCaps.peakTip", { start, end, multiplier }),
      tone: "amber",
    });
  }

  if (group.allowImageGeneration) {
    list.push({
      id: "image",
      label: t("luchikey.keyTools.groupCaps.image"),
      tone: "purple",
    });
  }

  if (
    group.fastMultiplier != null &&
    group.fastMultiplier > 0 &&
    group.fastMultiplier !== 1
  ) {
    const multiplier = formatMultiplier(group.fastMultiplier);
    list.push({
      id: "fast",
      label: t("luchikey.keyTools.groupCaps.fast", { multiplier }),
      title: t("luchikey.keyTools.groupCaps.fastTip", { multiplier }),
      tone: "blue",
    });
  }

  if (group.rpmLimit != null && group.rpmLimit > 0) {
    list.push({
      id: "rpm",
      label: t("luchikey.keyTools.groupCaps.rpm", { limit: group.rpmLimit }),
      title: t("luchikey.keyTools.groupCaps.rpmTip", { limit: group.rpmLimit }),
      tone: "slate",
    });
  }

  const effort = group.maxReasoningEffort?.trim();
  if (effort) {
    list.push({
      id: "effort",
      label: t("luchikey.keyTools.groupCaps.effort", { effort }),
      tone: "slate",
    });
  }

  return list;
}
