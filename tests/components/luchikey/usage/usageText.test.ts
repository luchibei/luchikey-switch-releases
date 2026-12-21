import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import {
  errorDiagnosisKey,
  errorRequestType,
  transportMessage,
} from "@/components/luchikey/usage/usageText";

const fakeT = ((key: string, opts?: Record<string, unknown>) =>
  opts?.protocol
    ? `${key}:${String(opts.protocol)}`
    : key) as unknown as TFunction;

describe("errorDiagnosisKey", () => {
  it.each([
    [
      {
        category: "invalid_request",
        statusCode: 400,
        message: "thinking is not supported",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.thinking",
    ],
    [
      {
        category: "auth",
        statusCode: 403,
        message: "image_gen tool not allowed",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.imageGen",
    ],
    [
      {
        category: "auth",
        statusCode: 403,
        message: "insufficient balance",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.balance",
    ],
    [
      {
        category: "quota",
        statusCode: 429,
        message: "too fast",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.balance",
    ],
    [
      {
        category: "invalid_request",
        statusCode: 404,
        message: "not found",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.model",
    ],
    [
      {
        category: "invalid_request",
        statusCode: 400,
        message: "model foo not found",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.model",
    ],
    [
      {
        category: "invalid_request",
        statusCode: 409,
        message: "conflict",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.sessionBound",
    ],
    [
      {
        category: "rate_limit",
        statusCode: 429,
        message: "slow down",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.rateLimit",
    ],
    [
      {
        category: "rate_limit",
        statusCode: 400,
        message: "rpm exceeded",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.rateLimit",
    ],
    [
      {
        category: "upstream",
        statusCode: 503,
        message: "unavailable",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.upstream",
    ],
    [
      {
        category: "transport_error",
        statusCode: 200,
        message: "stream reset",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.upstream",
    ],
    [
      {
        category: "auth",
        statusCode: 401,
        message: "unauthorized",
        errorBody: "",
      },
      "luchikey.usage.errors.hint.401",
    ],
    [
      {
        category: "other",
        statusCode: 418,
        message: "teapot",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.generic",
    ],
    [
      {
        category: "upstream",
        statusCode: 402,
        message: "insufficient balance",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.upstream",
    ],
    [
      {
        category: "quota",
        statusCode: 403,
        message: "request failed",
        errorBody: '{"error":{"message":"余额不足"}}',
      },
      "luchikey.usageErrors.diagnosis.upstream",
    ],
    [
      {
        category: "invalid_request",
        statusCode: 400,
        message: "new-api thinking error",
        errorBody: "",
      },
      "luchikey.usageErrors.diagnosis.upstream",
    ],
  ])("maps %j -> %s", (input, expected) => {
    expect(errorDiagnosisKey(input)).toBe(expected);
  });
});

describe("transportMessage", () => {
  it("formats whitelisted reset reasons and omits unknown ones", () => {
    expect(
      transportMessage(fakeT, {
        category: "transport_error",
        message: "raw",
        resetReason: "CANCEL",
      }),
    ).toBe("luchikey.usageErrors.peerReset:HTTP/2 CANCEL");
    expect(
      transportMessage(fakeT, {
        category: "transport_error",
        message: "raw",
        resetReason: "FOO",
      }),
    ).toBe("luchikey.usageErrors.peerReset:HTTP/2");
    expect(
      transportMessage(fakeT, {
        category: "upstream",
        message: "upstream failed",
        resetReason: "CANCEL",
      }),
    ).toBe("upstream failed");
  });
});

describe("errorRequestType", () => {
  it("maps numeric codes and falls back to stream boolean", () => {
    expect(errorRequestType(1, true)).toBe("sync");
    expect(errorRequestType(2, false)).toBe("stream");
    expect(errorRequestType(3, null)).toBe("ws_v2");
    expect(errorRequestType(4, null)).toBe("cyber");
    expect(errorRequestType(5, null)).toBe("live");
    expect(errorRequestType(0, true)).toBe("stream");
    expect(errorRequestType(0, false)).toBe("sync");
    expect(errorRequestType(null, null)).toBeNull();
  });
});
