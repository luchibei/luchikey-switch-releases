import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Sparkles } from "lucide-react";
import { NavPill } from "@/components/luchikey/shell/NavPill";
import { ShellRailContext } from "@/components/luchikey/shell/rail";

function renderPill(current: boolean, rail = false) {
  render(
    <ShellRailContext.Provider value={rail}>
      <NavPill
        label="全部功能"
        icon={Sparkles}
        tone="blue"
        current={current}
        onClick={vi.fn()}
        hint="有新版本"
        dot
      />
    </ShellRailContext.Provider>,
  );
  const pill = screen.getByRole("button", { name: "全部功能" });
  // 小点没有文字、对读屏隐藏：意思在 hint 里
  const dot = Array.from(
    pill.querySelectorAll("span[aria-hidden='true']"),
  ).find((el) => el.className.includes("h-2 w-2"));
  return { pill, dot };
}

describe("NavPill new-item dot", () => {
  it.each([false, true])(
    "is blue (not the healthy green) when the pill is not the current page (rail=%s)",
    (rail) => {
      const { pill, dot } = renderPill(false, rail);
      expect(pill).toHaveAccessibleDescription("有新版本");
      expect(dot?.className).toContain("bg-[var(--lk-new-dot)]");
      expect(dot?.className).not.toContain("bg-success");
    },
  );

  it.each([false, true])(
    "uses the pill's text colour on the navy current pill (rail=%s)",
    (rail) => {
      const { dot } = renderPill(true, rail);
      expect(dot?.className).toContain("bg-[var(--lk-navy-fg)]");
    },
  );
});
