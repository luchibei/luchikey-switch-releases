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

  it("renders a GPU translate3d sliding thumb when option geometry is available", () => {
    const originalRaf = window.requestAnimationFrame;
    const rafQueue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };

    const defineBox = (
      el: HTMLElement,
      box: { left: number; top: number; width: number; height: number },
    ) => {
      Object.defineProperty(el, "offsetLeft", {
        value: box.left,
        configurable: true,
      });
      Object.defineProperty(el, "offsetTop", {
        value: box.top,
        configurable: true,
      });
      Object.defineProperty(el, "offsetWidth", {
        value: box.width,
        configurable: true,
      });
      Object.defineProperty(el, "offsetHeight", {
        value: box.height,
        configurable: true,
      });
    };

    try {
      const { rerender } = render(
        <SegmentedSwitch<Mode>
          options={OPTIONS}
          value="relay"
          onChange={vi.fn()}
          ariaLabel="滑块测试"
        />,
      );
      const group = screen.getByRole("group", { name: "滑块测试" });
      const [first, second] = within(group).getAllByRole("button");
      defineBox(first, { left: 2, top: 2, width: 84, height: 36 });
      defineBox(second, { left: 88, top: 2, width: 72, height: 36 });

      // 切换选项触发重新测量，生成纯 GPU translate3d 滑块
      rerender(
        <SegmentedSwitch<Mode>
          options={OPTIONS}
          value="official"
          onChange={vi.fn()}
          ariaLabel="滑块测试"
        />,
      );
      const thumb = group.querySelector<HTMLElement>("[data-lk-seg-thumb]");
      expect(thumb).not.toBeNull();
      expect(thumb?.tagName).toBe("DIV");
      expect(thumb?.style.transform).toBe("translate3d(88px, 2px, 0)");
      expect(thumb?.style.width).toBe("72px");
      expect(thumb?.style.height).toBe("36px");
      expect(group).toHaveAttribute("data-lk-seg-thumb", "on");

      // 切回第一项：transform 跟随更新
      rerender(
        <SegmentedSwitch<Mode>
          options={OPTIONS}
          value="relay"
          onChange={vi.fn()}
          ariaLabel="滑块测试"
        />,
      );
      expect(
        group.querySelector<HTMLElement>("[data-lk-seg-thumb]")?.style
          .transform,
      ).toBe("translate3d(2px, 2px, 0)");

      // value=null 时卸载滑块
      rerender(
        <SegmentedSwitch<Mode>
          options={OPTIONS}
          value={null}
          onChange={vi.fn()}
          ariaLabel="滑块测试"
        />,
      );
      expect(group.querySelector("[data-lk-seg-thumb]")).toBeNull();
      expect(group).not.toHaveAttribute("data-lk-seg-thumb");
    } finally {
      window.requestAnimationFrame = originalRaf;
    }
  });

  it("marks fullWidth groups with data-full-width=true so thumb skips layout width transitions (C-04)", () => {
    const { group } = renderSwitch({ fullWidth: true });
    expect(group).toHaveAttribute("data-full-width", "true");
  });
});
