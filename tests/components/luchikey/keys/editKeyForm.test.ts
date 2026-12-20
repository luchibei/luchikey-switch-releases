import { describe, expect, it } from "vitest";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import {
  formValuesFromKey,
  ipList,
  isValidIpOrCidr,
  keyUpdateFromForm,
} from "@/components/luchikey/keys/editKeyForm";
import {
  fromLocalInput,
  toLocalInput,
} from "@/components/luchikey/keys/expiryModel";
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
      ipWhitelist: "203.0.113.8\n\n10.0.0.0/24\n203.0.113.8",
      rateLimit1d: "12.5",
    });
    expect(diff).toEqual({
      update: {
        name: "办公室",
        status: "inactive",
        quota: 0,
        ipWhitelist: ["203.0.113.8", "10.0.0.0/24"],
        rateLimit1d: 12.5,
      },
    });
    if ("update" in diff) {
      expect(keyUpdateBody(diff.update)).toEqual({
        name: "办公室",
        status: "inactive",
        quota: 0,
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
    const now = Date.parse("2026-01-01T00:00:00Z");
    const set = keyUpdateFromForm(
      initial,
      {
        ...initial,
        neverExpires: false,
        expiryAt: "2026-12-31T23:59",
      },
      now,
    );
    expect(set).toEqual({
      update: { expiresAt: fromLocalInput("2026-12-31T23:59") },
    });

    const dated = formValuesFromKey(
      { ...key, expiresAt: "2026-12-31T15:59:00Z" },
      detail,
    );
    const cleared = keyUpdateFromForm(
      dated,
      { ...dated, neverExpires: true },
      now,
    );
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
        expiryAt: "2026-02-30T12:00",
      }),
    ).toEqual({ problem: "badExpiry" });
  });

  it("converts dates in the local time zone", () => {
    const iso = fromLocalInput("2026-12-31T18:30");
    expect(iso).not.toBeNull();
    expect(toLocalInput(iso)).toBe("2026-12-31T18:30");
    expect(toLocalInput("garbage")).toBe("");
    expect(fromLocalInput("31/12/2026")).toBeNull();
  });

  it("never sends tier fields, even for a key that stored a tier", () => {
    const fromFast = formValuesFromKey(
      {
        ...key,
        openaiDefaultServiceTier: "ultrafast",
        openaiDefaultFastMode: true,
      },
      detail,
    );
    expect(fromFast).not.toHaveProperty("openaiServiceTier");

    const renamed = keyUpdateFromForm(fromFast, {
      ...fromFast,
      name: "新名称",
    });
    expect(renamed).toEqual({ update: { name: "新名称" } });
    if ("update" in renamed) {
      expect(keyUpdateBody(renamed.update)).toEqual({ name: "新名称" });
    }
  });

  it("diffs and serializes allowedModels only when changed", () => {
    const withModels = formValuesFromKey(key, {
      ...detail,
      allowedModels: ["gpt-6.2-sol", "claude-sonnet-4-6"],
    });
    expect(withModels.allowedModels).toEqual([
      "gpt-6.2-sol",
      "claude-sonnet-4-6",
    ]);
    // 顺序变化不算修改
    expect(
      keyUpdateFromForm(withModels, {
        ...withModels,
        allowedModels: ["claude-sonnet-4-6", "gpt-6.2-sol"],
      }),
    ).toEqual({ update: {} });
    // 清空表示不限制，发送空数组
    const cleared = keyUpdateFromForm(withModels, {
      ...withModels,
      allowedModels: [],
    });
    expect(cleared).toEqual({ update: { allowedModels: [] } });
    if ("update" in cleared) {
      expect(keyUpdateBody(cleared.update)).toEqual({ allowed_models: [] });
    }
  });

  it("allows non-expiry edits on an already-expired key without badExpiry, while rejecting new past expiry", () => {
    const now = Date.parse("2026-06-01T00:00:00Z");
    const expiredInitial = formValuesFromKey(
      { ...key, status: "expired", expiresAt: "2025-01-01T00:00:00Z" },
      detail,
    );
    expect(expiredInitial.neverExpires).toBe(false);

    // 只改名字和 IP，不动到期时间：允许保存且不发送 expiresAt
    const renamed = keyUpdateFromForm(
      expiredInitial,
      { ...expiredInitial, name: "过期改名", ipWhitelist: "10.0.0.1" },
      now,
    );
    expect(renamed).toEqual({
      update: { name: "过期改名", ipWhitelist: ["10.0.0.1"] },
    });

    // 显式把到期时间改成另一个过去时间：仍拒绝
    const badPast = keyUpdateFromForm(
      expiredInitial,
      { ...expiredInitial, expiryAt: "2025-06-01T12:00" },
      now,
    );
    expect(badPast).toEqual({ problem: "badExpiry" });
  });
});

describe("isValidIpOrCidr & ipList (aligned with key_rules.rs)", () => {
  it("accepts valid IPv4, IPv6, IPv4-mapped IPv6 and CIDR masks", () => {
    for (const good of [
      "203.0.113.8",
      "0.0.0.0",
      "255.255.255.255",
      "10.0.0.0/24",
      "10.0.0.1/32",
      "0.0.0.0/0",
      "10.0.0.0/024",
      "::",
      "::1",
      "2001:db8::1",
      "2001:DB8::/32",
      "::ffff:192.0.2.1",
      "::ffff:192.0.2.0/120",
      "2001:db8::/128",
      "2001:0db8:0000:0000:0000:ff00:0042:8329",
    ]) {
      expect(isValidIpOrCidr(good), `${good} should be accepted`).toBe(true);
    }
  });

  it("rejects leading zeros in IPv4, zone IDs in IPv6, and invalid CIDR prefixes", () => {
    for (const bad of [
      "",
      "abc",
      "localhost",
      "999.1.1.1",
      "256.0.0.1",
      "10.0.0",
      "01.2.3.4",
      "1.02.3.4",
      "1.2.3.00",
      "1.2.3.4 ",
      " 1.2.3.4",
      "10.0.0.0/33",
      "2001:db8::/129",
      "10.0.0.0/",
      "/24",
      "10.0.0.0/+8",
      "10.0.0.0/-8",
      "10.0.0.0/ 8",
      "10.0.0.0/8/8",
      "10.0.0.0/99999999999",
      "fe80::1%eth0",
      "[::1]",
      "2001:db8:::1",
      "1::2::3",
      "1:2:3:4:5:6:7::8",
      "::ffff:01.0.2.1",
      "1.2.3.4\n5.6.7.8",
    ]) {
      expect(
        isValidIpOrCidr(bad),
        `${JSON.stringify(bad)} should be refused`,
      ).toBe(false);
    }
  });

  it("property: rejects every IPv4 octet > 255 or with leading zero, and every out-of-range CIDR prefix", () => {
    for (let octet = 0; octet <= 300; octet += 17) {
      const expected = octet <= 255;
      expect(isValidIpOrCidr(`10.0.0.${octet}`)).toBe(expected);
      if (octet >= 1 && octet <= 99) {
        expect(isValidIpOrCidr(`10.0.0.0${octet}`)).toBe(false);
      }
    }
    for (let prefix = 0; prefix <= 140; prefix += 1) {
      expect(isValidIpOrCidr(`10.0.0.0/${prefix}`)).toBe(prefix <= 32);
      expect(isValidIpOrCidr(`2001:db8::/${prefix}`)).toBe(prefix <= 128);
    }
    expect(ipList(" 10.0.0.0/24 \n\n 10.0.0.0/24 \n ::1 ")).toEqual([
      "10.0.0.0/24",
      "::1",
    ]);
    expect(ipList("01.2.3.4")).toBeNull();
  });
});
