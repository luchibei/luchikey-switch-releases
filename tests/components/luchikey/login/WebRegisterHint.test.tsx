import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const relayConsoleApi = vi.hoisted(() => ({ open: vi.fn() }));
const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));
const toast = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  relayConsoleApi,
  settingsApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { WebRegisterHint } from "@/components/luchikey/login/WebRegisterHint";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayConsoleApi.open.mockReset().mockResolvedValue("window");
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  toast.info.mockReset();
  toast.error.mockReset();
});

describe("WebRegisterHint", () => {
  it("renders nothing when both switches are off", () => {
    const { container } = render(
      <WebRegisterHint
        githubOAuthEnabled={false}
        googleOAuthEnabled={false}
        affCode="FRIEND42"
        promoCode="WELCOME"
        promoEnabled
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("opens console register with valid aff and promo, and omits invalid/disabled ones", async () => {
    const user = userEvent.setup();
    render(
      <WebRegisterHint
        githubOAuthEnabled={false}
        googleOAuthEnabled
        affCode="FRIEND42"
        promoCode="WELCOME"
        promoEnabled
      />,
    );
    expect(screen.getByText(/想用 Google 注册？/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "在控制台窗口注册" }));
    await waitFor(() =>
      expect(relayConsoleApi.open).toHaveBeenCalledWith(
        "/register?aff=FRIEND42&promo=WELCOME",
        "LuchiKey 控制台",
      ),
    );

    relayConsoleApi.open.mockRejectedValueOnce(new Error("no webview"));
    render(
      <WebRegisterHint
        githubOAuthEnabled
        googleOAuthEnabled={false}
        affCode="bad!"
        promoCode="WELCOME"
        promoEnabled={false}
      />,
    );
    const buttons = screen.getAllByRole("button", { name: "在控制台窗口注册" });
    await user.click(buttons[1]);
    await waitFor(() =>
      expect(relayConsoleApi.open).toHaveBeenLastCalledWith(
        "/register",
        "LuchiKey 控制台",
      ),
    );
    expect(toast.info).toHaveBeenCalled();
  });
});
