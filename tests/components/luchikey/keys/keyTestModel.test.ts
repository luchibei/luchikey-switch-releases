import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayKeyTestResult } from "@/lib/api/relayAccount";
import {
  keyTestFailureReason,
  keyTestMessage,
  keyTestSupportDetail,
} from "@/components/luchikey/keys/keyTestModel";

const t = i18n.t.bind(i18n);
const done = (result: Partial<RelayKeyTestResult>) => ({
  phase: "done" as const,
  result: { ok: false, latencyMs: 80, ...result },
});

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("key test wording", () => {
  it("says the connection works with latency and model count, never balance", () => {
    const message = keyTestMessage(
      t,
      done({ ok: true, status: 200, latencyMs: 123.6, modelCount: 12 }),
    );
    expect(message).toEqual({
      ok: true,
      text: "连接正常 · 延迟 124 ms · 可用模型 12 个",
    });
    expect(message?.text).not.toMatch(/余额|额度/);
    expect(keyTestMessage(t, done({ ok: true, latencyMs: 40 }))?.text).toBe(
      "连接正常 · 延迟 40 ms",
    );
  });

  it.each([
    ["unauthorized", 401, "Key 无效或已停用"],
    ["forbidden", 403, "分组或 IP 限制不允许使用这把 Key"],
    ["rateLimited", 429, "请求太频繁，被限流了，请稍后再试"],
    ["server", 502, "服务器暂时出错，请稍后再试"],
    ["unexpectedResponse", 200, "服务器的回应不对"],
  ] as const)(
    "explains %s failures with the status",
    (errorKind, status, text) => {
      expect(
        keyTestFailureReason(t, { ok: false, latencyMs: 5, errorKind, status }),
      ).toBe(`${text}（HTTP ${status}）`);
    },
  );

  it.each([
    ["network", "连不上服务器，请检查网络或代理"],
    ["timeout", "服务器 15 秒内没有响应"],
  ] as const)("explains %s failures without a status", (errorKind, text) => {
    expect(keyTestMessage(t, done({ errorKind }))?.text).toBe(
      `连接失败：${text}`,
    );
  });

  it("prefers the gateway's reason code when it knows it", () => {
    expect(
      keyTestFailureReason(t, {
        ok: false,
        latencyMs: 5,
        status: 403,
        errorKind: "forbidden",
        reason: "API_KEY_EXPIRED",
      }),
    ).toBe("Key 已过期（HTTP 403）");
    // 认不出的原因码、原型上的名字：按错误类别说
    expect(
      keyTestFailureReason(t, {
        ok: false,
        latencyMs: 5,
        errorKind: "unauthorized",
        reason: "constructor",
      }),
    ).toBe("Key 无效或已停用");
  });

  it("says when the test itself could not run", () => {
    expect(
      keyTestMessage(t, {
        phase: "error",
        error: { kind: "notFound", status: 404, message: "key not found" },
      })?.text,
    ).toMatch(/^没能测试：/);
    expect(keyTestMessage(t, { phase: "running" })).toBeNull();
  });

  it("gives support the key name, id, reason and codes, but never the key", () => {
    const detail = keyTestSupportDetail(
      t,
      { id: 7, name: "办公室" },
      done({
        errorKind: "forbidden",
        reason: "GROUP_NOT_ALLOWED",
        status: 403,
      }),
    );
    expect(detail).toBe(
      "Key「办公室」（#7）：连接失败：这把 Key 的分组不允许使用（HTTP 403） [forbidden / GROUP_NOT_ALLOWED]",
    );
  });
});
