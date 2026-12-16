import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { CreatedOrder } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  dashboard: vi.fn(),
  status: vi.fn(),
}));
const lotteryApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayLottery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayLottery")>()),
  lotteryApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { PaidPanel } from "@/components/luchikey/wallet/payment/PaidPanel";

const balanceOrder: CreatedOrder = {
  orderId: 101,
  outTradeNo: "LK202612050101",
  amount: 14.7,
  payAmount: 100,
  feeRate: 0,
  bonusAmount: 0.7,
  status: "COMPLETED",
  paymentType: "alipay",
  orderType: "balance",
  currency: "CNY",
  payUrl: null,
  qrCode: null,
  hasCardSecret: false,
  expiresAt: null,
  paymentMode: null,
  cryptoAmount: null,
  cryptoAddress: null,
  cryptoNetwork: null,
  cryptoToken: null,
};

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  toast.success.mockReset();
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "a@b.com", username: "a", role: "user" },
  });
  relayAccountApi.dashboard.mockReset().mockResolvedValue({
    balance: 120.5,
    availableBalance: 120.5,
    totalRecharged: 200,
    totalConsumed: 79.5,
    concurrency: 10,
    temporaryBalance: null,
    temporaryExpiresAt: null,
  });
  lotteryApi.status.mockReset().mockResolvedValue({
    enabled: false,
    pools: [],
  });
  usageApi.publicSettings.mockReset().mockResolvedValue({
    errorRequestsVisible: false,
  });
});

describe("PaidPanel", () => {
  it("shows order no, paid amount and method, credited with bonus, copies order no, and shows balance", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "a@b.com", username: "a", role: "user" },
    });
    render(
      <QueryClientProvider client={client}>
        <Dialog open>
          <DialogContent>
            <PaidPanel
              order={balanceOrder}
              credited
              onClose={vi.fn()}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    expect(screen.getByText("LK202612050101")).toBeInTheDocument();
    expect(screen.getByText("¥100.00 · 支付宝")).toBeInTheDocument();
    expect(screen.getAllByText("+$14.70").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/含赠送 \$0\.70/)).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByText("$120.50")).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: /LK202612050101/ }));
    expect(writeText).toHaveBeenCalledWith("LK202612050101");
  });

  it("hides credited and balance rows for subscription orders", () => {
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "a@b.com", username: "a", role: "user" },
    });
    render(
      <QueryClientProvider client={client}>
        <Dialog open>
          <DialogContent>
            <PaidPanel
              order={{
                ...balanceOrder,
                orderType: "subscription",
                bonusAmount: 0,
              }}
              credited
              onClose={vi.fn()}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    expect(screen.getByText("LK202612050101")).toBeInTheDocument();
    expect(screen.getByText("¥100.00 · 支付宝")).toBeInTheDocument();
    expect(screen.queryByText("到账")).toBeNull();
    expect(screen.queryByText("现在可用")).toBeNull();
  });
});
