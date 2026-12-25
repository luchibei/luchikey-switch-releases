import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import {
  clearAccountSectionIntent,
  takeAccountSectionIntent,
} from "@/components/luchikey/accountPage/accountSections";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayState = vi.hoisted(() => ({
  signedIn: true,
  userId: 42,
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: relayState.signedIn,
    status: {
      signedIn: relayState.signedIn,
      user: relayState.signedIn ? { id: relayState.userId } : null,
    },
  }),
}));

import { SecurityTotpNudgeBanner } from "@/components/luchikey/account/SecurityTotpNudgeBanner";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  window.localStorage.clear();
  clearAccountSectionIntent();
  relayState.signedIn = true;
  relayState.userId = 42;
});

function renderBanner({
  siteTotpEnabled = true,
  availableBalance = 25,
  userTotpEnabled = false,
  userId = 42,
  onNavigate = vi.fn(),
}: {
  siteTotpEnabled?: boolean;
  availableBalance?: number;
  userTotpEnabled?: boolean;
  userId?: number;
  onNavigate?: ReturnType<typeof vi.fn>;
} = {}) {
  relayState.userId = userId;
  const client = createTestQueryClient();
  client.setQueryData(relayQueryKeys.status, {
    signedIn: true,
    user: { id: userId },
  });
  client.setQueryData(relayQueryKeys.publicSettings, {
    totpEnabled: siteTotpEnabled,
  });
  client.setQueryData(relayQueryKeys.dashboard, {
    balance: availableBalance,
    availableBalance,
  });
  client.setQueryData(relayQueryKeys.profile, {
    id: userId,
    email: "user@example.com",
    username: "tester",
    role: "user",
    status: "active",
    balance: availableBalance,
    concurrency: 5,
    totalRecharged: 50,
    emailBound: true,
    totpEnabled: userTotpEnabled,
    balanceNotify: {
      enabled: true,
      thresholdType: "fixed",
      threshold: null,
      extraEmails: [],
    },
    thirdParty: {
      linuxdo: false,
      oidc: false,
      wechat: false,
      dingtalk: false,
    },
  });

  const utils = render(
    <QueryClientProvider client={client}>
      <SecurityTotpNudgeBanner onNavigate={onNavigate} />
    </QueryClientProvider>,
  );
  return { ...utils, onNavigate };
}

describe("SecurityTotpNudgeBanner", () => {
  it("shows when balance >= $20, site TOTP enabled, and user TOTP disabled, and navigates to security section", async () => {
    const user = userEvent.setup();
    const { onNavigate } = renderBanner({ availableBalance: 20 });

    const banner = screen.getByTestId("lk-security-totp-nudge-banner");
    expect(banner).toHaveTextContent("建议开启两步验证");
    expect(banner).toHaveTextContent("$20.00");

    await user.click(screen.getByRole("button", { name: "前往开启" }));
    expect(takeAccountSectionIntent()).toBe("security");
    expect(onNavigate).toHaveBeenCalledWith("lkAccount");
  });

  it("hides when balance < $20, site TOTP disabled, or user already has 2FA", () => {
    const below = renderBanner({ availableBalance: 19.99 });
    expect(screen.queryByTestId("lk-security-totp-nudge-banner")).toBeNull();
    below.unmount();

    const siteOff = renderBanner({ siteTotpEnabled: false });
    expect(screen.queryByTestId("lk-security-totp-nudge-banner")).toBeNull();
    siteOff.unmount();

    const userOn = renderBanner({ userTotpEnabled: true });
    expect(screen.queryByTestId("lk-security-totp-nudge-banner")).toBeNull();
    userOn.unmount();
  });

  it("dismisses per user for 7 days via localStorage", async () => {
    const user = userEvent.setup();
    const first = renderBanner({ userId: 42 });
    await user.click(screen.getByRole("button", { name: "7 天内不再提醒" }));
    expect(screen.queryByTestId("lk-security-totp-nudge-banner")).toBeNull();
    const saved = Number(
      window.localStorage.getItem("luchikey_2fa_nudge_dismissed_until:42"),
    );
    expect(saved).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
    first.unmount();

    // Same user stays dismissed
    const sameUser = renderBanner({ userId: 42 });
    expect(screen.queryByTestId("lk-security-totp-nudge-banner")).toBeNull();
    sameUser.unmount();

    // Different user still sees it
    const otherUser = renderBanner({ userId: 99 });
    expect(
      screen.getByTestId("lk-security-totp-nudge-banner"),
    ).toBeInTheDocument();
    otherUser.unmount();

    // Expired dismissal shows banner again
    window.localStorage.setItem(
      "luchikey_2fa_nudge_dismissed_until:42",
      String(Date.now() - 1000),
    );
    renderBanner({ userId: 42 });
    expect(
      screen.getByTestId("lk-security-totp-nudge-banner"),
    ).toBeInTheDocument();
  });
});
