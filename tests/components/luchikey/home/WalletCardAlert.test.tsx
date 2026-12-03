import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import type { Profile } from "@/lib/api/relayProfile";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const account = vi.hoisted(() => ({
  signedIn: true,
  status: { user: { id: 7, email: "user@example.com", username: "" } },
  openLogin: vi.fn(),
  watchRecharge: vi.fn(),
}));
const relay = vi.hoisted(() => ({
  dashboard: {} as Record<string, unknown>,
}));
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useRelaySignedIn: () => account.signedIn,
  usePublicSettings: () => ({ data: undefined, isError: false }),
  useRelayDashboard: () => relay.dashboard,
  useRelayKeys: () => ({ data: [] }),
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));

import { WalletCard } from "@/components/luchikey/shell/WalletCard";
import { ShellRailContext } from "@/components/luchikey/shell/rail";

const STATS: RelayDashboardStats = {
  balance: 0.5,
  availableBalance: 0.5,
  activeTemporaryBalance: 0,
  temporaryBalanceExpiresAt: null,
  totalApiKeys: 1,
  activeApiKeys: 1,
  todayRequests: 0,
  todayActualCost: 0,
  totalActualCost: 0,
};

function withBalance(availableBalance: number) {
  relay.dashboard = {
    data: { ...STATS, availableBalance, balance: availableBalance },
    isError: false,
    dataUpdatedAt: 0,
  };
}

function renderCard({
  rail = false,
  profile,
}: { rail?: boolean; profile?: Profile } = {}) {
  const client = createTestQueryClient();
  if (profile) client.setQueryData(relayQueryKeys.profile, profile);
  render(
    <QueryClientProvider client={client}>
      <ShellRailContext.Provider value={rail}>
        <WalletCard onOpenWallet={vi.fn()} />
      </ShellRailContext.Provider>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

/** 用户没设自己的提醒金额：按站点默认值或 1 美元算 */
const PLAIN_PROFILE = {
  id: 7,
  email: "user@example.com",
  totalRecharged: 0,
} as unknown as Profile;

beforeEach(() => {
  withBalance(0.5);
  profileApi.get.mockReset();
  profileApi.get.mockResolvedValue(PLAIN_PROFILE);
});

describe("WalletCard low balance", () => {
  it("adds a 余额不足 chip under 1 USD and names it for screen readers", async () => {
    renderCard();
    // 提醒金额（账号资料）取到之前不提醒
    expect(document.querySelector("[data-lk-card-alert]")).toBeNull();
    const card = await screen.findByRole("button", {
      name: "会员卡，可用余额 $0.50，打开钱包 余额不足",
    });
    const chip = card.querySelector("[data-lk-card-alert]");
    expect(chip).toHaveAttribute("data-lk-card-alert", "warn");
    expect(chip).toHaveTextContent("余额不足");
    // 登录后自己去取账号资料（和首页横幅共用同一个查询）
    expect(profileApi.get).toHaveBeenCalledTimes(1);
  });

  it("says the balance is used up at zero", async () => {
    withBalance(0);
    renderCard();
    await waitFor(() =>
      expect(document.querySelector("[data-lk-card-alert]")).toHaveAttribute(
        "data-lk-card-alert",
        "danger",
      ),
    );
    expect(document.querySelector("[data-lk-card-alert]")).toHaveTextContent(
      "余额已用完",
    );
  });

  it("has no chip when the balance is fine", async () => {
    withBalance(20);
    renderCard();
    await waitFor(() => expect(profileApi.get).toHaveBeenCalled());
    expect(
      screen.getByRole("button", { name: "会员卡，可用余额 $20.00，打开钱包" }),
    ).toBeInTheDocument();
    expect(document.querySelector("[data-lk-card-alert]")).toBeNull();
  });

  it("still warns by the default amount when the profile cannot be read", async () => {
    profileApi.get.mockRejectedValue({
      kind: "unexpectedResponse",
      message: "bad profile",
    });
    renderCard();
    expect(
      await screen.findByRole("button", {
        name: "会员卡，可用余额 $0.50，打开钱包 余额不足",
      }),
    ).toBeInTheDocument();
  });

  it("follows the user's own alert amount from the cached profile", () => {
    withBalance(20);
    renderCard({
      profile: {
        id: 7,
        email: "user@example.com",
        balanceNotify: {
          enabled: true,
          thresholdType: "fixed",
          threshold: 50,
          extraEmails: [],
        },
        totalRecharged: 0,
      } as unknown as Profile,
    });
    expect(document.querySelector("[data-lk-card-alert]")).toHaveAttribute(
      "data-lk-card-alert",
      "warn",
    );
  });

  it("puts a dot next to the balance in the narrow rail", async () => {
    renderCard({ rail: true });
    expect(
      await screen.findByRole("button", {
        name: "会员卡，可用余额 $0.50，打开钱包 余额不足",
      }),
    ).toBeInTheDocument();
    expect(document.querySelector("[data-lk-rail-alert]")).toHaveAttribute(
      "data-lk-rail-alert",
      "warn",
    );
  });
});
