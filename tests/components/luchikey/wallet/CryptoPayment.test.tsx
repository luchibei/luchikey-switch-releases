import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { CreatedOrder } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  submitTransaction: vi.fn(),
  order: vi.fn(),
  verify: vi.fn(),
  cancel: vi.fn(),
}));
const copyText = vi.hoisted(() => vi.fn());
const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const account = vi.hoisted(() => ({
  signedIn: true,
  loading: false,
  status: {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "demo" },
  },
  reportError: vi.fn(),
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
}));

vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/lib/api/relayQr", () => ({ qrApi }));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));

import { CryptoHashForm } from "@/components/luchikey/wallet/payment/CryptoPayment";
import { PayStep } from "@/components/luchikey/wallet/payment/PayStep";

const VALID_TRC20_HASH = "a".repeat(64);

function makeCryptoOrder(
  orderId: number,
  extra: Partial<CreatedOrder> = {},
): CreatedOrder {
  return {
    orderId,
    outTradeNo: `LK2026122800${orderId}`,
    amount: 50,
    payAmount: 360,
    feeRate: 0,
    bonusAmount: 0,
    status: "PENDING",
    paymentType: "usdt_trc20",
    orderType: "balance",
    currency: "CNY",
    payUrl: null,
    qrCode: null,
    hasCardSecret: false,
    expiresAt: "2099-12-28T12:30:00Z",
    paymentMode: null,
    cryptoAmount: `${orderId}.12`,
    cryptoAddress: `TAddrOrder${orderId}XXXXXXXXXXXXXXXXXXXXX`,
    cryptoNetwork: "TRC20",
    cryptoToken: "USDT",
    ...extra,
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  vi.clearAllMocks();
  copyText.mockResolvedValue(undefined);
  qrApi.matrix.mockResolvedValue({ size: 0, modules: [] });
  paymentApi.order.mockImplementation(async (id: number) => ({
    id,
    outTradeNo: `LK2026122800${id}`,
    amount: 50,
    payAmount: 360,
    feeRate: 0,
    bonusAmount: 0,
    currency: "CNY",
    paymentType: "usdt_trc20",
    orderType: "balance",
    status: "PENDING",
    createdAt: "2026-12-28T10:00:00Z",
    expiresAt: "2099-12-28T12:30:00Z",
    paidAt: null,
    completedAt: null,
    refundAmount: null,
    refundReason: null,
    reviewRequired: false,
    coupon: null,
    payUrl: null,
    qrCode: null,
    providerInstanceId: "bepusdt-1",
  }));
});

describe("CryptoHashForm Enter-key blocked guard", () => {
  it("intercepts Enter submission when blocked after terminal acceptance", async () => {
    const user = userEvent.setup();
    const onCheckNow = vi.fn();
    paymentApi.submitTransaction.mockResolvedValue({
      accepted: true,
      canSubmit: false,
      message: "已收到交易哈希，正在核验",
    });

    const order = makeCryptoOrder(101);
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <CryptoHashForm order={order} onCheckNow={onCheckNow} />
      </QueryClientProvider>,
    );

    const input = screen.getByPlaceholderText(/交易哈希|0x/i);
    await user.type(input, VALID_TRC20_HASH);
    await user.click(screen.getByRole("button", { name: "提交" }));

    await screen.findByText("已收到交易哈希，正在核验");
    expect(paymentApi.submitTransaction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "提交" })).toBeDisabled();

    // Pressing Enter inside the enabled input or submitting the form directly must NOT bypass blocked
    await user.type(input, "{Enter}");
    fireEvent.submit(input.closest("form")!);

    expect(paymentApi.submitTransaction).toHaveBeenCalledTimes(1);
  });

  it("intercepts Enter submission when blocked after non-retryable rejection", async () => {
    const user = userEvent.setup();
    paymentApi.submitTransaction.mockResolvedValue({
      accepted: false,
      canSubmit: false,
      message: "已达最大提交次数",
    });

    const order = makeCryptoOrder(102);
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <CryptoHashForm order={order} onCheckNow={vi.fn()} />
      </QueryClientProvider>,
    );

    const input = screen.getByPlaceholderText(/交易哈希|0x/i);
    await user.type(input, VALID_TRC20_HASH);
    await user.click(screen.getByRole("button", { name: "提交" }));

    await screen.findByText("已达最大提交次数");
    expect(paymentApi.submitTransaction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "提交" })).toBeDisabled();

    await user.type(input, "{Enter}");
    fireEvent.submit(input.closest("form")!);

    expect(paymentApi.submitTransaction).toHaveBeenCalledTimes(1);
  });
});

describe("PayStep active CryptoDetails order-switch remount", () => {
  it("resets CopyRow copied state and hash input when switching active crypto orders", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();
    const orderA = makeCryptoOrder(201);
    const orderB = makeCryptoOrder(202);

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <Dialog open>
          <DialogContent>
            <PayStep
              order={orderA}
              onRestart={vi.fn()}
              onClose={vi.fn()}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    expect(screen.getByText(orderA.cryptoAddress!)).toBeInTheDocument();
    const hashInputA = screen.getByPlaceholderText(/交易哈希|0x/i);
    await user.type(hashInputA, "stale-hash-order-a");
    expect(hashInputA).toHaveValue("stale-hash-order-a");

    const copyAddressBtnA = screen.getByRole("button", { name: /复制.*地址/ });
    await user.click(copyAddressBtnA);
    await waitFor(() =>
      expect(copyText).toHaveBeenCalledWith(orderA.cryptoAddress),
    );
    // CopyRow switched to Check icon (copied=true)
    const iconHtmlWhileCopied = copyAddressBtnA.innerHTML;

    // Switch to active order B
    rerender(
      <QueryClientProvider client={client}>
        <Dialog open>
          <DialogContent>
            <PayStep
              order={orderB}
              onRestart={vi.fn()}
              onClose={vi.fn()}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    expect(screen.getByText(orderB.cryptoAddress!)).toBeInTheDocument();
    const hashInputB = screen.getByPlaceholderText(/交易哈希|0x/i);
    // Subtree remounted by key={order.orderId} -> input DOM node & state are fresh
    expect(hashInputB).not.toBe(hashInputA);
    expect(hashInputB).toHaveValue("");
    const copyAddressBtnB = screen.getByRole("button", { name: /复制.*地址/ });
    expect(copyAddressBtnB).not.toBe(copyAddressBtnA);
    expect(copyAddressBtnB.innerHTML).not.toBe(iconHtmlWhileCopied);
  });
});
