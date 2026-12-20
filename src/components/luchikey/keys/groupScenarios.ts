import type { RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { groupTools } from "@/lib/luchikey/keyTools";
import { groupEffectiveRate } from "./GroupSelector";

export const KEY_SCENARIOS = ["claudeCode", "codex", "ide", "image"] as const;
export type KeyScenario = (typeof KEY_SCENARIOS)[number];

export interface ScenarioPickResult {
  group: RelayGroup | null;
  count: number;
}

const platformOf = (group: RelayGroup) => group.platform.trim().toLowerCase();

function lowestRateGroup(
  candidates: readonly RelayGroup[],
  groupRates?: RelayGroupRates,
): RelayGroup | null {
  let best: RelayGroup | null = null;
  let bestRate = Infinity;
  for (const group of candidates) {
    const rate = groupEffectiveRate(group, groupRates);
    if (best === null || rate < bestRate) {
      best = group;
      bestRate = rate;
    }
  }
  return best;
}

/** 按使用场景挑最划算的分组（个人倍率优先，同倍率保持网关顺序） */
export function pickGroupForScenario(
  groups: readonly RelayGroup[],
  scenario: KeyScenario,
  groupRates?: RelayGroupRates,
): ScenarioPickResult {
  let candidates: RelayGroup[] = [];

  if (scenario === "claudeCode") {
    const allClaude = groups.filter((g) => groupTools(g).includes("claude"));
    const anthropic = allClaude.filter((g) => platformOf(g) === "anthropic");
    candidates = anthropic.length > 0 ? anthropic : allClaude;
  } else if (scenario === "codex") {
    const primary = groups.filter(
      (g) =>
        platformOf(g) === "openai" &&
        !g.claudeCodeOnly &&
        !g.allowImageGeneration,
    );
    const fallback = groups.filter(
      (g) => platformOf(g) === "openai" && !g.claudeCodeOnly,
    );
    candidates = primary.length > 0 ? primary : fallback;
  } else if (scenario === "ide") {
    const primary = groups.filter(
      (g) =>
        !g.claudeCodeOnly &&
        !g.allowImageGeneration &&
        platformOf(g) !== "anthropic" &&
        platformOf(g) !== "typesafe",
    );
    const fallback = groups.filter(
      (g) => !g.claudeCodeOnly && platformOf(g) !== "typesafe",
    );
    candidates = primary.length > 0 ? primary : fallback;
  } else {
    candidates = groups.filter((g) => Boolean(g.allowImageGeneration));
  }

  return {
    group: lowestRateGroup(candidates, groupRates),
    count: candidates.length,
  };
}
