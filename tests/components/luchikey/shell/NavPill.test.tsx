import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Gift, Sparkles } from "lucide-react";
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

  it("adds high-contrast ring on danger dot when current is true", () => {
    render(
      <ShellRailContext.Provider value={false}>
        <NavPill
          label="服务状态"
          icon={Sparkles}
          tone="blue"
          current
          onClick={vi.fn()}
          dot
          dotTone="danger"
        />
      </ShellRailContext.Provider>,
    );
    const pill = screen.getByRole("button", { name: "服务状态" });
    const dot = Array.from(
      pill.querySelectorAll("span[aria-hidden='true']"),
    ).find((el) => el.className.includes("h-2 w-2"));
    expect(dot?.className).toContain("bg-[var(--lk-danger)]");
    expect(dot?.className).toContain("ring-2");
  });

  it.each([false, true])(
    "adds high-contrast ring on ok dot when current is true and press scale rebound (rail=%s)",
    (rail) => {
      render(
        <ShellRailContext.Provider value={rail}>
          <NavPill
            label="服务状态"
            icon={Sparkles}
            tone="blue"
            current
            onClick={vi.fn()}
            dot
            dotTone="ok"
          />
        </ShellRailContext.Provider>,
      );
      const pill = screen.getByRole("button", { name: "服务状态" });
      expect(pill.className).toContain("motion-safe:active:scale-[0.97]");
      expect(pill.className).toContain("transform");
      const dot = Array.from(
        pill.querySelectorAll("span[aria-hidden='true']"),
      ).find((el) => el.className.includes("h-2 w-2"));
      expect(dot?.className).toContain("bg-success");
      expect(dot?.className).toContain("ring-2");
      expect(dot?.className).toContain("ring-[color:var(--lk-navy-fg)]");
    },
  );

  it("positions draws badge away from dot in rail mode", () => {
    render(
      <ShellRailContext.Provider value>
        <NavPill
          label="抽奖"
          icon={Gift}
          tone="green"
          current={false}
          onClick={vi.fn()}
          dot
          draws={2}
        />
      </ShellRailContext.Provider>,
    );
    const pill = screen.getByRole("button", { name: "抽奖" });
    const spans = Array.from(pill.querySelectorAll("span[aria-hidden='true']"));
    const dot = spans.find((el) => el.className.includes("h-2 w-2"));
    const drawsBadge = spans.find((el) =>
      el.className.includes("bg-[var(--lk-status-ok-dot)]"),
    );
    expect(dot?.className).toContain("top-1");
    expect(drawsBadge?.className).toContain("bottom-0");
    expect(drawsBadge?.className).toContain("start-1");
  });

  it("caps large lottery draw counts at 99+", () => {
    render(
      <ShellRailContext.Provider value={false}>
        <NavPill
          label="抽奖"
          icon={Gift}
          tone="green"
          current={false}
          onClick={vi.fn()}
          draws={142}
        />
      </ShellRailContext.Provider>,
    );
    expect(screen.getByText("99+")).toBeInTheDocument();
  });

  it.each([true, false])(
    "applies inverted navy foreground on active pill with count badge (rail=%s)",
    (rail) => {
      render(
        <ShellRailContext.Provider value={rail}>
          <NavPill
            label="API Key"
            icon={Sparkles}
            tone="blue"
            current
            onClick={vi.fn()}
            count={7}
          />
        </ShellRailContext.Provider>,
      );
      const pill = screen.getByRole("button", { name: "API Key" });
      expect(pill.className).toContain("text-[var(--lk-navy-fg)]");
      const badge = pill.querySelector(".lk-nav-count");
      expect(badge).not.toBeNull();
      expect(badge).toHaveTextContent("7");
    },
  );
});
