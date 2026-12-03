import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import {
  refreshIfPaymentSwitched,
  refreshPaymentSwitches,
  useOnPaymentReopen,
  useRefreshOnPaymentSwitch,
} from "@/components/luchikey/wallet/payment/paymentSwitches";
import { createTestQueryClient } from "../../../utils/testQueryClient";

/** 支付开关在这两份缓存里：公开设置（10 分钟）和结账信息（1 分钟） */
const SWITCH_KEYS = [
  relayQueryKeys.publicSettings,
  relayQueryKeys.paymentCheckout,
];

/** 网关以某个原因码拒绝（下单、券试算） */
const refusal = (reason: string) => ({
  kind: "forbidden",
  reason,
  status: 403,
  message: "payment is disabled",
});

function spyClient() {
  const client = createTestQueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  /** 按顺序作废了哪些查询 */
  const invalidatedKeys = () =>
    invalidate.mock.calls.map(([filters]) => filters?.queryKey);
  return { client, invalidate, invalidatedKeys };
}

type Signals = Parameters<typeof useRefreshOnPaymentSwitch>[0];

function renderSignals(client: QueryClient, initialProps: Signals) {
  return renderHook((props: Signals) => useRefreshOnPaymentSwitch(props), {
    initialProps,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

type ReopenProps = { closed: boolean; onReopen: () => void };

/** 调用方每次渲染传当时的开关状态和回调（常常是新写的箭头函数） */
function renderReopen(initialProps: ReopenProps) {
  return renderHook(
    ({ closed, onReopen }: ReopenProps) => useOnPaymentReopen(closed, onReopen),
    { initialProps },
  );
}

describe("refreshPaymentSwitches", () => {
  it("marks only the public settings and the checkout info stale", () => {
    const { client, invalidatedKeys } = spyClient();
    client.setQueryData(relayQueryKeys.publicSettings, {
      paymentEnabled: true,
    });
    client.setQueryData(relayQueryKeys.paymentCheckout, {
      balanceDisabled: false,
    });
    client.setQueryData(relayQueryKeys.paymentConfig, { bonusMode: "bonus" });

    refreshPaymentSwitches(client);

    expect(invalidatedKeys()).toEqual(SWITCH_KEYS);
    const stale = (key: readonly unknown[]) =>
      client.getQueryState(key)?.isInvalidated;
    expect(stale(relayQueryKeys.publicSettings)).toBe(true);
    expect(stale(relayQueryKeys.paymentCheckout)).toBe(true);
    // 别的付款数据不动
    expect(stale(relayQueryKeys.paymentConfig)).toBe(false);
  });
});

describe("refreshIfPaymentSwitched", () => {
  it.each(["PAYMENT_DISABLED", "BALANCE_PAYMENT_DISABLED"])(
    "re-reads the switches when the gateway refuses with %s",
    (reason) => {
      const { client, invalidatedKeys } = spyClient();
      refreshIfPaymentSwitched(client, refusal(reason));
      expect(invalidatedKeys()).toEqual(SWITCH_KEYS);
    },
  );

  it.each<[string, unknown]>([
    ["another reason", refusal("COUPON_NO_BENEFIT")],
    ["a relay error without a reason", { kind: "network", message: "offline" }],
    ["a plain Error", new Error("PAYMENT_DISABLED")],
    ["a bare reason that is not a relay error", { reason: "PAYMENT_DISABLED" }],
    ["null", null],
  ])("leaves the switches alone for %s", (_what, error) => {
    const { client, invalidate } = spyClient();
    refreshIfPaymentSwitched(client, error);
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("useRefreshOnPaymentSwitch", () => {
  it("re-reads once when the checkout info is closed but the settings still say open", () => {
    const { client, invalidate, invalidatedKeys } = spyClient();
    const { rerender } = renderSignals(client, {
      checkoutClosed: true,
      settingsOpen: true,
      quoteError: null,
    });
    expect(invalidatedKeys()).toEqual(SWITCH_KEYS);

    // 同样的信号再画一次：不再刷新
    rerender({ checkoutClosed: true, settingsOpen: true, quoteError: null });
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it.each([
    [true, false],
    [false, true],
    [false, false],
  ])(
    "does nothing when checkoutClosed is %s and settingsOpen is %s",
    (checkoutClosed, settingsOpen) => {
      const { client, invalidate } = spyClient();
      renderSignals(client, { checkoutClosed, settingsOpen, quoteError: null });
      expect(invalidate).not.toHaveBeenCalled();
    },
  );

  it("re-reads when the coupon quote is refused by a payment switch, not for other quote errors", () => {
    const { client, invalidate, invalidatedKeys } = spyClient();
    const open = { checkoutClosed: false, settingsOpen: true };
    const { rerender } = renderSignals(client, { ...open, quoteError: null });

    rerender({ ...open, quoteError: refusal("COUPON_NO_BENEFIT") });
    expect(invalidate).not.toHaveBeenCalled();

    const switched = refusal("PAYMENT_DISABLED");
    rerender({ ...open, quoteError: switched });
    expect(invalidatedKeys()).toEqual(SWITCH_KEYS);

    // 还是同一个试算错误：不再刷新
    rerender({ ...open, quoteError: switched });
    expect(invalidate).toHaveBeenCalledTimes(2);
  });
});

describe("useOnPaymentReopen", () => {
  it.each([true, false])(
    "does not call back on mount when closed starts as %s",
    (closed) => {
      const onReopen = vi.fn();
      renderReopen({ closed, onReopen });
      expect(onReopen).not.toHaveBeenCalled();
    },
  );

  it("does not call back when the switch closes or stays closed", () => {
    const onReopen = vi.fn();
    const { rerender } = renderReopen({ closed: false, onReopen });

    rerender({ closed: true, onReopen });
    rerender({ closed: true, onReopen });
    expect(onReopen).not.toHaveBeenCalled();
  });

  it("calls back exactly once when the switch reopens, not again while it stays open", () => {
    const onReopen = vi.fn();
    const { rerender } = renderReopen({ closed: true, onReopen });

    rerender({ closed: false, onReopen });
    expect(onReopen).toHaveBeenCalledTimes(1);

    // 开着再画几次（同一个回调、新回调都试）：不再调用
    const later = vi.fn();
    rerender({ closed: false, onReopen });
    rerender({ closed: false, onReopen: later });
    expect(onReopen).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
  });

  it("calls back on each reopen when the switch closes again", () => {
    // 开着时下单被拒 → 刷新后读到关 → 重新开放；之后又关、又开
    const onReopen = vi.fn();
    const { rerender } = renderReopen({ closed: false, onReopen });

    rerender({ closed: true, onReopen });
    rerender({ closed: false, onReopen });
    expect(onReopen).toHaveBeenCalledTimes(1);

    rerender({ closed: true, onReopen });
    expect(onReopen).toHaveBeenCalledTimes(1);
    rerender({ closed: false, onReopen });
    expect(onReopen).toHaveBeenCalledTimes(2);
  });

  it("calls the callback passed in the render where the switch reopened", () => {
    const atMount = vi.fn();
    const whileClosed = vi.fn();
    const atReopen = vi.fn();
    const { rerender } = renderReopen({ closed: true, onReopen: atMount });

    rerender({ closed: true, onReopen: whileClosed });
    rerender({ closed: false, onReopen: atReopen });
    expect(atReopen).toHaveBeenCalledTimes(1);
    expect(atMount).not.toHaveBeenCalled();
    expect(whileClosed).not.toHaveBeenCalled();
  });
});
