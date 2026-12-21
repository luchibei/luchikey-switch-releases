import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const relayConsoleApi = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  relayConsoleApi,
}));

import { OAuthAccountHint } from "@/components/luchikey/login/OAuthAccountHint";

function renderHint(
  props: {
    onForgot?: () => void;
    forgotClosed?: boolean;
    disabled?: boolean;
  } = {},
) {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <OAuthAccountHint
        onForgot={props.onForgot ?? vi.fn()}
        forgotClosed={props.forgotClosed ?? false}
        disabled={props.disabled ?? false}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  usageApi.publicSettings.mockReset();
  relayConsoleApi.open.mockReset().mockResolvedValue("window");
});

describe("OAuthAccountHint", () => {
  it("renders nothing while loading or when all OAuth switches are off", async () => {
    usageApi.publicSettings.mockReturnValueOnce(new Promise(() => {}));
    const loading = renderHint();
    expect(loading.container).toBeEmptyDOMElement();
    loading.unmount();

    usageApi.publicSettings.mockResolvedValueOnce({
      githubOAuthEnabled: false,
      googleOAuthEnabled: false,
      otherOAuthProviders: [],
    });
    const off = renderHint();
    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    expect(off.container).toBeEmptyDOMElement();
  });

  it("shows summary, expands details, triggers forgot/console, and lists other providers", async () => {
    const user = userEvent.setup();
    const onForgot = vi.fn();
    usageApi.publicSettings.mockResolvedValue({
      githubOAuthEnabled: true,
      googleOAuthEnabled: true,
      otherOAuthProviders: ["linuxdo", "oidc"],
      oidcProviderName: "Corp SSO",
    });

    renderHint({ onForgot });
    expect(
      await screen.findByText(
        /用 GitHub、Google 注册的账号，在应用里也是用邮箱和密码登录。/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/用 LinuxDo、Corp SSO 注册的：/),
    ).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: "怎么登录？" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveTextContent("收起");

    await user.click(
      screen.getByRole("button", { name: "忘了密码，重设一下" }),
    );
    expect(onForgot).toHaveBeenCalledTimes(1);

    await user.click(
      screen.getByRole("button", {
        name: "在控制台窗口里用 GitHub、Google 登录",
      }),
    );
    expect(relayConsoleApi.open).toHaveBeenCalledWith(
      "/profile",
      "LuchiKey 控制台",
    );
  });

  it("shows fallback when public settings fail and hides forgot button when forgotClosed", async () => {
    const user = userEvent.setup();
    usageApi.publicSettings.mockRejectedValueOnce(new Error("fail"));
    const failed = renderHint();
    expect(
      await screen.findByText(/用 GitHub、Google 等第三方账号注册的/),
    ).toBeInTheDocument();
    failed.unmount();

    usageApi.publicSettings.mockResolvedValueOnce({
      githubOAuthEnabled: true,
      googleOAuthEnabled: false,
      otherOAuthProviders: [],
    });
    renderHint({ forgotClosed: true });
    await user.click(await screen.findByRole("button", { name: "怎么登录？" }));
    expect(
      screen.queryByRole("button", { name: "忘了密码，重设一下" }),
    ).toBeNull();
    expect(screen.getByText(/站点没开放找回密码/)).toBeInTheDocument();
  });

  it("includes QQ when qqOAuthEnabled is true (P1-1)", async () => {
    usageApi.publicSettings.mockResolvedValueOnce({
      githubOAuthEnabled: false,
      googleOAuthEnabled: false,
      qqOAuthEnabled: true,
      otherOAuthProviders: ["linuxdo"],
    });
    renderHint();
    expect(
      await screen.findByText(/用 QQ、LinuxDo 注册的：/),
    ).toBeInTheDocument();
  });
});
