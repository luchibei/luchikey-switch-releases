import { beforeEach, describe, expect, it } from "vitest";
import {
  clearOrderAttempt,
  clearStoredPayments,
  readOrderAttempt,
  saveOrderAttempt,
} from "@/lib/luchikey/paymentStore";
import {
  computeOrderPollInterval,
  ORDER_MAX_RETRY_AFTER_MS,
  ORDER_MIN_RETRY_AFTER_MS,
  ORDER_POLL_MS,
} from "./useOrderWatch";

beforeEach(() => {
  localStorage.clear();
});

describe("paymentStore cross-window / restart attempt persistence", () => {
  it("persists unsettled attempts by userId and scope across simulated restart", () => {
    const now = 1_700_000_000_000;
    saveOrderAttempt(
      {
        userId: 101,
        scope: "topup",
        fingerprint: "10|alipay|0",
        key: "key-101",
        retryable: true,
      },
      now,
    );
    saveOrderAttempt(
      {
        userId: 202,
        scope: "topup",
        fingerprint: "20|wxpay|0",
        key: "key-202",
        retryable: true,
      },
      now,
    );

    expect(readOrderAttempt(101, "topup", now + 5000)?.key).toBe("key-101");
    expect(readOrderAttempt(101, "subscription", now + 5000)).toBeNull();
    expect(readOrderAttempt(202, "topup", now + 5000)?.key).toBe("key-202");

    // Expires after 30 minutes
    expect(readOrderAttempt(101, "topup", now + 31 * 60_000)).toBeNull();

    // Clear single scope
    clearOrderAttempt(101, "topup", now + 1000);
    expect(readOrderAttempt(101, "topup", now + 1000)).toBeNull();
    expect(readOrderAttempt(202, "topup", now + 1000)?.key).toBe("key-202");

    // Sign out clears all stored payments and attempts
    clearStoredPayments();
    expect(readOrderAttempt(202, "topup", now + 1000)).toBeNull();
  });
});

describe("computeOrderPollInterval retryAfter floor", () => {
  it("enforces minimum floor when rateLimited retryAfter is 0, tiny, negative, NaN, or missing", () => {
    for (const retryAfter of [0, 0.05, 1, -10, Number.NaN, undefined]) {
      const interval = computeOrderPollInterval({
        elapsedMs: 1000,
        status: "error",
        error: { kind: "rateLimited", message: "slow down", retryAfter },
        fetchFailureCount: 1,
      });
      expect(interval).not.toBe(false);
      expect(interval as number).toBeGreaterThanOrEqual(
        ORDER_MIN_RETRY_AFTER_MS,
      );
    }

    expect(
      computeOrderPollInterval({
        elapsedMs: 1000,
        status: "error",
        error: { kind: "rateLimited", message: "slow down", retryAfter: 12 },
        fetchFailureCount: 1,
      }),
    ).toBe(12_000);

    expect(
      computeOrderPollInterval({
        elapsedMs: 1000,
        status: "error",
        error: { kind: "rateLimited", message: "slow down", retryAfter: 120 },
        fetchFailureCount: 1,
      }),
    ).toBe(120_000);

    expect(
      computeOrderPollInterval({
        elapsedMs: 1000,
        status: "error",
        error: { kind: "rateLimited", message: "slow down", retryAfter: 600 },
        fetchFailureCount: 1,
      }),
    ).toBe(ORDER_MAX_RETRY_AFTER_MS);
  });

  it("stops on terminal errors, timeout, or reviewRequired", () => {
    expect(
      computeOrderPollInterval({
        elapsedMs: 36 * 60_000,
        status: "success",
        error: null,
        fetchFailureCount: 0,
      }),
    ).toBe(false);

    expect(
      computeOrderPollInterval({
        elapsedMs: 1000,
        status: "error",
        error: { kind: "notFound", message: "missing" },
        fetchFailureCount: 1,
      }),
    ).toBe(false);

    expect(
      computeOrderPollInterval({
        elapsedMs: 1000,
        status: "success",
        error: null,
        fetchFailureCount: 0,
        data: { status: "PENDING", reviewRequired: true } as never,
      }),
    ).toBe(false);

    expect(
      computeOrderPollInterval({
        elapsedMs: 1000,
        status: "success",
        error: null,
        fetchFailureCount: 0,
        data: { status: "PENDING", reviewRequired: false } as never,
      }),
    ).toBe(ORDER_POLL_MS);
  });
});
