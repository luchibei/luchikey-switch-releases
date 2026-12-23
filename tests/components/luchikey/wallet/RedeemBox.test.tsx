import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  relayQueryKeys,
  useRelayDashboard,
} from "@/components/luchikey/account/queries";
import { useProfile } from "@/components/luchikey/account/accountQueries";
import {
  markShopVisit,
  clearShopVisit,
} from "@/components/luchikey/wallet/shopReturn";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  redeem: vi.fn(),
  dashboard: vi.fn(),
}));
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
const account = vi.hoisted(() => ({
  signedIn: true,
  status: { signedIn: true, user: { id: 1 } },
  reportError: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/lottery/LotteryAfterCredit", () => ({
  LotteryAfterCredit: () => null,
}));

import { RedeemBox } from "@/components/luchikey/wallet/RedeemBox";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  clearShopVisit();
  toast.success.mockReset();
  toast.error.mockReset();
  relayAccountApi.status.mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "u@example.com", username: "" },
  });
  relayAccountApi.dashboard.mockResolvedValue({
    availableBalance: 25,
    balance: 25,
    activeTemporaryBalance: 0,
  });
});

afterEach(() => {
  clearShopVisit();
  vi.restoreAllMocks();
});

describe("RedeemBox Batch 2 features", () => {
  function RedeemWithObservers() {
    useRelayDashboard();
    useProfile();
    return <RedeemBox />;
  }

  it("shows redeem hint, invalidates billing, and includes refreshed balance / concurrency in toast", async () => {
    const client = createTestQueryClient();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    relayAccountApi.dashboard
      .mockResolvedValueOnce({
        availableBalance: 20,
        balance: 20,
        activeTemporaryBalance: 0,
      })
      .mockResolvedValue({
        availableBalance: 25,
        balance: 25,
        activeTemporaryBalance: 0,
      });
    profileApi.get
      .mockResolvedValueOnce({ id: 1, concurrency: 5 })
      .mockResolvedValue({ id: 1, concurrency: 8 });
    relayAccountApi.redeem.mockResolvedValueOnce({
      type: "balance",
      value: 5,
      validityDays: 0,
      group: null,
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <RedeemWithObservers />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(client.getQueryData(relayQueryKeys.dashboard)).toBeTruthy(),
    );
    await waitFor(() =>
      expect(client.getQueryData(relayQueryKeys.profile)).toBeTruthy(),
    );

    expect(
      screen.getByText(/兑换码区分大小写，每个只能用一次/),
    ).toBeInTheDocument();

    const input = screen.getByRole("textbox", { name: "兑换码" });
    await user.type(input, "BAL-5");
    await user.click(screen.getByRole("button", { name: "兑换" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "兑换成功，余额增加 $5.00，现在可用 $25.00",
      ),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["luchikey-relay", "billing"],
    });

    relayAccountApi.redeem.mockResolvedValueOnce({
      type: "concurrency",
      value: 3,
      validityDays: 0,
      group: null,
    });
    await user.type(input, "CON-3");
    await user.click(screen.getByRole("button", { name: "兑换" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "兑换成功，并发数增加 3，现在是 8",
      ),
    );
  });

  it("never toasts stale pre-redeem balance when dashboard refresh fails (W-P1-7)", async () => {
    const client = createTestQueryClient();
    relayAccountApi.dashboard
      .mockResolvedValueOnce({
        availableBalance: 20,
        balance: 20,
        activeTemporaryBalance: 0,
      })
      .mockRejectedValue(new Error("refresh boom"));
    profileApi.get.mockResolvedValue({ id: 1, concurrency: 5 });
    relayAccountApi.redeem.mockResolvedValueOnce({
      type: "balance",
      value: 5,
      validityDays: 0,
      group: null,
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <RedeemWithObservers />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(client.getQueryData(relayQueryKeys.dashboard)).toBeTruthy(),
    );

    const input = screen.getByRole("textbox", { name: "兑换码" });
    await user.type(input, "BAL-FAIL-REFRESH");
    await user.click(screen.getByRole("button", { name: "兑换" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("兑换成功，余额增加 $5.00"),
    );
    expect(toast.success).not.toHaveBeenCalledWith(
      expect.stringContaining("$20.00"),
    );
  });

  it("extracts code from pasted URL, handles clipboard paste button, and shows shop return hint", async () => {
    markShopVisit(Date.now());
    const user = userEvent.setup();
    const readText = vi.fn().mockResolvedValue("CLIP-9999");
    Object.defineProperty(navigator, "clipboard", {
      value: { readText },
      configurable: true,
    });
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <RedeemBox />
      </QueryClientProvider>,
    );

    expect(
      screen.getByText("在商店买到兑换码了？粘贴到这里兑换"),
    ).toBeInTheDocument();

    const input = screen.getByRole("textbox", { name: "兑换码" });
    fireEvent.paste(input, {
      clipboardData: {
        getData: () => "https://sub2api.luchikey.com/redeem?code=URL-1234",
      },
    });
    expect(input).toHaveValue("URL-1234");

    await user.click(screen.getByRole("button", { name: "粘贴兑换码" }));
    await waitFor(() => expect(input).toHaveValue("CLIP-9999"));

    readText.mockRejectedValueOnce(new Error("denied"));
    await user.click(screen.getByRole("button", { name: "粘贴兑换码" }));
    await waitFor(() =>
      expect(
        screen.getByText("没能读取剪贴板，请按 Ctrl+V 粘贴"),
      ).toBeInTheDocument(),
    );
  });

  it("clears entered code and error state when switching accounts", async () => {
    account.status = { signedIn: true, user: { id: 1 } };
    try {
      relayAccountApi.redeem.mockRejectedValueOnce({
        kind: "invalidRequest",
        message: "bad code",
      });
      const user = userEvent.setup();
      const client = createTestQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={client}>
          <RedeemBox />
        </QueryClientProvider>,
      );

      const input = screen.getByRole("textbox", { name: "兑换码" });
      await user.type(input, "USER1-SECRET");
      await user.click(screen.getByRole("button", { name: "兑换" }));
      expect(await screen.findByRole("alert")).toBeInTheDocument();

      account.status = { signedIn: true, user: { id: 2 } };
      rerender(
        <QueryClientProvider client={client}>
          <RedeemBox />
        </QueryClientProvider>,
      );

      await waitFor(() => {
        expect(input).toHaveValue("");
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      });
    } finally {
      account.status = { signedIn: true, user: { id: 1 } };
    }
  });
});
