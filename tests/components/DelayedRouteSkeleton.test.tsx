import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DelayedRouteSkeleton } from "@/components/DelayedRouteSkeleton";
import { KeyBulkBar } from "@/components/luchikey/keys/KeyBulkBar";

describe("DelayedRouteSkeleton", () => {
  it("falls back to an opaque card without backdrop blur under prefers-reduced-transparency (C-05)", () => {
    render(
      <DelayedRouteSkeleton variant="dialog" delayMs={0} label="加载中" />,
    );
    const status = screen.getByTestId("delayed-route-skeleton");
    expect(status).toHaveAttribute("data-variant", "dialog");
    const pill = status.firstElementChild as HTMLElement;
    expect(pill.className).toContain("backdrop-blur-md");
    expect(pill.className).toContain(
      "[@media(prefers-reduced-transparency:reduce)]:bg-card",
    );
    expect(pill.className).toContain(
      "[@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none",
    );
  });
});

describe("KeyBulkBar", () => {
  it("animates entrance with GPU-only fade and slide classes gated by motion-safe (C-04)", () => {
    render(
      <KeyBulkBar
        count={2}
        onEnable={vi.fn()}
        onDisable={vi.fn()}
        onBulkEdit={vi.fn()}
        onDelete={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const bar = screen.getByTestId("lk-key-bulk-bar");
    expect(bar.className).toContain("motion-safe:animate-in");
    expect(bar.className).toContain("motion-safe:fade-in-0");
    expect(bar.className).toContain("motion-safe:slide-in-from-bottom-2");
    expect(bar.className).toContain("motion-safe:duration-150");
  });
});
