import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Sidebar } from "@/components/shell/Sidebar";
import { LuchiKeyDirectory } from "@/components/luchikey/shell/LuchiKeyDirectory";
import type { VisibleApps } from "@/types";
import type { View } from "@/lib/navigation";
import { defaultView, isAppPage, parseView } from "@/lib/navigation";
import { createTestQueryClient } from "../../utils/testQueryClient";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options?.email ? `${key}:${options.email}` : key,
    i18n: { resolvedLanguage: "zh", language: "zh" },
  }),
}));

vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => ({ hasUpdate: false, updateInfo: null }),
}));

vi.mock("@/hooks/useSidebarStatus", () => ({
  useSidebarStatus: () => ({
    appStatus: () => ({ mode: "direct", alert: false }),
    todayCost: 0,
    todayTokens: 0,
    todayRequests: 0,
    todayHitRate: 0,
    authNeedsAttention: false,
  }),
}));

const account = vi.hoisted(() => ({
  signedIn: false,
  status: undefined as
    | undefined
    | { user: { email: string } | null; signedIn: boolean },
  openLogin: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));

const DEFAULT_VISIBLE = {
  claude: true,
  codex: true,
  gemini: true,
} as VisibleApps;

const renderSidebar = (
  view: View,
  visibleApps: VisibleApps = DEFAULT_VISIBLE,
) => {
  const onSelectPage = vi.fn();
  const onSelectApp = vi.fn();
  const client = createTestQueryClient();
  client.setQueryDefaults(["settings"], { staleTime: Infinity });
  client.setQueryData(["settings"], {});
  render(
    <QueryClientProvider client={client}>
      <Sidebar
        activeApp="claude"
        view={view}
        visibleApps={{} as VisibleApps}
        settingsSection="general"
        onSelectApp={onSelectApp}
        onSelectPage={onSelectPage}
        onSelectSettingsSection={vi.fn()}
        onExitSettings={vi.fn()}
        mainDirectory={(collapsed) => (
          <LuchiKeyDirectory
            collapsed={collapsed}
            view={view}
            activeApp="claude"
            visibleApps={visibleApps}
            onSelectApp={onSelectApp}
            onSelectPage={onSelectPage}
          />
        )}
      />
    </QueryClientProvider>,
  );
  return { onSelectPage, onSelectApp };
};

describe("LuchiKey client navigation", () => {
  it("opens the client home by default and maps the old account page to it", () => {
    expect(defaultView(true)).toBe("lkHome");
    expect(defaultView(false)).toBe("providers");
    expect(parseView("luchikeyAccount")).toBe("lkHome");
    for (const view of ["lkHome", "lkKeys", "lkWallet"]) {
      expect(parseView(view)).toBe(view);
      expect(isAppPage(view as View)).toBe(false);
    }
  });

  it("lists the client pages, the three tools and the extensions", async () => {
    const { onSelectPage, onSelectApp } = renderSidebar("lkHome");
    const home = screen.getByRole("button", { name: "luchikey.nav.home" });
    expect(home).toHaveAttribute("aria-current", "page");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "luchikey.nav.keys" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("lkKeys");
    await user.click(
      screen.getByRole("button", { name: "luchikey.nav.wallet" }),
    );
    expect(onSelectPage).toHaveBeenLastCalledWith("lkWallet");
    await user.click(
      screen.getByRole("button", { name: "luchikey.nav.officialAccounts" }),
    );
    expect(onSelectPage).toHaveBeenLastCalledWith("auth");
    await user.click(screen.getByRole("button", { name: "MCP" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("mcp");
    await user.click(screen.getByRole("button", { name: /Codex/ }));
    expect(onSelectApp).toHaveBeenLastCalledWith("codex");
    await user.click(screen.getByRole("button", { name: "nav.settings" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("settings");
  });

  it("lists only the tools shown in the sidebar, relay tools first", () => {
    renderSidebar("lkHome", {
      opencode: true,
      claude: true,
      codex: true,
      gemini: false,
    } as VisibleApps);
    const tools = screen
      .getByRole("group", { name: "luchikey.nav.toolsGroup" })
      .querySelectorAll("button");
    const names = [...tools].map((button) => button.textContent ?? "");
    expect(names.some((name) => name.includes("Gemini"))).toBe(false);
    const position = (label: string) =>
      names.findIndex((name) => name.includes(label));
    expect(position("Claude Code")).toBeGreaterThanOrEqual(0);
    expect(position("Codex")).toBeGreaterThan(position("Claude Code"));
    expect(position("OpenCode")).toBeGreaterThan(position("Codex"));
  });

  it("offers sign-in when signed out", async () => {
    account.signedIn = false;
    renderSidebar("lkHome");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "luchikey.nav.signIn" }));
    expect(account.openLogin).toHaveBeenCalled();
  });

  it("shows the signed-in account", () => {
    account.signedIn = true;
    account.status = { signedIn: true, user: { email: "user@example.com" } };
    renderSidebar("lkHome");
    expect(
      screen.getByRole("button", {
        name: "luchikey.nav.signedInAs:user@example.com",
      }),
    ).toBeTruthy();
    account.signedIn = false;
    account.status = undefined;
  });
});
