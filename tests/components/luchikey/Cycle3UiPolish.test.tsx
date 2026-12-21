import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { Button } from "@/components/ui/button";
import { SheetHeader } from "@/components/luchikey/kit/SheetHeader";
import { PriceFilters } from "@/components/luchikey/prices/PriceFilters";
import { NetworkSelfCheckPanel } from "@/components/luchikey/NetworkSelfCheckPanel";
import { BrowserAuthSection } from "@/components/luchikey/login/BrowserAuthSection";
import { createTestQueryClient } from "../../utils/testQueryClient";

const ROOT = path.resolve(__dirname, "../../..");

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
});

describe("Cycle 3 UI / WCAG / Layout Polish", () => {
  it("uses WCAG AA bg-destructive / text-destructive-foreground on Button[variant=destructive] (C3-P1-1)", () => {
    render(<Button variant="destructive">确认解绑</Button>);
    const btn = screen.getByRole("button", { name: "确认解绑" });
    expect(btn.className).toContain("bg-destructive");
    expect(btn.className).toContain("text-destructive-foreground");
    expect(btn.className).not.toContain("bg-danger");

    const css = readFileSync(path.join(ROOT, "src/index.css"), "utf8");
    expect(css).toContain("--destructive: 0 72.2% 50.6%;");
    expect(css).toContain("--destructive: 4 74% 48%;");
    expect(css).toContain("--destructive-foreground: 0 0% 100%;");
  });

  it("protects SheetHeader h1 from crushing when titleAddon and actions coexist (C3-P1-3)", () => {
    render(
      <SheetHeader
        title="Model Pricing"
        subtitle="Calculated using your assigned groups"
        titleAddon={<div>Model pricing | Available channels</div>}
        actions={<div>¥ CNY | $ USD</div>}
      />,
    );
    const heading = screen.getByRole("heading", {
      level: 1,
      name: "Model Pricing",
    });
    expect(heading.className).toContain("shrink-0");
    expect(heading.className).toContain("max-w-full");
    expect(heading.parentElement?.className).toContain("flex-wrap");
  });

  it("renders concise non-clipping PriceFilters placeholder and min-w-[210px] (C3-P2-7)", async () => {
    await i18n.changeLanguage("en");
    const view = render(
      <PriceFilters
        mode="byGroup"
        onModeChange={vi.fn()}
        platforms={["anthropic"]}
        platform="all"
        onPlatformChange={vi.fn()}
        groupOptions={[]}
        groupId="all"
        onGroupIdChange={vi.fn()}
        rateOptions={[]}
        rate="all"
        onRateChange={vi.fn()}
        hasImageModels={false}
        imageOnly={false}
        onImageOnlyChange={vi.fn()}
        hasActiveFilters={false}
        onResetFilters={vi.fn()}
        search=""
        onSearchChange={vi.fn()}
      />,
    );
    try {
      const input = screen.getByPlaceholderText("Search models or groups…");
      expect(input.parentElement?.className).toContain("min-w-[210px]");
      expect(input.className).toContain("pr-3");
    } finally {
      view.unmount();
      await i18n.changeLanguage("zh");
    }
  });

  it("hides duplicated title and description in NetworkSelfCheckPanel when hideHeader is true (C3-P2-6)", () => {
    const { rerender } = render(<NetworkSelfCheckPanel variant="inline" />);
    expect(screen.getByText("网络与代理自检")).toBeInTheDocument();
    expect(screen.getByText(/检测 LuchiKey 多域连通性/)).toBeInTheDocument();

    rerender(<NetworkSelfCheckPanel variant="inline" hideHeader />);
    expect(screen.queryByText("网络与代理自检")).toBeNull();
    expect(screen.queryByText(/检测 LuchiKey 多域连通性/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "一键网络自检" }),
    ).toBeInTheDocument();
  });

  it("uses compact 3-column OAuth provider grid with full aria-label when >= 4 providers are enabled (C3-P1-2)", () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <BrowserAuthSection
          context="login"
          settings={{
            googleOAuthEnabled: true,
            githubOAuthEnabled: true,
            otherOAuthProviders: ["linuxdo", "wechat", "dingtalk"],
            passkeyEnabled: true,
          }}
        />
      </QueryClientProvider>,
    );
    const googleBtn = screen.getByRole("button", { name: "使用 Google 登录" });
    expect(googleBtn).toHaveTextContent("Google");
    expect(googleBtn.parentElement?.className).toContain("grid-cols-3");
  });

  it("keeps concise English QuickActions copy and 240px AllFeaturesPage grid tile min width (C3-P2-1 / P2-2)", () => {
    expect((EDITION_MESSAGES.en.luchikey as any).home.redeem).toBe("Redeem");
    expect((EDITION_MESSAGES.en.luchikey as any).home.checkin).toBe("Check in");

    const allFeaturesSrc = readFileSync(
      path.join(ROOT, "src/components/luchikey/hub/AllFeaturesPage.tsx"),
      "utf8",
    );
    expect(allFeaturesSrc).toContain("const TILE_MIN_WIDTH = 240;");
  });
});
