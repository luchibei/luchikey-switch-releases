import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import {
  canResetQuota,
  keyCardTone,
  keyExpiryText,
  keyGroupText,
  keyLimitEntries,
  keyLimitLevel,
  keyLimitView,
  keyStatusPillTone,
  keyStatusText,
  quotaBarPercent,
  resetText,
  shownPercent,
  toolBlockedReason,
} from "@/components/luchikey/keys/keyRowModel";

// 传给被测函数时 t 不能丢了 this
const t = i18n.t.bind(i18n);

const group = (overrides: Partial<RelayGroup>): RelayGroup => ({
  id: 3,
  name: "Claude 标准",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
  ...overrides,
});

type LimitFields = Pick<
  RelayApiKey,
  | "quota"
  | "quotaUsed"
  | "rateLimit5h"
  | "usage5h"
  | "reset5hAt"
  | "rateLimit1d"
  | "usage1d"
  | "rateLimit7d"
  | "usage7d"
>;

const limits = (overrides: Partial<LimitFields>): LimitFields => ({
  quota: 0,
  quotaUsed: 0,
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  ...overrides,
});

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("keyLimitView", () => {
  it("is null when the key has no limit", () => {
    expect(keyLimitView(limits({}))).toBeNull();
  });

  it("shows the fullest limit", () => {
    const view = keyLimitView(
      limits({
        rateLimit5h: 5,
        usage5h: 1,
        reset5hAt: "2026-11-23T06:20:00Z",
        quota: 20,
        quotaUsed: 15,
      }),
    );
    expect(view).toMatchObject({
      kind: "quota",
      used: 15,
      limit: 20,
      percent: 75,
      resetAt: null,
    });
  });

  it("prefers the shorter window when two limits are equally full, with its reset time", () => {
    const view = keyLimitView(
      limits({
        rateLimit5h: 5,
        usage5h: 2.5,
        reset5hAt: "2026-11-23T06:20:00Z",
        rateLimit1d: 10,
        usage1d: 5,
      }),
    );
    expect(view?.kind).toBe("fiveHour");
    expect(view?.resetAt).toBe("2026-11-23T06:20:00Z");
  });

  it("clamps overuse to 100%", () => {
    expect(
      keyLimitView(limits({ rateLimit7d: 10, usage7d: 14 }))?.percent,
    ).toBe(100);
  });
});

describe("shownPercent, quotaBarPercent and keyLimitLevel", () => {
  it("rounds away floating-point noise but never shows 100% early", () => {
    expect(shownPercent((4.6 / 5) * 100)).toBe(92);
    expect(shownPercent(99.6)).toBe(99);
    expect(shownPercent(100)).toBe(100);
    expect(shownPercent(0.2)).toBe(0);
  });

  it("draws the bar at the shown percent, but keeps a sliver of real use visible", () => {
    // 写着 99% 时条也是 99%（读屏报的数和文字一致）
    expect(quotaBarPercent(99.6)).toBe(99);
    expect(quotaBarPercent((4.6 / 5) * 100)).toBe(92);
    expect(quotaBarPercent(100)).toBe(100);
    // 写着 0% 但用了一点：按实际值画，露出小圆头
    expect(quotaBarPercent(0.2)).toBe(0.2);
    expect(quotaBarPercent(0)).toBe(0);
  });

  it("warns from 80% and is used up at 100% or when the gateway says so", () => {
    expect(keyLimitLevel(79, "active")).toBe("normal");
    expect(keyLimitLevel(80, "active")).toBe("warn");
    expect(keyLimitLevel(99, "active")).toBe("warn");
    expect(keyLimitLevel(100, "active")).toBe("exhausted");
    expect(keyLimitLevel(40, "quota_exhausted")).toBe("exhausted");
  });

  it("lists every limit with its own reset time (1d/7d from reset1dAt/reset7dAt)", () => {
    const entries = keyLimitEntries({
      quota: 50,
      quotaUsed: 10,
      rateLimit5h: 5,
      usage5h: 1,
      reset5hAt: "2026-06-01T12:00:00Z",
      rateLimit1d: 10,
      usage1d: 2,
      reset1dAt: "2026-06-02T00:00:00Z",
      rateLimit7d: 30,
      usage7d: 3,
      reset7dAt: "2026-06-08T00:00:00Z",
    });
    expect(entries.map((e) => [e.kind, e.resetAt])).toEqual([
      ["fiveHour", "2026-06-01T12:00:00Z"],
      ["daily", "2026-06-02T00:00:00Z"],
      ["weekly", "2026-06-08T00:00:00Z"],
      ["quota", null],
    ]);
  });

  it("offers a quota reset only when a quota is set and used", () => {
    expect(canResetQuota({ quota: 0, quotaUsed: 5 })).toBe(false);
    expect(canResetQuota({ quota: 10, quotaUsed: 0 })).toBe(false);
    expect(canResetQuota({ quota: 10, quotaUsed: 0.1 })).toBe(true);
  });

  it("says 即将重置 once the reset time has passed or is within 60s", () => {
    const now = Date.parse("2026-06-01T12:00:00Z");
    expect(resetText(t, "2026-06-01T11:59:00Z", now, "zh")).toBe("即将重置");
    expect(resetText(t, "2026-06-01T12:00:30Z", now, "zh")).toBe("即将重置");
    expect(resetText(t, "2026-06-01T13:00:00Z", now, "zh")).toMatch(/重置$/);
  });
});

describe("status, card colour and text", () => {
  it("maps the key status to a pill tone", () => {
    expect(keyStatusPillTone("active")).toBe("ok");
    expect(keyStatusPillTone("inactive")).toBe("off");
    expect(keyStatusPillTone("disabled")).toBe("off");
    expect(keyStatusPillTone("quota_exhausted")).toBe("exhausted");
    expect(keyStatusPillTone("expired")).toBe("warn");
    expect(keyStatusPillTone("something_new")).toBe("warn");
  });

  it("names known statuses and shows unknown ones as they are", () => {
    expect(keyStatusText(t, "expired")).toBe("已过期");
    expect(keyStatusText(t, "disabled")).toBe("已停用");
    expect(keyStatusText(t, "something_new")).toBe("something_new");
  });

  it("colours the card by the group platform, navy when mixed or missing", () => {
    const anthropic = group({});
    const openai = group({ id: 4, name: "GPT", platform: "openai" });
    const key = { groupId: 3, groupIds: null, group: null };
    expect(keyCardTone(key, [anthropic])).toBe("claude");
    expect(keyCardTone({ ...key, groupId: 4 }, [anthropic, openai])).toBe(
      "codex",
    );
    expect(keyCardTone({ ...key, groupIds: [3, 4] }, [anthropic, openai])).toBe(
      "default",
    );
    expect(keyCardTone({ ...key, groupId: null }, [anthropic])).toBe("default");
  });

  it("describes the groups with their rate, or says there is none", () => {
    const anthropic = group({});
    const openai = group({
      id: 4,
      name: "GPT",
      platform: "openai",
      rateMultiplier: 0.5,
    });
    expect(
      keyGroupText(t, { groupId: null, groupIds: [3, 4], group: null }, [
        anthropic,
        openai,
      ]),
    ).toBe("Claude 标准 · 1× / GPT · 0.5×");
    expect(
      keyGroupText(t, { groupId: null, groupIds: null, group: null }, []),
    ).toBe("未分组");
  });

  it("shows the expiry date or that the key never expires", () => {
    expect(keyExpiryText(t, null, "zh")).toBe("长期有效");
    const now = new Date(2026, 5, 1, 10, 0).getTime();
    const futureSameYear = new Date(2026, 11, 31, 12, 30).toISOString();
    expect(keyExpiryText(t, futureSameYear, "zh", now)).toBe(
      "12/31 12:30 到期",
    );
    const past = new Date(2026, 0, 2, 8, 15).toISOString();
    expect(keyExpiryText(t, past, "zh", now)).toBe("01/02 08:15 已过期");
  });
});

describe("toolBlockedReason", () => {
  it("blocks every tool while the key itself cannot be used", () => {
    expect(
      toolBlockedReason(
        t,
        { app: "claude", supported: true },
        "expired",
        "已过期",
      ),
    ).toBe("Key 当前不可用（已过期）");
  });

  it("explains why the group does not fit a tool", () => {
    expect(
      toolBlockedReason(
        t,
        { app: "claude", supported: true },
        "active",
        "正常",
      ),
    ).toBeNull();
    expect(
      toolBlockedReason(
        t,
        { app: "codex", supported: false, reason: "platform" },
        "active",
        "正常",
      ),
    ).toBe("这个分组不能用于 Codex");
  });
});
