import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChipGroup, type ChipOption } from "@/components/luchikey/kit";
import type { ChipGroupProps } from "@/components/luchikey/kit/ChipGroup";

type Range = "today" | "7d" | "30d";

const OPTIONS: readonly ChipOption<Range>[] = [
  { value: "today", label: "今天" },
  { value: "7d", label: "近 7 天", count: 12 },
  { value: "30d", label: "近 30 天", disabled: true },
];

function renderChips(props: Partial<ChipGroupProps<Range>> = {}) {
  const onChange = vi.fn();
  render(
    <ChipGroup<Range>
      options={OPTIONS}
      value="today"
      onChange={onChange}
      ariaLabel="时间段"
      {...props}
    />,
  );
  const group = screen.getByRole("group", { name: "时间段" });
  const chips = within(group).getAllByRole("button");
  return { onChange, group, chips };
}

describe("ChipGroup", () => {
  it("marks the selected chip with aria-pressed, a check mark and a heavier weight", () => {
    const { chips } = renderChips();
    expect(chips.map((chip) => chip.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
      "false",
    ]);
    // 选中项不只靠颜色：多一个对勾、字更粗；对勾不进可访问名称
    expect(chips[0].querySelector("svg")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(chips[1].querySelector("svg")).toBeNull();
    expect(chips[0].className).toContain("font-bold");
    expect(chips[1].className).toContain("font-semibold");
    expect(screen.getByRole("button", { name: "今天" })).toBe(chips[0]);
  });

  it("gives every chip the forced-colors hook", () => {
    const { chips } = renderChips();
    chips.forEach((chip) => expect(chip).toHaveClass("lk-choice"));
  });

  it("calls onChange only for a chip that is not selected yet", async () => {
    const user = userEvent.setup();
    const { onChange, chips } = renderChips();
    await user.click(chips[0]);
    expect(onChange).not.toHaveBeenCalled();
    await user.click(chips[1]);
    expect(onChange).toHaveBeenCalledWith("7d");
  });

  it("does not pick a disabled chip", async () => {
    const user = userEvent.setup();
    const { onChange, chips } = renderChips();
    expect(chips[2]).toBeDisabled();
    await user.click(chips[2]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("disables every chip when the whole group is disabled", () => {
    const { chips } = renderChips({ disabled: true });
    chips.forEach((chip) => expect(chip).toBeDisabled());
  });

  it("shows the count after the label", () => {
    const { chips } = renderChips();
    expect(chips[1]).toHaveTextContent(/^近 7 天\s*12$/);
  });

  it("uses an outlined selection next to a navy primary button", () => {
    const { chips } = renderChips({ tone: "outline" });
    expect(chips[0].className).toContain("shadow-[inset_0_0_0_1.5px");
    expect(chips[0].className).not.toContain("bg-[var(--lk-navy)]");
  });

  it("fills the selection with navy by default", () => {
    const { chips } = renderChips();
    expect(chips[0].className).toContain("bg-[var(--lk-navy)]");
  });

  it("leaves every chip unpressed when nothing is selected", () => {
    const { chips } = renderChips({ value: null });
    chips.forEach((chip) =>
      expect(chip).toHaveAttribute("aria-pressed", "false"),
    );
  });

  it("adds motion-safe press scale rebound with transform transition", () => {
    const { chips } = renderChips();
    expect(chips[0].className).toContain(
      "motion-safe:enabled:active:scale-[0.97]",
    );
    expect(chips[0].className).toContain("transform");
  });
});
