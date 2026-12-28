import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { VisibleApps } from "@/types";
import { createTestQueryClient } from "../../../utils/testQueryClient";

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

import { ToolDock } from "@/components/luchikey/shell/ToolDock";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("ToolDock short labels", () => {
  it("renders short names Qoder and Step for qoder and stepcode without truncation", () => {
    const qc = createTestQueryClient();
    qc.setQueryData(["settings"], {
      appOrder: ["claude", "qoder", "stepcode"],
    });
    const visibleApps = {
      claude: true,
      qoder: true,
      stepcode: true,
    } as VisibleApps;

    render(
      <QueryClientProvider client={qc}>
        <ToolDock
          view="lkHome"
          activeApp="claude"
          visibleApps={visibleApps}
          onSelectApp={vi.fn()}
          onSelectPage={vi.fn()}
          appsUpdateAvailable={false}
        />
      </QueryClientProvider>,
    );

    const qoderBtn = screen.getByRole("button", { name: "Qoder CLI" });
    expect(qoderBtn).toHaveTextContent("Qoder");
    expect(qoderBtn).not.toHaveTextContent("Qoder CLI");

    const stepBtn = screen.getByRole("button", { name: "Step Code" });
    expect(stepBtn).toHaveTextContent("Step");
    expect(stepBtn).not.toHaveTextContent("Step Code");
    expect(stepBtn.className).toContain("motion-safe:active:scale-[0.97]");
    expect(stepBtn.className).toContain("motion-safe:transition-transform");
  });
});
