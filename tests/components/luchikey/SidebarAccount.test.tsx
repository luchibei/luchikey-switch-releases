import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Sidebar } from "@/components/shell/Sidebar";
import type { VisibleApps } from "@/types";
import type { View } from "@/lib/navigation";
import { isAppPage, parseView } from "@/lib/navigation";
import { createTestQueryClient } from "../../utils/testQueryClient";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { resolvedLanguage: "zh" },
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

const renderSidebar = (view: View, onSelectPage = vi.fn()) => {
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
        onSelectApp={vi.fn()}
        onSelectPage={onSelectPage}
        onSelectSettingsSection={vi.fn()}
        onExitSettings={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return onSelectPage;
};

describe("LuchiKey account page navigation", () => {
  it("is a global page that survives a restart", () => {
    expect(parseView("luchikeyAccount")).toBe("luchikeyAccount");
    expect(isAppPage("luchikeyAccount")).toBe(false);
  });

  it("has a sidebar entry that opens the page", async () => {
    const onSelectPage = renderSidebar("providers");
    const entry = screen.getByRole("button", {
      name: "luchikey.account.nav",
    });
    expect(entry).not.toHaveAttribute("aria-current");

    await userEvent.setup().click(entry);

    expect(onSelectPage).toHaveBeenCalledWith("luchikeyAccount");
  });

  it("marks the entry as the current page", () => {
    renderSidebar("luchikeyAccount");
    expect(
      screen.getByRole("button", { name: "luchikey.account.nav" }),
    ).toHaveAttribute("aria-current", "page");
  });
});
