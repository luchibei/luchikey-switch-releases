import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({
  data: undefined as
    | { paymentEnabled?: boolean; paymentBalanceDisabled?: boolean }
    | undefined,
}));

vi.mock("@/components/luchikey/account/queries", () => ({
  usePublicSettings: () => settings,
}));

import { useTopUpState } from "@/components/luchikey/wallet/payment/useTopUpState";

beforeEach(() => {
  settings.data = undefined;
});

describe("useTopUpState", () => {
  it.each([
    ["before the settings are read", undefined, "available"],
    [
      "when payment and top-ups are on",
      { paymentEnabled: true, paymentBalanceDisabled: false },
      "available",
    ],
    [
      "when online payment is off",
      { paymentEnabled: false, paymentBalanceDisabled: false },
      "paymentOff",
    ],
    [
      "when both are off (payment wins)",
      { paymentEnabled: false, paymentBalanceDisabled: true },
      "paymentOff",
    ],
    [
      "when only balance top-ups are off",
      { paymentEnabled: true, paymentBalanceDisabled: true },
      "balanceOff",
    ],
  ])("says what top-up can do %s", (_when, data, expected) => {
    settings.data = data;
    const { result } = renderHook(() => useTopUpState());
    expect(result.current).toBe(expected);
  });
});
