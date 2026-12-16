import { beforeEach, describe, expect, it, vi } from "vitest";
import { isRelayError, relayAccountApi } from "./relayAccount";

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

describe("relayAccountApi", () => {
  beforeEach(() => invoke.mockClear());

  it("signs in with the captcha answer", async () => {
    const input = {
      email: "user@example.com",
      password: "pw",
      captchaId: "cap_1",
      captchaAnswer: "AB12",
    };
    await relayAccountApi.login(input);
    expect(invoke).toHaveBeenLastCalledWith("relay_auth_login", { input });
  });

  it("sends the two-factor code as typed", async () => {
    await relayAccountApi.loginTwoFactor("123 456");
    expect(invoke).toHaveBeenLastCalledWith("relay_auth_login_2fa", {
      code: "123 456",
    });
  });

  it("calls the read-only commands without arguments", async () => {
    await relayAccountApi.status();
    await relayAccountApi.loginAgreement();
    await relayAccountApi.captcha();
    await relayAccountApi.dashboard();
    await relayAccountApi.usageTrend();
    await relayAccountApi.keys();
    await relayAccountApi.groups();
    await relayAccountApi.logout();
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "relay_account_status",
      "relay_login_agreement",
      "relay_auth_captcha",
      "relay_dashboard",
      "relay_usage_trend",
      "relay_keys_list",
      "relay_groups_list",
      "relay_auth_logout",
    ]);
  });

  it("fills missing key options with null and leaves the retired tier out", async () => {
    await relayAccountApi.createKey({ name: "Codex" });
    expect(invoke).toHaveBeenLastCalledWith("relay_key_create", {
      input: {
        name: "Codex",
        groupId: null,
        groupIds: null,
        quota: null,
        expiresInDays: null,
        requestId: null,
      },
    });
    // 旧调用方还带着按 Key 的 OpenAI 档位：网关已退役，不再发
    const legacy = {
      name: "Claude",
      groupId: 3,
      groupIds: [3, 7],
      quota: 20,
      expiresInDays: 30,
      requestId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      openaiDefaultServiceTier: "priority",
      openaiDefaultFastMode: true,
    };
    await relayAccountApi.createKey(legacy);
    expect(invoke).toHaveBeenLastCalledWith("relay_key_create", {
      input: {
        name: "Claude",
        groupId: 3,
        groupIds: [3, 7],
        quota: 20,
        expiresInDays: 30,
        requestId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      },
    });
  });

  it("passes the custom key, limits and IP rules only when set", async () => {
    await relayAccountApi.createKey({
      name: "Limited",
      customKey: "",
      concurrencyLimit: 4,
      rateLimit5h: 1.5,
      rateLimit1d: 0,
      rateLimit7d: null,
      ipWhitelist: ["203.0.113.8", "10.0.0.0/24"],
      ipBlacklist: [],
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_key_create", {
      input: {
        name: "Limited",
        groupId: null,
        groupIds: null,
        quota: null,
        expiresInDays: null,
        requestId: null,
        concurrencyLimit: 4,
        rateLimit5h: 1.5,
        rateLimit1d: 0,
        ipWhitelist: ["203.0.113.8", "10.0.0.0/24"],
        ipBlacklist: [],
      },
    });
    await relayAccountApi.createKey({
      name: "Mine",
      customKey: "sk-mine-0123456789abcdef",
      ipBlacklist: ["198.51.100.0/24"],
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_key_create", {
      input: {
        name: "Mine",
        groupId: null,
        groupIds: null,
        quota: null,
        expiresInDays: null,
        requestId: null,
        customKey: "sk-mine-0123456789abcdef",
        ipBlacklist: ["198.51.100.0/24"],
      },
    });
    // 负数照发：后端（Rust）在本机以 API_KEY_LIMIT_INVALID 拒绝，不到网关
    await relayAccountApi.createKey({ name: "Neg", rateLimit7d: -1 });
    expect(invoke).toHaveBeenLastCalledWith(
      "relay_key_create",
      expect.objectContaining({
        input: expect.objectContaining({ rateLimit7d: -1 }),
      }),
    );
  });

  it("sends the limit fields under the names the backend reads", async () => {
    // 和 Rust 的 create_key_input_reads_the_fields_the_frontend_sends 用同一份参数：后端不拒绝
    // 多余的字段，哪边改了字段名，那边的测试就读不到值
    await relayAccountApi.createKey({
      name: "k",
      groupId: 3,
      concurrencyLimit: 4,
      rateLimit5h: 1.5,
      rateLimit1d: 2,
      rateLimit7d: 3,
      ipWhitelist: ["203.0.113.8"],
      ipBlacklist: ["10.0.0.0/8"],
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_key_create", {
      input: {
        name: "k",
        groupId: 3,
        groupIds: null,
        quota: null,
        expiresInDays: null,
        requestId: null,
        concurrencyLimit: 4,
        rateLimit5h: 1.5,
        rateLimit1d: 2,
        rateLimit7d: 3,
        ipWhitelist: ["203.0.113.8"],
        ipBlacklist: ["10.0.0.0/8"],
      },
    });
  });

  it("refuses numbers JSON cannot carry before calling the backend", async () => {
    const cases = [
      [{ quota: Number.NaN }, "API_KEY_LIMIT_INVALID"],
      [{ rateLimit5h: Number.POSITIVE_INFINITY }, "API_KEY_LIMIT_INVALID"],
      [{ rateLimit7d: Number.NEGATIVE_INFINITY }, "API_KEY_LIMIT_INVALID"],
      [{ concurrencyLimit: 2.5 }, "INVALID_CONCURRENCY_LIMIT"],
      [{ concurrencyLimit: Number.NaN }, "INVALID_CONCURRENCY_LIMIT"],
    ] as const;
    for (const [limits, reason] of cases) {
      await expect(
        relayAccountApi.createKey({ name: "Bad", ...limits }),
      ).rejects.toMatchObject({ kind: "invalidRequest", reason });
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("passes ids and codes through", async () => {
    await relayAccountApi.keysUsage([1, 2]);
    expect(invoke).toHaveBeenLastCalledWith("relay_keys_usage", {
      ids: [1, 2],
    });
    await relayAccountApi.deleteKey(7);
    expect(invoke).toHaveBeenLastCalledWith("relay_key_delete", { id: 7 });
    await relayAccountApi.redeem("LK-1");
    expect(invoke).toHaveBeenLastCalledWith("relay_redeem", { code: "LK-1" });
  });
});

describe("isRelayError", () => {
  it("recognises the backend's structured errors", () => {
    expect(isRelayError({ kind: "network", message: "offline" })).toBe(true);
    expect(isRelayError("plain string")).toBe(false);
    expect(isRelayError(null)).toBe(false);
    expect(isRelayError({ kind: "network" })).toBe(false);
  });
});
