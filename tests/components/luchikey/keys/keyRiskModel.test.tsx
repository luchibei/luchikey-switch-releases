import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { KeyRiskNotice } from "@/lib/api/relayKeyRisk";
import { formatDateTime } from "@/lib/luchikey/format";
import {
  affectedKeys,
  isNotFoundError,
  keyRiskAcknowledgedText,
  keyRiskMeta,
  keyRiskRuleText,
  keyRiskTitle,
  markAcknowledged,
  nextOpenRiskId,
  pendingKeyRisks,
} from "@/components/luchikey/keys/keyRiskModel";

/** 把键和参数原样拼出来：测的是选了哪句、带了什么 */
const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key} ${JSON.stringify(options)}` : key) as unknown as TFunction;

const notice = (overrides: Partial<KeyRiskNotice> = {}): KeyRiskNotice => ({
  id: 41,
  generation: 3,
  rule: "key_ip_spread",
  state: "pending",
  keyIds: [1],
  keys: [{ id: 1, name: "我的电脑" }],
  firstSeen: "2026-11-24T01:00:00Z",
  lastSeen: "2026-11-24T02:30:00Z",
  attempts: 2,
  maxReminders: 3,
  acknowledgedAt: null,
  ...overrides,
});

const apiKey = (overrides: Partial<RelayApiKey>): RelayApiKey => ({
  id: 1,
  key: "sk-claude-0001aaaa",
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
  ...overrides,
});

describe("keyRiskModel", () => {
  it("names the known rule and shows unknown rule codes as they are", () => {
    expect(keyRiskRuleText(t, "key_ip_spread")).toBe(
      "luchikey.keyRisk.rules.key_ip_spread",
    );
    expect(keyRiskRuleText(t, "cross_user_ip")).toBe("cross_user_ip");
    expect(keyRiskRuleText(t, "")).toBe("luchikey.keyRisk.rules.unknown");
  });

  it("writes when it was last seen and how many reminders went out", () => {
    const reminders = 'luchikey.keyRisk.attempts {"attempts":2,"max":3}';
    expect(
      keyRiskMeta(t, notice({ firstSeen: null, lastSeen: null }), "zh"),
    ).toBe(reminders);
    expect(
      keyRiskMeta(
        t,
        notice({ firstSeen: null, lastSeen: null, maxReminders: 0 }),
        "zh",
      ),
    ).toBe('luchikey.keyRisk.attemptsOnly {"attempts":2}');
    // 没有最近一次的时间时用第一次的
    const time = formatDateTime("2026-11-24T01:00:00Z", "zh");
    expect(keyRiskMeta(t, notice({ lastSeen: null }), "zh")).toBe(
      `luchikey.keyRisk.lastSeen ${JSON.stringify({ time })} · ${reminders}`,
    );
  });

  it("keeps every alert the gateway has not cleared, waiting ones first", () => {
    const seen = notice({ id: 42, acknowledgedAt: "2026-11-25T08:00:00Z" });
    const waiting = notice();
    const resolved = notice({ id: 39, state: "resolved" });
    const ignored = notice({ id: 38, state: "ignored" });
    const older = notice({ id: 37 });
    const olderSeen = notice({
      id: 36,
      acknowledgedAt: "2026-11-20T08:00:00Z",
    });
    expect(pendingKeyRisks(undefined, null)).toEqual([]);
    // 知晓过的还在（风险没解除），排在待处理的后面；已解除、已忽略的不显示；各自照网关的顺序
    expect(
      pendingKeyRisks(
        [seen, waiting, resolved, ignored, older, olderSeen],
        null,
      ),
    ).toEqual([waiting, older, seen, olderSeen]);
  });

  it("shows nothing when the gateway lacks the feature, and the last alerts when it is busy", () => {
    const waiting = notice();
    const seen = notice({ id: 40, acknowledgedAt: "2026-11-25T08:00:00Z" });
    // 网关没有这项功能：缓存里的旧数据也不显示；网关忙：照旧显示上次的
    expect(
      pendingKeyRisks([waiting, seen], {
        kind: "notFound",
        status: 404,
        message: "",
      }),
    ).toEqual([]);
    expect(
      pendingKeyRisks([waiting, seen], {
        kind: "server",
        status: 503,
        message: "",
      }),
    ).toEqual([waiting, seen]);
  });

  it("titles the card by what still needs attention without calling the risk gone", () => {
    expect(keyRiskTitle(t, 2, 0)).toBe('luchikey.keyRisk.title {"count":2}');
    expect(keyRiskTitle(t, 1, 3)).toBe(
      'luchikey.keyRisk.titleBoth {"count":1,"seen":3}',
    );
    // 全都知晓过：标题说风险还没解除
    expect(keyRiskTitle(t, 0, 2)).toBe(
      'luchikey.keyRisk.titleSeen {"count":2}',
    );
  });

  it("labels an acknowledged alert with the time it was acknowledged", () => {
    const time = formatDateTime("2026-11-25T08:00:00Z", "zh");
    expect(keyRiskAcknowledgedText(t, "2026-11-25T08:00:00Z", "zh")).toBe(
      `luchikey.keyRisk.acknowledgedAt ${JSON.stringify({ time })}`,
    );
  });

  it("finds the waiting alert after the one just acknowledged", () => {
    const order = [41, 40, 39];
    const open = (...ids: number[]) => ids.map((id) => notice({ id }));
    expect(nextOpenRiskId(order, 41, open(40, 39))).toBe(40);
    // 后面那条也已经不待处理了：再往后找
    expect(nextOpenRiskId(order, 41, open(39))).toBe(39);
    // 知晓的是最后一条：前面还有也不往回找（焦点放到标题上）
    expect(nextOpenRiskId(order, 39, open(41, 40))).toBeUndefined();
    expect(nextOpenRiskId([41], 41, [])).toBeUndefined();
  });

  it("tells a 404 apart from other errors", () => {
    expect(isNotFoundError({ kind: "notFound", message: "gone" })).toBe(true);
    expect(
      isNotFoundError({ kind: "invalidRequest", status: 404, message: "" }),
    ).toBe(true);
    expect(isNotFoundError({ kind: "server", status: 503, message: "" })).toBe(
      false,
    );
    expect(isNotFoundError(new Error("boom"))).toBe(false);
  });

  it("lists the user's own keys of an alert, preferring the current names", () => {
    const listed = apiKey({ name: "新名字" });
    expect(
      affectedKeys(
        notice({
          keyIds: [1, 2, 7],
          keys: [
            { id: 1, name: "旧名字" },
            { id: 2, name: "备用" },
          ],
        }),
        [listed],
        false,
      ),
    ).toEqual([
      { id: 1, name: "新名字", apiKey: listed, deleted: false },
      // Key 列表还没取到：只写名字，不说删没删
      { id: 2, name: "备用", apiKey: null, deleted: false },
    ]);
  });

  it("treats keys missing from a loaded key list as deleted", () => {
    const listed = apiKey({});
    // 网关删 Key 只打删除标记：提醒里照样带着已删的那把的编号和名字
    const alert = notice({
      keyIds: [1, 5, 7],
      keys: [
        { id: 1, name: "我的电脑" },
        { id: 5, name: "laptop" },
      ],
    });
    expect(affectedKeys(alert, [listed], true)).toEqual([
      { id: 1, name: "我的电脑", apiKey: listed, deleted: false },
      { id: 5, name: "laptop", apiKey: null, deleted: true },
    ]);
    // 一把都不剩（全删了）也照样列出来、标已删除
    expect(affectedKeys(alert, [], true)).toEqual([
      { id: 1, name: "我的电脑", apiKey: null, deleted: true },
      { id: 5, name: "laptop", apiKey: null, deleted: true },
    ]);
  });

  it("marks one alert as acknowledged without changing the old list", () => {
    const first = notice();
    const second = notice({ id: 40 });
    const before = [first, second];
    const after = markAcknowledged(before, 41, "2026-11-25T08:00:00Z");
    expect(after).toEqual([
      { ...first, acknowledgedAt: "2026-11-25T08:00:00Z" },
      second,
    ]);
    expect(after?.[1]).toBe(second);
    expect(before[0].acknowledgedAt).toBeNull();
    expect(markAcknowledged(undefined, 41, "2026-11-25T08:00:00Z")).toBe(
      undefined,
    );
  });
});
