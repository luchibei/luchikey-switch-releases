import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type {
  RelayApiKey,
  RelayGroup,
  RelayKeyUsage,
} from "@/lib/api/relayAccount";
import { useKeyListView } from "@/components/luchikey/keys/useKeyListView";

const GROUPS: RelayGroup[] = [
  {
    id: 3,
    name: "Claude 标准",
    description: "",
    platform: "anthropic",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
  {
    id: 5,
    name: "GPT 高速",
    description: "",
    platform: "openai",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
];

const makeKey = (
  id: number,
  overrides: Partial<RelayApiKey> = {},
): RelayApiKey => ({
  id,
  key: `sk-test-0000000000${String(id).padStart(4, "0")}`,
  name: `Key ${id}`,
  groupId: id % 2 === 0 ? 5 : 3,
  groupIds: null,
  status: "active",
  quota: 0,
  quotaUsed: 0,
  expiresAt: null,
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: null,
  createdAt: `2026-12-${String((id % 28) + 1).padStart(2, "0")}T00:00:00Z`,
  lastUsedAt: null,
  ...overrides,
});

const KEYS: RelayApiKey[] = [
  makeKey(1, { name: "Alpha Work" }),
  makeKey(2, { name: "Beta Studio" }),
  makeKey(3, { name: "Gamma Test" }),
  makeKey(4, { name: "Delta Relay" }),
  makeKey(5, { name: "Epsilon Lab" }),
  makeKey(6, { name: "Zeta Node" }),
];

const EMPTY_USAGE = new Map<number, RelayKeyUsage>();

describe("useKeyListView (C-02)", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("uses useDeferredValue(query) to decouple search input from list filtering", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/luchikey/keys/useKeyListView.ts"),
      "utf8",
    );
    expect(source).toContain("useDeferredValue(query)");
  });

  it("filters keys by query and resets via clearFilters", () => {
    const { result } = renderHook(() =>
      useKeyListView(KEYS, GROUPS, EMPTY_USAGE),
    );

    expect(result.current.showToolbar).toBe(true);
    expect(result.current.visible).toHaveLength(6);
    expect(result.current.filtering).toBe(false);

    act(() => {
      result.current.setQuery("Beta");
    });

    expect(result.current.query).toBe("Beta");
    expect(result.current.filtering).toBe(true);
    expect(result.current.visible.map((k) => k.id)).toEqual([2]);

    act(() => {
      result.current.clearFilters();
    });

    expect(result.current.query).toBe("");
    expect(result.current.filtering).toBe(false);
    expect(result.current.visible).toHaveLength(6);
  });
});
