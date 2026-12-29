import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { QuotaBar } from "@/components/luchikey/kit";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const fillOf = (bar: HTMLElement) => bar.firstElementChild as HTMLElement;

describe("QuotaBar", () => {
  it("exposes the used percentage as a progressbar with GPU scaleX fill", () => {
    render(<QuotaBar percent={64} ariaLabel="5 小时额度已用 64%" />);
    const bar = screen.getByRole("progressbar", { name: "5 小时额度已用 64%" });
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar).toHaveAttribute("aria-valuenow", "64");
    const fill = fillOf(bar);
    expect(fill.style.transform).toBe("scaleX(0.64)");
    expect(fill.className).toContain("origin-left");
    expect(fill.className).toContain("motion-safe:transition-transform");
  });

  it("clamps values outside 0–100", () => {
    render(
      <>
        <QuotaBar percent={140} ariaLabel="over" />
        <QuotaBar percent={-5} ariaLabel="under" />
        <QuotaBar percent={Number.NaN} ariaLabel="broken" />
      </>,
    );
    const over = screen.getByRole("progressbar", { name: "over" });
    expect(over).toHaveAttribute("aria-valuenow", "100");
    expect(fillOf(over).style.transform).toBe("scaleX(1)");

    const under = screen.getByRole("progressbar", { name: "under" });
    expect(under).toHaveAttribute("aria-valuenow", "0");
    expect(fillOf(under).style.transform).toBe("scaleX(0)");

    const broken = screen.getByRole("progressbar", { name: "broken" });
    expect(broken).toHaveAttribute("aria-valuenow", "0");
    expect(fillOf(broken).style.transform).toBe("scaleX(0)");
  });

  it("rounds the announced value but keeps the exact scaleX", () => {
    render(<QuotaBar percent={63.6} ariaLabel="partial" />);
    const bar = screen.getByRole("progressbar", { name: "partial" });
    expect(bar).toHaveAttribute("aria-valuenow", "64");
    expect(fillOf(bar).style.transform).toBe("scaleX(0.636)");
  });

  it("falls back to a generic name with the rounded percentage", () => {
    render(<QuotaBar percent={42.4} />);
    expect(
      screen.getByRole("progressbar", { name: "已用 42%" }),
    ).toBeInTheDocument();
  });

  it("shows the caption and marks an exhausted quota", () => {
    render(
      <QuotaBar
        percent={100}
        tone="exhausted"
        label="额度 $20.00 / $20.00"
        hint="已用 100%"
        ariaLabel="额度已用 100%"
      />,
    );
    expect(screen.getByText("额度 $20.00 / $20.00")).toBeInTheDocument();
    expect(screen.getByText("已用 100%")).toBeInTheDocument();
    expect(
      screen.getByRole("progressbar", { name: "额度已用 100%" }),
    ).toHaveAttribute("data-tone", "exhausted");
  });

  it("uses the normal tone by default", () => {
    render(<QuotaBar percent={10} ariaLabel="normal" />);
    expect(screen.getByRole("progressbar", { name: "normal" })).toHaveAttribute(
      "data-tone",
      "normal",
    );
  });
});
