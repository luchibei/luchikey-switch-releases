import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  SubscriptionItemSchema,
  type RelaySubscription,
} from "@/lib/api/relaySubscriptions";
import {
  clearRedeemFocusIntent,
  takeRedeemFocusRequest,
} from "@/components/luchikey/wallet/redeemIntent";

const settings = vi.hoisted(() => ({
  data: undefined as
    | { paymentEnabled?: boolean; paymentBalanceDisabled?: boolean }
    | undefined,
}));

vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  usePublicSettings: () => settings,
}));

import { SubscriptionNotices } from "@/components/luchikey/home/HomeNotices";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** 有效订阅，默认 3 天内到期（首页 7 天内就提醒）；月额度 10 美元，用满就是「额度已用尽」 */
function subscription({
  expiresInMs = 2.5 * DAY,
  monthlyUsageUsd = 0,
} = {}): RelaySubscription {
  return SubscriptionItemSchema.parse({
    id: 7,
    group_id: 59,
    group: {
      id: 59,
      name: "Claude 订阅",
      platform: "anthropic",
      monthly_limit_usd: 10,
    },
    status: "active",
    expires_at: new Date(Date.now() + expiresInMs).toISOString(),
    daily_usage_usd: 0,
    weekly_usage_usd: 0,
    monthly_usage_usd: monthlyUsageUsd,
  });
}

function renderNotices(sub = subscription()) {
  const onOpenWallet = vi.fn();
  render(
    <SubscriptionNotices subscriptions={[sub]} onOpenWallet={onOpenWallet} />,
  );
  return { onOpenWallet };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  settings.data = undefined;
  clearRedeemFocusIntent();
});

describe("SubscriptionNotices", () => {
  it.each([
    ["online payment is on", { paymentEnabled: true }],
    [
      "only balance top-ups are off (subscriptions still sell)",
      { paymentEnabled: true, paymentBalanceDisabled: true },
    ],
    ["the site settings have not loaded yet", undefined],
  ])("offers 续费 when %s", async (_case, data) => {
    settings.data = data;
    const { onOpenWallet } = renderNotices();
    expect(screen.getByRole("status")).toHaveTextContent(
      "订阅「Claude 订阅」将在 3 天后到期，续费可保留剩余周期。",
    );
    expect(
      screen.queryByRole("button", { name: "兑换码" }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "续费" }));
    expect(onOpenWallet).toHaveBeenCalledTimes(1);
    expect(takeRedeemFocusRequest()).toBe(false);
  });

  it("offers a redeem code instead when the gateway turned online payment off", async () => {
    settings.data = { paymentEnabled: false };
    const { onOpenWallet } = renderNotices();
    expect(screen.getByRole("status")).toHaveTextContent(
      "订阅「Claude 订阅」将在 3 天后到期，可以用兑换码续期。",
    );
    expect(
      screen.queryByRole("button", { name: "续费" }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "兑换码" }));
    expect(onOpenWallet).toHaveBeenCalledTimes(1);
    // 钱包页的兑换码框挂载时读到这个请求，把光标放进去
    expect(takeRedeemFocusRequest()).toBe(true);
  });

  it("says a subscription that ends today can be extended with a redeem code", () => {
    settings.data = { paymentEnabled: false };
    renderNotices(subscription({ expiresInMs: 6 * HOUR }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "订阅「Claude 订阅」今日到期，可以用兑换码续期。",
    );
    expect(screen.getByRole("button", { name: "兑换码" })).toBeInTheDocument();
  });

  it("rounds a day and a half up to 2 days, like the wallet and the gateway", () => {
    settings.data = { paymentEnabled: false };
    renderNotices(subscription({ expiresInMs: 1.5 * DAY }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "订阅「Claude 订阅」将在 2 天后到期，可以用兑换码续期。",
    );
  });

  it.each([
    ["payment is off", { paymentEnabled: false }],
    ["payment is on", { paymentEnabled: true }],
  ])(
    "shows 查看订阅 instead of 续费/兑换码 for a used-up subscription while %s",
    async (_label, data) => {
      settings.data = data;
      const { onOpenWallet } = renderNotices(
        subscription({ expiresInMs: 20 * DAY, monthlyUsageUsd: 10 }),
      );
      expect(screen.getByRole("status")).toHaveTextContent(
        "订阅「Claude 订阅」当前周期额度已用尽。",
      );
      expect(
        screen.queryByRole("button", { name: "续费" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "兑换码" }),
      ).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "查看订阅" }));
      expect(onOpenWallet).toHaveBeenCalledTimes(1);
      expect(takeRedeemFocusRequest()).toBe(false);
    },
  );
});
