import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const account = vi.hoisted(() => ({
  skipLogin: vi.fn(),
  closeLogin: vi.fn(),
}));
const settingsState = vi.hoisted(() => ({
  data: undefined as
    | { modelPlazaEnabled?: boolean; modelPlazaRequireAuth?: boolean }
    | undefined,
}));
const appNav = vi.hoisted(() => ({ navigateInApp: vi.fn() }));
const relayConsoleApi = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => () => {},
}));
vi.mock("@/components/luchikey/account/queries", () => ({
  useGatewaySettings: () => ({ data: settingsState.data }),
}));
vi.mock("@/components/luchikey/appNavigation", () => appNav);
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  relayConsoleApi,
}));

import { LoginExploreLinks } from "@/components/luchikey/login/LoginExploreLinks";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.skipLogin.mockReset();
  account.closeLogin.mockReset();
  appNav.navigateInApp.mockReset();
  relayConsoleApi.open.mockReset().mockResolvedValue("window");
  settingsState.data = undefined;
});

describe("LoginExploreLinks", () => {
  it("shows prices link when public plaza is enabled and navigates in app", async () => {
    const user = userEvent.setup();
    settingsState.data = {
      modelPlazaEnabled: true,
      modelPlazaRequireAuth: false,
    };
    render(<LoginExploreLinks />);
    await user.click(screen.getByRole("button", { name: "看看模型和价格" }));
    expect(account.closeLogin).toHaveBeenCalledTimes(1);
    expect(account.skipLogin).not.toHaveBeenCalled();
    expect(appNav.navigateInApp).toHaveBeenCalledWith("lkPrices");

    await user.click(screen.getByRole("button", { name: "使用教程" }));
    expect(relayConsoleApi.open).toHaveBeenCalledWith(
      "/tutorial",
      "LuchiKey 控制台",
    );
  });

  it("hides prices link when plaza requires auth or settings are missing, and disables when disabled", () => {
    settingsState.data = {
      modelPlazaEnabled: true,
      modelPlazaRequireAuth: true,
    };
    render(<LoginExploreLinks disabled />);
    expect(screen.queryByRole("button", { name: "看看模型和价格" })).toBeNull();
    expect(screen.getByRole("button", { name: "使用教程" })).toBeDisabled();
  });
});
