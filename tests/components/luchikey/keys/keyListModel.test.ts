import { afterEach, describe, expect, it } from "vitest";
import type {
  RelayApiKey,
  RelayGroup,
  RelayKeyUsage,
} from "@/lib/api/relayAccount";
import {
  effectiveKeyStatus,
  filterKeys,
  isFiltering,
  keyMatchesQuery,
  keyStatusCounts,
  sortKeys,
} from "@/components/luchikey/keys/keyListModel";
import {
  DEFAULT_KEY_LIST_PREFS,
  loadKeyListPrefs,
  saveKeyListPrefs,
} from "@/components/luchikey/keys/keyListPrefs";

const NOW = Date.parse("2026-12-02T12:00:00Z");

const group = (id: number, name: string, platform: string): RelayGroup => ({
  id,
  name,
  description: "",
  platform,
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
});
const GROUPS = [
  group(3, "Claude 标准", "anthropic"),
  group(5, "GPT 高速", "openai"),
];

const apiKey = (overrides: Partial<RelayApiKey>): RelayApiKey => ({
  id: 1,
  key: "sk-test-0000000000aaaa",
  name: "我的电脑",
  groupId: 3,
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
  createdAt: null,
  lastUsedAt: null,
  ...overrides,
});

const KEYS: RelayApiKey[] = [
  apiKey({
    id: 1,
    name: "办公室",
    createdAt: "2026-11-01T00:00:00Z",
    lastUsedAt: "2026-12-02T10:00:00Z",
  }),
  apiKey({
    id: 2,
    key: "sk-test-0000000000bbbb",
    name: "笔记本",
    groupId: 5,
    status: "inactive",
    createdAt: "2026-11-20T00:00:00Z",
  }),
  apiKey({
    id: 3,
    key: "sk-test-0000000000cccc",
    name: "Codex 专用",
    groupId: 5,
    status: "quota_exhausted",
    createdAt: "2026-11-10T00:00:00Z",
    lastUsedAt: "2026-12-01T10:00:00Z",
  }),
  // 网关还没改状态，但到期时间已过：按已过期算
  apiKey({
    id: 4,
    key: "sk-test-0000000000dddd",
    name: "agent 2",
    expiresAt: "2026-12-01T00:00:00Z",
    createdAt: null,
  }),
  apiKey({
    id: 5,
    key: "sk-test-0000000000eeee",
    name: "agent 10",
    status: "expired",
    createdAt: "2026-11-25T00:00:00Z",
  }),
];

const ids = (keys: readonly RelayApiKey[]) => keys.map((key) => key.id);

describe("effectiveKeyStatus", () => {
  it("treats a key past its expiry as expired, whatever the gateway says", () => {
    expect(effectiveKeyStatus(KEYS[3], NOW)).toBe("expired");
    expect(
      effectiveKeyStatus(
        apiKey({
          status: "quota_exhausted",
          expiresAt: "2026-12-01T00:00:00Z",
        }),
        NOW,
      ),
    ).toBe("expired");
    expect(effectiveKeyStatus(KEYS[0], NOW)).toBe("active");
    expect(
      effectiveKeyStatus(apiKey({ expiresAt: "2027-01-01T00:00:00Z" }), NOW),
    ).toBe("active");
    expect(effectiveKeyStatus(apiKey({ expiresAt: "garbage" }), NOW)).toBe(
      "active",
    );
    expect(effectiveKeyStatus(apiKey({ status: "disabled" }), NOW)).toBe(
      "inactive",
    );
    expect(
      effectiveKeyStatus(
        apiKey({ status: "disabled", expiresAt: "2026-12-01T00:00:00Z" }),
        NOW,
      ),
    ).toBe("expired");
  });
});

describe("search", () => {
  it("matches the name, the end of the key, the masked key and group names", () => {
    expect(keyMatchesQuery(KEYS[0], "办公", GROUPS)).toBe(true);
    expect(keyMatchesQuery(KEYS[1], "BBBB", GROUPS)).toBe(true);
    expect(keyMatchesQuery(KEYS[1], "sk-tes…bbbb", GROUPS)).toBe(true);
    expect(keyMatchesQuery(KEYS[1], "gpt", GROUPS)).toBe(true);
    expect(keyMatchesQuery(KEYS[0], "gpt", GROUPS)).toBe(false);
    expect(keyMatchesQuery(KEYS[0], "   ", GROUPS)).toBe(true);
    // 只认末尾：Key 中间的字不算
    expect(keyMatchesQuery(KEYS[0], "test-0000", GROUPS)).toBe(false);
  });
});

describe("status counts and filters", () => {
  it("counts each status, folding keys past their expiry into expired", () => {
    expect(keyStatusCounts(KEYS, NOW)).toEqual({
      all: 5,
      active: 1,
      inactive: 1,
      expired: 2,
      quota_exhausted: 1,
    });
  });

  it("ignores statuses it does not know, even prototype names", () => {
    const counts = keyStatusCounts(
      [apiKey({ status: "constructor" }), apiKey({ status: "weird" })],
      NOW,
    );
    expect(counts).toEqual({
      all: 2,
      active: 0,
      inactive: 0,
      expired: 0,
      quota_exhausted: 0,
    });
  });

  it("filters by status and search together", () => {
    expect(
      ids(filterKeys(KEYS, { query: "", status: "expired" }, GROUPS, NOW)),
    ).toEqual([4, 5]);
    expect(
      ids(filterKeys(KEYS, { query: "agent", status: "all" }, GROUPS, NOW)),
    ).toEqual([4, 5]);
    expect(
      ids(filterKeys(KEYS, { query: "gpt", status: "inactive" }, GROUPS, NOW)),
    ).toEqual([2]);
    expect(
      filterKeys(KEYS, { query: "nothing", status: "all" }, GROUPS, NOW),
    ).toEqual([]);
  });

  it("knows when the list is filtered", () => {
    expect(isFiltering({ query: "", status: "all" })).toBe(false);
    expect(isFiltering({ query: "  ", status: "all" })).toBe(false);
    expect(isFiltering({ query: "a", status: "all" })).toBe(true);
    expect(isFiltering({ query: "", status: "active" })).toBe(true);
  });
});

describe("sortKeys", () => {
  const usage = new Map<number, RelayKeyUsage>([
    [1, { apiKeyId: 1, todayActualCost: 0.5, totalActualCost: 3 }],
    [3, { apiKeyId: 3, todayActualCost: 2, totalActualCost: 9 }],
  ]);

  it("puts the newest first, keys without a creation time last", () => {
    expect(ids(sortKeys(KEYS, "created", usage))).toEqual([5, 2, 3, 1, 4]);
  });

  it("puts the most recently used first, never-used keys after them", () => {
    expect(ids(sortKeys(KEYS, "lastUsed", usage))).toEqual([1, 3, 5, 2, 4]);
  });

  it("sorts names naturally (agent 2 before agent 10)", () => {
    const sorted = sortKeys(KEYS, "name", usage).map((key) => key.name);
    expect(sorted.indexOf("agent 2")).toBeLessThan(sorted.indexOf("agent 10"));
  });

  it("puts today's biggest spender first", () => {
    expect(ids(sortKeys(KEYS, "todayCost", usage)).slice(0, 2)).toEqual([3, 1]);
  });

  it("does not change the list it was given", () => {
    const before = ids(KEYS);
    sortKeys(KEYS, "name", usage);
    expect(ids(KEYS)).toEqual(before);
  });

  it("puts the soonest expiry first and never-expiring keys last", () => {
    const dated = [
      { ...KEYS[0], id: 10, expiresAt: null },
      { ...KEYS[0], id: 11, expiresAt: "2026-12-01T00:00:00Z" },
      { ...KEYS[0], id: 12, expiresAt: "2026-06-01T00:00:00Z" },
    ];
    expect(ids(sortKeys(dated, "expiry", usage))).toEqual([12, 11, 10]);
  });

  it("orders by status: used up, expired, active, disabled", () => {
    const byStatus = [
      { ...KEYS[0], id: 20, status: "inactive", expiresAt: null },
      { ...KEYS[0], id: 24, status: "disabled", expiresAt: null },
      { ...KEYS[0], id: 21, status: "active", expiresAt: null },
      {
        ...KEYS[0],
        id: 22,
        status: "active",
        expiresAt: "2020-01-01T00:00:00Z",
      },
      { ...KEYS[0], id: 23, status: "quota_exhausted", expiresAt: null },
    ];
    expect(ids(sortKeys(byStatus, "status", usage, undefined, NOW))).toEqual([
      23, 22, 21, 24, 20,
    ]);
    expect(keyStatusCounts(byStatus, NOW).inactive).toBe(2);
    expect(
      ids(
        filterKeys(
          byStatus,
          { query: "", status: "inactive", groupId: null },
          GROUPS,
          NOW,
        ),
      ),
    ).toEqual([20, 24]);
  });

  it("pins keys in use by a tool on top whatever the order, keeping the rest stable", () => {
    expect(
      ids(sortKeys(KEYS, "created", usage, (k) => k.id === 1 || k.id === 4)),
    ).toEqual([1, 4, 5, 2, 3]);
  });
});

describe("list preferences", () => {
  afterEach(() => window.localStorage.clear());

  it("falls back to the defaults when nothing or garbage is stored", () => {
    expect(loadKeyListPrefs()).toEqual(DEFAULT_KEY_LIST_PREFS);
    window.localStorage.setItem("luchikey.keys.listPrefs.v1", "{not json");
    expect(loadKeyListPrefs()).toEqual(DEFAULT_KEY_LIST_PREFS);
  });

  it("remembers the choice and repairs single bad fields", () => {
    expect(
      saveKeyListPrefs({ sort: "name", status: "expired", dense: true }),
    ).toBe(true);
    expect(loadKeyListPrefs()).toEqual({
      sort: "name",
      status: "expired",
      dense: true,
    });
    window.localStorage.setItem(
      "luchikey.keys.listPrefs.v1",
      JSON.stringify({ sort: "bogus", status: "inactive", dense: "yes" }),
    );
    expect(loadKeyListPrefs()).toEqual({
      sort: "created",
      status: "inactive",
      dense: false,
    });
  });
});
