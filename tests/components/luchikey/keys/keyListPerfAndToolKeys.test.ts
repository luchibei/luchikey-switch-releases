import { describe, expect, it } from "vitest";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { KeyRiskNotice } from "@/lib/api/relayKeyRisk";
import { keyGroups } from "@/lib/luchikey/keyTools";
import { resolveKeyGroupsById } from "@/components/luchikey/keys/keyRowModel";
import { acknowledgedRisksByKey } from "@/components/luchikey/keys/keyRiskQuery";
import {
  buildToolKeysIndex,
  toolsUsingKey,
  unreadyToolApps,
  type ToolKeyState,
} from "@/components/luchikey/keys/useToolKeys";
import type { RelayAppId } from "@/config/edition";

describe("useToolKeys state & index helpers", () => {
  it("distinguishes ready/loading/error/unknown states and never treats unready as unused", () => {
    const toolKeys: Record<RelayAppId, ToolKeyState> = {
      "claude-desktop": { status: "ready", active: false, key: undefined },
      claude: { status: "ready", active: true, key: "sk-key-1" },
      codex: { status: "loading", active: false, key: undefined },
      gemini: { status: "error", active: false, key: undefined },
    };

    expect(toolsUsingKey(toolKeys, "sk-key-1")).toEqual(["claude"]);
    expect(unreadyToolApps(toolKeys)).toEqual(["codex", "gemini"]);

    const index = buildToolKeysIndex(toolKeys);
    expect(index.get("sk-key-1")).toEqual(["claude"]);
    expect(index.get("sk-unknown")).toBeUndefined();

    const withUnknown: Record<RelayAppId, ToolKeyState> = {
      "claude-desktop": { status: "ready", active: false, key: undefined },
      claude: { status: "unknown", active: true, key: "sk-key-1" },
      codex: { status: "ready", active: true, key: "sk-key-1" },
      gemini: { status: "ready", active: false, key: "sk-key-1" },
    };
    expect(toolsUsingKey(withUnknown, "sk-key-1")).toEqual(["codex"]);
    expect(unreadyToolApps(withUnknown)).toEqual(["claude"]);
    expect(buildToolKeysIndex(withUnknown).get("sk-key-1")).toEqual(["codex"]);
  });
});

describe("O(N) Map lookup parity at scale", () => {
  it("resolveKeyGroupsById matches keyGroups across 1,000 keys and 100 groups", () => {
    const groups: RelayGroup[] = Array.from({ length: 100 }, (_, idx) => ({
      id: idx + 1,
      name: `Group ${idx + 1}`,
      description: "",
      platform:
        idx % 3 === 0 ? "anthropic" : idx % 3 === 1 ? "openai" : "gemini",
      rateMultiplier: 1,
      subscriptionType: "standard",
      claudeCodeOnly: false,
      allowMessagesDispatch: false,
    }));
    const groupsById = new Map(groups.map((g) => [g.id, g]));

    const keys: Pick<RelayApiKey, "groupId" | "groupIds" | "group">[] =
      Array.from({ length: 1000 }, (_, idx) => ({
        groupId: (idx % 100) + 1,
        groupIds:
          idx % 4 === 0 ? [(idx % 100) + 1, ((idx + 7) % 100) + 1] : null,
        group: idx % 10 === 0 ? { ...groups[0], id: 9999 } : null,
      }));

    for (const key of keys) {
      expect(resolveKeyGroupsById(key, groupsById)).toEqual(
        keyGroups(key, groups),
      );
    }
  });

  it("acknowledgedRisksByKey matches per-key scan and memoizes by notice array reference", () => {
    const notices: KeyRiskNotice[] = Array.from({ length: 250 }, (_, idx) => ({
      id: idx + 1,
      generation: 1,
      rule: "multi_ip",
      state: idx % 5 === 0 ? "resolved" : "pending",
      keyIds: [(idx % 40) + 1, ((idx + 3) % 40) + 1],
      keys: [],
      firstSeen: null,
      lastSeen: null,
      attempts: 1,
      maxReminders: 3,
      acknowledgedAt: idx % 2 === 0 ? "2026-12-06T00:00:00Z" : null,
    }));

    const map1 = acknowledgedRisksByKey(notices);
    const map2 = acknowledgedRisksByKey(notices);
    expect(map2).toBe(map1);

    for (let keyId = 1; keyId <= 45; keyId += 1) {
      const expected = notices.filter(
        (n) =>
          n.state === "pending" &&
          n.acknowledgedAt !== null &&
          n.keyIds.includes(keyId),
      ).length;
      expect(map1.get(keyId) ?? 0).toBe(expected);
    }
  });
});
