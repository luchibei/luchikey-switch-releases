import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  isInvitePool,
  lotteryApi,
  lotteryInviteLink,
  totalDrawsAvailable,
  type LotteryPool,
} from "./relayLottery";

const KEY = "0b7f6c1e-3a52-4d8e-9a21-7c5d2f1e8b40";

const PRIZE = {
  id: 11,
  pool_id: 3,
  name: "一美元",
  kind: "balance",
  weight: 10,
  stock: -1,
  enabled: true,
  available: true,
  sort_order: 1,
  amount: 1,
  plan_id: 0,
  plan_name: "",
  group_id: 0,
  validity_days: 0,
  probability: 0.25,
  updated_at: "2026-12-01T00:00:00Z",
};

beforeEach(() => invoke.mockReset());

describe("lotteryApi.pools", () => {
  it("maps the gateway pool and sorts by sort_order", async () => {
    invoke.mockResolvedValue([
      {
        id: 5,
        name: "邀请池",
        mode: "invite_signup",
        threshold: 0,
        grant_enabled: true,
        draw_enabled: true,
        rule_locked: false,
        sort_order: 2,
        available: 1,
        debt: 0,
        progress: 0,
        prizes: [],
        invite_config: {
          reward_to: "both",
          tickets: 2,
          daily_limit: 10,
          ip_daily_limit: 3,
          deny_unknown_country: false,
        },
      },
      {
        id: 3,
        name: "累计池",
        mode: "cumulative",
        threshold: "10",
        grant_enabled: false,
        draw_enabled: false,
        sort_order: 1,
        available: 2,
        debt: 1,
        progress: 4.5,
        prizes: [PRIZE],
      },
    ]);
    const pools = await lotteryApi.pools();
    expect(invoke).toHaveBeenCalledWith("relay_call", {
      endpoint: "lottery.pools",
      args: null,
    });
    expect(pools.map((pool) => pool.id)).toEqual([3, 5]);
    const [cumulative, invite] = pools;
    expect(cumulative).toMatchObject({
      mode: "cumulative",
      threshold: 10,
      grantEnabled: false,
      drawEnabled: false,
      available: 2,
      debt: 1,
      progress: 4.5,
      inviteConfig: null,
    });
    expect(cumulative.prizes[0]).toMatchObject({
      kind: "balance",
      stock: -1,
      probability: 0.25,
      weight: 10,
      enabled: true,
      text: null,
    });
    expect(invite.inviteConfig).toEqual({
      rewardTo: "both",
      tickets: 2,
      dailyLimit: 10,
      ipDailyLimit: 3,
    });
    expect(isInvitePool(invite)).toBe(true);
    expect(isInvitePool(cumulative)).toBe(false);
  });

  it("is lenient: null list, missing fields, unknown mode and kind", async () => {
    invoke.mockResolvedValueOnce(null);
    expect(await lotteryApi.pools()).toEqual([]);

    invoke.mockResolvedValueOnce([
      { id: 1, mode: "future_mode", prizes: [{ id: 2, kind: "mystery" }] },
    ]);
    const [pool] = await lotteryApi.pools();
    expect(pool).toMatchObject({
      name: "",
      mode: "single",
      grantEnabled: true,
      drawEnabled: true,
      available: 0,
      inviteConfig: null,
    });
    expect(pool.prizes[0]).toMatchObject({
      kind: "text",
      stock: -1,
      available: true,
      enabled: true,
      probability: 0,
      weight: 0,
    });
  });

  it("keeps a disabled prize and clamps a negative weight to 0", async () => {
    invoke.mockResolvedValueOnce([
      {
        id: 1,
        prizes: [{ ...PRIZE, enabled: false, available: false, weight: -3 }],
      },
    ]);
    const [pool] = await lotteryApi.pools();
    expect(pool.prizes[0]).toMatchObject({
      enabled: false,
      available: false,
      weight: 0,
    });
  });

  it("reports a malformed answer as unexpectedResponse", async () => {
    invoke.mockResolvedValue({ not: "a list" });
    await expect(lotteryApi.pools()).rejects.toMatchObject({
      kind: "unexpectedResponse",
    });
  });
});

describe("lotteryApi.draw", () => {
  it("sends the pool id as a path param and the idempotency key", async () => {
    invoke.mockResolvedValue({
      id: 99,
      pool_id: 3,
      user_id: 42,
      created_at: "2026-12-02T10:00:00Z",
      prize: { ...PRIZE, kind: "text", text: "口令 ABC", pool_name: "累计池" },
    });
    const draw = await lotteryApi.draw(3, KEY);
    expect(invoke).toHaveBeenCalledWith("relay_call", {
      endpoint: "lottery.draw",
      args: { path: { id: "3" }, idempotencyKey: KEY },
    });
    expect(draw).toMatchObject({
      id: 99,
      poolId: 3,
      createdAt: "2026-12-02T10:00:00Z",
      prize: { kind: "text", text: "口令 ABC", poolName: "累计池" },
    });
  });
});

describe("lotteryApi.records", () => {
  it("asks for 10 per page and filters by pool only when given", async () => {
    invoke.mockResolvedValue({ items: null, total: 0 });
    const all = await lotteryApi.records(2, null);
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "lottery.records",
      args: { query: { page: "2", page_size: "10" } },
    });
    expect(all).toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      pages: 0,
    });

    await lotteryApi.records(1, 7);
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "lottery.records",
      args: { query: { page: "1", page_size: "10", pool_id: "7" } },
    });
  });
});

describe("lotteryApi.invite", () => {
  it("reads the invite summary", async () => {
    invoke.mockResolvedValue({
      path: "/register?lottery_invite=abc",
      visits: 3,
      registered: 2,
      qualified: 1,
      incoming_progress: "1.5",
      invited: true,
    });
    const invite = await lotteryApi.invite(5);
    expect(invoke).toHaveBeenCalledWith("relay_call", {
      endpoint: "lottery.invite",
      args: { path: { id: "5" } },
    });
    expect(invite).toEqual({
      path: "/register?lottery_invite=abc",
      visits: 3,
      registered: 2,
      qualified: 1,
      incomingProgress: 1.5,
      invited: true,
    });
  });
});

describe("helpers", () => {
  it("prefixes the relative invite path with the site origin", () => {
    expect(
      lotteryInviteLink(
        "/register?lottery_invite=abc",
        "https://sub2api.luchikey.com/",
      ),
    ).toBe("https://sub2api.luchikey.com/register?lottery_invite=abc");
    // 不是站内相对路径的不拼
    expect(lotteryInviteLink("//evil.example/x", "https://a.test")).toBe("");
    expect(lotteryInviteLink("https://evil.example", "https://a.test")).toBe(
      "",
    );
    expect(lotteryInviteLink("", "https://a.test")).toBe("");
  });

  it("sums the draws of open pools only", () => {
    const pool = (available: number, drawEnabled: boolean) =>
      ({ available, drawEnabled }) as LotteryPool;
    expect(
      totalDrawsAvailable([pool(2, true), pool(3, false), pool(1, true)]),
    ).toBe(3);
    expect(totalDrawsAvailable([])).toBe(0);
  });
});
