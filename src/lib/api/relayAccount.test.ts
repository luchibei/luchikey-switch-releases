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

  it("fills missing key options with null", async () => {
    await relayAccountApi.createKey({ name: "Codex" });
    expect(invoke).toHaveBeenLastCalledWith("relay_key_create", {
      input: {
        name: "Codex",
        groupId: null,
        groupIds: null,
        quota: null,
        expiresInDays: null,
        requestId: null,
        openaiDefaultServiceTier: null,
        openaiDefaultFastMode: null,
      },
    });
    await relayAccountApi.createKey({
      name: "Claude",
      groupId: 3,
      groupIds: [3, 7],
      quota: 20,
      expiresInDays: 30,
      requestId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      openaiDefaultServiceTier: "priority",
      openaiDefaultFastMode: true,
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_key_create", {
      input: {
        name: "Claude",
        groupId: 3,
        groupIds: [3, 7],
        quota: 20,
        expiresInDays: 30,
        requestId: "0f8fad5b-d9cb-469f-a165-70867728950e",
        openaiDefaultServiceTier: "priority",
        openaiDefaultFastMode: true,
      },
    });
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
