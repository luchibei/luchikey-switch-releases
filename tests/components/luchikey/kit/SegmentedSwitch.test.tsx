import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  SegmentedSwitch,
  type SegmentedOption,
  type SegmentedSwitchProps,
} from "@/components/luchikey/kit";

type Mode = "relay" | "official";

const OPTIONS: readonly SegmentedOption<Mode>[] = [
  { value: "relay", label: "中转站" },
  { value: "official", label: "官方" },
];

function renderSwitch(props: Partial<SegmentedSwitchProps<Mode>> = {}) {
  const onChange = vi.fn();
  render(
    <SegmentedSwitch<Mode>
      options={OPTIONS}
      value="relay"
      onChange={onChange}
      ariaLabel="Claude Code"
      {...props}
    />,
  );
  const group = screen.getByRole("group", { name: "Claude Code" });
  const button = (name: string) => within(group).getByRole("button", { name });
  return { onChange, group, button };
}

describe("SegmentedSwitch", () => {
  it("marks the selected option with aria-pressed", () => {
    const { button } = renderSwitch();
    expect(button("中转站")).toHaveAttribute("aria-pressed", "true");
    expect(button("官方")).toHaveAttribute("aria-pressed", "false");
  });

  it("leaves every option unpressed when nothing is selected", () => {
    const { button } = renderSwitch({ value: null });
    expect(button("中转站")).toHaveAttribute("aria-pressed", "false");
    expect(button("官方")).toHaveAttribute("aria-pressed", "false");
  });

  it("calls onChange only for an option that is not selected yet", async () => {
    const user = userEvent.setup();
    const { onChange, button } = renderSwitch();

    await user.click(button("中转站"));
    expect(onChange).not.toHaveBeenCalled();

    await user.click(button("官方"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("official");
  });

  it("does not switch to a disabled option and shows why", async () => {
    const user = userEvent.setup();
    const { onChange, button } = renderSwitch({
      options: [
        OPTIONS[0],
        { ...OPTIONS[1], disabled: true, title: "还没有官方账号" },
      ],
    });

    expect(button("官方")).toBeDisabled();
    expect(button("官方")).toHaveAttribute("title", "还没有官方账号");
    await user.click(button("官方"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("disables the whole group while switching and marks it busy", async () => {
    const user = userEvent.setup();
    const { onChange, group, button } = renderSwitch({
      disabled: true,
      busyValue: "official",
    });

    expect(group).toHaveAttribute("aria-busy", "true");
    expect(button("中转站")).toBeDisabled();
    expect(button("官方")).toBeDisabled();
    // 转圈时文字还在：按钮的名字不变
    expect(button("官方")).toHaveTextContent("官方");
    await user.click(button("官方"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("is not busy by default", () => {
    const { group } = renderSwitch();
    expect(group).not.toHaveAttribute("aria-busy");
  });

  it("uses the navy tone by default", () => {
    const { group } = renderSwitch();
    expect(group).toHaveAttribute("data-tone", "navy");
  });

  it("can use the outlined tone next to a navy primary button", () => {
    const { group, button } = renderSwitch({ tone: "outline" });
    // kit.css 按 data-tone 画描边款；选中语义不变
    expect(group).toHaveAttribute("data-tone", "outline");
    expect(button("中转站")).toHaveAttribute("aria-pressed", "true");
  });
});
