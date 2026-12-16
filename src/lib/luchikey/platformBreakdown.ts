import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import type { PlatformQuota } from "@/lib/api/relayPlatformQuotas";
import { hasConfiguredQuota } from "./platformQuota";

const PLATFORM_ORDER = [
  "anthropic",
  "openai",
  "gemini",
  "antigravity",
  "grok",
  "typesafe",
] as const;

const OTHER_EPSILON = 0.0001;

export interface PlatformCardItem {
  platform: string;
  isOther: boolean;
  totalActualCost: number;
  todayActualCost: number;
  totalRequests: number | null;
  totalTokens: number | null;
  quota?: PlatformQuota;
}

function platformRank(platform: string): number {
  const idx = PLATFORM_ORDER.indexOf(
    platform as (typeof PLATFORM_ORDER)[number],
  );
  return idx === -1 ? PLATFORM_ORDER.length : idx;
}

/** 合并仪表盘按平台统计与平台限额，按固定顺序排序并在有差额时附加「其他」卡 */
export function buildPlatformCards(
  stats: RelayDashboardStats,
  quotas?: readonly PlatformQuota[],
): PlatformCardItem[] {
  const statsByPlatform = new Map<
    string,
    NonNullable<RelayDashboardStats["byPlatform"]>[number]
  >();
  for (const item of stats.byPlatform ?? []) {
    const name = item.platform.trim().toLowerCase();
    if (!name) continue;
    statsByPlatform.set(name, item);
  }

  const quotaByPlatform = new Map<string, PlatformQuota>();
  for (const q of quotas ?? []) {
    const name = q.platform.trim().toLowerCase();
    if (!name || !hasConfiguredQuota(q)) continue;
    quotaByPlatform.set(name, q);
  }

  const allPlatforms = new Set<string>([
    ...statsByPlatform.keys(),
    ...quotaByPlatform.keys(),
  ]);
  const sorted = [...allPlatforms].sort((a, b) => {
    const diff = platformRank(a) - platformRank(b);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  const cards: PlatformCardItem[] = sorted.map((platform) => {
    const row = statsByPlatform.get(platform);
    const quota = quotaByPlatform.get(platform);
    return {
      platform,
      isOther: false,
      totalActualCost: row?.totalActualCost ?? 0,
      todayActualCost: row?.todayActualCost ?? 0,
      totalRequests: row?.totalRequests ?? 0,
      totalTokens: row?.totalTokens ?? 0,
      quota,
    };
  });

  if (cards.length > 0) {
    const sumTotal = cards.reduce((acc, c) => acc + c.totalActualCost, 0);
    const sumToday = cards.reduce((acc, c) => acc + c.todayActualCost, 0);
    const otherTotal = Math.max(0, stats.totalActualCost - sumTotal);
    const otherToday = Math.max(0, stats.todayActualCost - sumToday);
    if (otherTotal > OTHER_EPSILON || otherToday > OTHER_EPSILON) {
      cards.push({
        platform: "other",
        isOther: true,
        totalActualCost: otherTotal,
        todayActualCost: otherToday,
        totalRequests: null,
        totalTokens: null,
      });
    }
  }

  return cards;
}

/** 真实平台数（不含「其他」） */
export function platformCount(cards: readonly PlatformCardItem[]): number {
  return cards.filter((c) => !c.isOther).length;
}

/** 只有 1 个真实平台、无「其他」且无限额时不渲染（避免与顶部总计重复） */
export function shouldShowBreakdown(
  cards: readonly PlatformCardItem[],
): boolean {
  if (cards.length === 0) return false;
  if (cards.length === 1 && !cards[0].isOther && !cards[0].quota) return false;
  return true;
}
