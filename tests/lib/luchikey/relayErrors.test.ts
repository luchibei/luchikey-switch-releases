import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  formatWait,
  isSignedOutError,
  isTransientError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";

const t = i18n.t.bind(i18n);

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("relayErrorMessage", () => {
  it("maps each kind to a localized message", () => {
    expect(
      relayErrorMessage(t, { kind: "invalidCredentials", message: "x" }),
    ).toBe("邮箱或密码不对");
    expect(relayErrorMessage(t, { kind: "captchaInvalid", message: "x" })).toBe(
      "验证码不对或已过期，已换一张新的",
    );
  });

  it("prefers a specific message for known gateway reasons", () => {
    expect(
      relayErrorMessage(t, {
        kind: "conflict",
        reason: "REDEEM_CODE_USED",
        message: "redeem code already used",
      }),
    ).toBe("这个兑换码已经用过了");
  });

  it("names a disabled account even when it arrives as an expired session", () => {
    expect(
      relayErrorMessage(t, {
        kind: "sessionExpired",
        reason: "USER_NOT_ACTIVE",
        status: 403,
        message: "user is not active",
      }),
    ).toBe("账号已停用，请联系客服");
  });

  it("says which payment switch the gateway turned off", () => {
    expect(
      relayErrorMessage(t, {
        kind: "forbidden",
        reason: "PAYMENT_DISABLED",
        status: 403,
        message: "payment is disabled",
      }),
    ).toBe("在线支付暂时关闭了，可以改用兑换码");
    expect(
      relayErrorMessage(t, {
        kind: "forbidden",
        reason: "BALANCE_PAYMENT_DISABLED",
        status: 403,
        message: "balance payment is disabled",
      }),
    ).toBe("站点当前仅开放购买订阅套餐，已关闭余额直充");
  });

  it("has no special text for the stale PAYMENT_BALANCE_DISABLED code", () => {
    const stale = (kind: "forbidden" | "invalidRequest") =>
      relayErrorMessage(t, {
        kind,
        reason: "PAYMENT_BALANCE_DISABLED",
        message: "balance payment is disabled",
      });
    expect(stale("forbidden")).toBe("没有权限做这个操作");
    expect(stale("invalidRequest")).toBe("填写的内容有误，请检查后重试");
  });

  it("says how long to wait when rate limited", () => {
    expect(
      relayErrorMessage(t, {
        kind: "rateLimited",
        retryAfter: 120,
        message: "x",
      }),
    ).toBe("操作太频繁，请 2 分钟 后再试");
    expect(relayErrorMessage(t, { kind: "rateLimited", message: "x" })).toBe(
      "操作太频繁，请稍后再试",
    );
    expect(formatWait(t, 30)).toBe("30 秒");
  });

  it("shows local details and unknown errors", () => {
    expect(
      relayErrorMessage(t, { kind: "local", message: "disk full" }),
    ).toContain("disk full");
    expect(relayErrorMessage(t, new Error("boom"))).toContain("boom");
  });

  it("maps MCP, status monitor, studio, and http init reason codes", () => {
    const reasons = [
      "MCP_GRANT_LIMIT",
      "MCP_GRANT_NOT_FOUND",
      "MCP_LINK_INVALID",
      "MCP_REDIRECT_NOT_LOOPBACK",
      "MCP_CONSENT_EXPIRED",
      "CHANNEL_MONITOR_MODE_MISMATCH",
      "STUDIO_OPEN_FAILED",
      "HTTP_CLIENT_INIT_FAILED",
    ];
    for (const reason of reasons) {
      const msg = relayErrorMessage(t, {
        kind: "unknown",
        reason,
        message: "raw-fallback",
      });
      expect(msg).not.toBe("raw-fallback");
      expect(msg.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("error classes", () => {
  it("tells sign-out and transient errors apart", () => {
    expect(isSignedOutError({ kind: "sessionExpired", message: "" })).toBe(
      true,
    );
    expect(isSignedOutError({ kind: "notSignedIn", message: "" })).toBe(true);
    expect(isSignedOutError({ kind: "network", message: "" })).toBe(false);
    expect(isTransientError({ kind: "network", message: "" })).toBe(true);
    expect(isTransientError({ kind: "server", message: "" })).toBe(true);
    expect(isTransientError({ kind: "conflict", message: "" })).toBe(false);
    expect(isTransientError("text")).toBe(false);
  });
});
