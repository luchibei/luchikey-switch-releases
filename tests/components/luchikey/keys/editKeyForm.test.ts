import { describe, expect, it } from "vitest";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import {
  endOfLocalDay,
  formValuesFromKey,
  keyUpdateFromForm,
  localDate,
} from "@/components/luchikey/keys/editKeyForm";
import { keyUpdateBody } from "@/lib/api/relayKeyEdit";

const key: RelayApiKey = {
  id: 5,
  key: "sk-test",
  name: "我的电脑",
  groupId: 3,
  groupIds: null,
  status: "active",
  quota: 20,
  quotaUsed: 4.5,
  expiresAt: null,
  rateLimit5h: 5,
  usage5h: 1,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: null,
};
const detail = {
  ipWhitelist: ["203.0.113.8"],
  ipBlacklist: [],
  concurrencyLimit: 0,
};

describe("editKeyForm", () => {
  const initial = formValuesFromKey(key, detail);

  it("fills the form from the key; unlimited limits are empty", () => {
    expect(initial).toMatchObject({
      name: "我的电脑",
      groupId: "3",
      active: true,
      quota: "20",
      neverExpires: true,
      ipWhitelist: "203.0.113.8",
      concurrencyLimit: "",
      rateLimit5h: "5",
      rateLimit1d: "",
    });
  });

  it("sends nothing when nothing changed", () => {
    expect(keyUpdateFromForm(initial, initial)).toEqual({ update: {} });
  });

  it("sends only the changed fields, in the gateway's terms", () => {
    const diff = keyUpdateFromForm(initial, {
      ...initial,
      name: "  办公室  ",
      active: false,
      quota: "",
      resetQuota: true,
      ipWhitelist: "203.0.113.8\n\n10.0.0.0/24\n203.0.113.8",
      rateLimit1d: "12.5",
    });
    expect(diff).toEqual({
      update: {
        name: "办公室",
        status: "inactive",
        quota: 0,
        resetQuota: true,
        ipWhitelist: ["203.0.113.8", "10.0.0.0/24"],
        rateLimit1d: 12.5,
      },
    });
    if ("update" in diff) {
      expect(keyUpdateBody(diff.update)).toEqual({
        name: "办公室",
        status: "inactive",
        quota: 0,
        reset_quota: true,
        ip_whitelist: ["203.0.113.8", "10.0.0.0/24"],
        rate_limit_1d: 12.5,
      });
    }
  });

  it("changes the group the way the console does", () => {
    const single = keyUpdateFromForm(initial, { ...initial, groupId: "7" });
    expect(single).toEqual({ update: { groupId: 7, groupIds: [7] } });
    if ("update" in single) {
      expect(keyUpdateBody(single.update)).toEqual({
        group_id: 7,
        group_ids: [7],
      });
    }

    // 「同时使用其他分组」的 Key：换主分组时其余分组保留，主分组排第一
    const multi = formValuesFromKey({ ...key, groupIds: [3, 8, 9] }, detail);
    expect(multi.extraGroupIds).toEqual([8, 9]);
    expect(keyUpdateFromForm(multi, { ...multi, groupId: "7" })).toEqual({
      update: { groupId: 7, groupIds: [7, 8, 9] },
    });
    // 选的是原来的一个附属分组：它挪到第一，不重复
    expect(keyUpdateFromForm(multi, { ...multi, groupId: "9" })).toEqual({
      update: { groupId: 9, groupIds: [9, 8] },
    });
  });

  it("takes the groups from the fresh detail when the gateway gives them", () => {
    // 列表是旧的（只有一个分组），详情里已经多了两个
    const fresh = formValuesFromKey(
      { ...key, groupIds: [3] },
      { ...detail, groupId: 3, groupIds: [3, 8, 9] },
    );
    expect(fresh.groupId).toBe("3");
    expect(fresh.extraGroupIds).toEqual([8, 9]);
    // 详情说没有分组
    const none = formValuesFromKey(key, { ...detail, groupId: null });
    expect(none.groupId).toBe("");
    expect(none.extraGroupIds).toEqual([]);
    // 老网关的详情里没有分组字段：用列表的
    expect(
      formValuesFromKey({ ...key, groupIds: [3, 7] }, detail).extraGroupIds,
    ).toEqual([7]);
  });

  it("sends the whole group list when only the other groups change", () => {
    const multi = formValuesFromKey({ ...key, groupIds: [3, 8] }, detail);
    // 加一个、去掉一个：主分组排第一
    expect(keyUpdateFromForm(multi, { ...multi, extraGroupIds: [9] })).toEqual({
      update: { groupId: 3, groupIds: [3, 9] },
    });
    // 全部去掉：只剩主分组
    expect(keyUpdateFromForm(multi, { ...multi, extraGroupIds: [] })).toEqual({
      update: { groupId: 3, groupIds: [3] },
    });
    // 顺序变了不算改
    const two = formValuesFromKey({ ...key, groupIds: [3, 8, 9] }, detail);
    expect(keyUpdateFromForm(two, { ...two, extraGroupIds: [9, 8] })).toEqual({
      update: {},
    });
  });

  it("sets and clears the expiry date", () => {
    const set = keyUpdateFromForm(initial, {
      ...initial,
      neverExpires: false,
      expiryDate: "2026-12-31",
    });
    expect(set).toEqual({ update: { expiresAt: endOfLocalDay("2026-12-31") } });

    const dated = formValuesFromKey(
      { ...key, expiresAt: "2026-12-31T15:59:59Z" },
      detail,
    );
    const cleared = keyUpdateFromForm(dated, { ...dated, neverExpires: true });
    expect(cleared).toEqual({ update: { expiresAt: null } });
    if ("update" in cleared) {
      // 网关：空字符串表示清掉到期时间
      expect(keyUpdateBody(cleared.update)).toEqual({ expires_at: "" });
    }
  });

  it("points at the first bad input", () => {
    expect(keyUpdateFromForm(initial, { ...initial, name: " " })).toEqual({
      problem: "needName",
    });
    expect(keyUpdateFromForm(initial, { ...initial, quota: "-1" })).toEqual({
      problem: "badQuota",
    });
    expect(keyUpdateFromForm(initial, { ...initial, quota: "0x10" })).toEqual({
      problem: "badQuota",
    });
    expect(keyUpdateFromForm(initial, { ...initial, quota: "1e5" })).toEqual({
      problem: "badQuota",
    });
    expect(
      keyUpdateFromForm(initial, { ...initial, concurrencyLimit: "1.5" }),
    ).toEqual({ problem: "badConcurrency" });
    expect(
      keyUpdateFromForm(initial, { ...initial, concurrencyLimit: "+3" }),
    ).toEqual({ problem: "badConcurrency" });
    expect(
      keyUpdateFromForm(initial, { ...initial, rateLimit7d: "x" }),
    ).toEqual({
      problem: "badRateLimit",
    });
    expect(
      keyUpdateFromForm(initial, { ...initial, ipBlacklist: "not an ip" }),
    ).toEqual({ problem: "badIp" });
    expect(
      keyUpdateFromForm(initial, {
        ...initial,
        neverExpires: false,
        expiryDate: "2026-02-30",
      }),
    ).toEqual({ problem: "badExpiry" });
  });

  it("converts dates in the local time zone", () => {
    const end = endOfLocalDay("2026-12-31");
    expect(end).not.toBeNull();
    expect(localDate(end)).toBe("2026-12-31");
    expect(localDate("garbage")).toBe("");
    expect(endOfLocalDay("31/12/2026")).toBeNull();
  });

  it("pairs openaiDefaultServiceTier and openaiDefaultFastMode on change", () => {
    const priority = keyUpdateFromForm(initial, {
      ...initial,
      openaiServiceTier: "priority",
    });
    expect(priority).toEqual({
      update: {
        openaiDefaultServiceTier: "priority",
        openaiDefaultFastMode: true,
      },
    });
    if ("update" in priority) {
      expect(keyUpdateBody(priority.update)).toEqual({
        openai_default_service_tier: "priority",
        openai_default_fast_mode: true,
      });
    }

    const fromFast = formValuesFromKey(
      {
        ...key,
        openaiDefaultServiceTier: "ultrafast",
        openaiDefaultFastMode: true,
      },
      detail,
    );
    expect(fromFast.openaiServiceTier).toBe("ultrafast");

    const backToDefault = keyUpdateFromForm(fromFast, {
      ...fromFast,
      openaiServiceTier: "default",
    });
    expect(backToDefault).toEqual({
      update: {
        openaiDefaultServiceTier: "default",
        openaiDefaultFastMode: false,
      },
    });
  });
});
