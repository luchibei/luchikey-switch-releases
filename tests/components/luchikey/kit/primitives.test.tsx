import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CircleAlert, Copy, House, KeyRound, Plus, Wallet } from "lucide-react";
import {
  DashedAddRow,
  IconCircleButton,
  PillButton,
  RoundBadge,
  SheetHeader,
  StatTile,
  StatusPill,
} from "@/components/luchikey/kit";

describe("RoundBadge", () => {
  it("is decorative by default", () => {
    const { container } = render(<RoundBadge icon={Wallet} tone="green" />);
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("can carry readable content", () => {
    render(
      <RoundBadge aria-hidden={false} aria-label="smoke" tone="navy" size={28}>
        S
      </RoundBadge>,
    );
    expect(screen.getByLabelText("smoke")).toHaveTextContent("S");
  });
});

describe("PillButton", () => {
  it("is a plain button that forwards its ref and handles clicks", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    render(
      <PillButton ref={ref} icon={Plus} onClick={onClick}>
        新建 Key
      </PillButton>,
    );
    const button = screen.getByRole("button", { name: "新建 Key" });
    expect(button).toHaveAttribute("type", "button");
    expect(ref.current).toBe(button);
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("is disabled and busy while loading", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <PillButton loading variant="white" onClick={onClick}>
        充值
      </PillButton>,
    );
    const button = screen.getByRole("button", { name: "充值" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("puts a round badge before the label", () => {
    render(
      <PillButton
        variant="white"
        size="lg"
        badge={<RoundBadge icon={Wallet} tone="green" />}
      >
        充值
      </PillButton>,
    );
    const button = screen.getByRole("button", { name: "充值" });
    expect(button.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it("uses dedicated high-contrast disabled tokens on primary buttons instead of low-contrast opacity-45", () => {
    render(
      <PillButton variant="primary" disabled>
        兑换
      </PillButton>,
    );
    const button = screen.getByRole("button", { name: "兑换" });
    expect(button).toBeDisabled();
    expect(button.className).toContain("disabled:opacity-100");
    expect(button.className).toContain(
      "disabled:bg-[var(--lk-navy-disabled-bg)]",
    );
    expect(button.className).toContain(
      "disabled:text-[var(--lk-navy-disabled-fg)]",
    );
  });

  it("binds sm and md heights to --h-control for comfortable density", () => {
    render(
      <>
        <PillButton size="sm">紧凑小钮</PillButton>
        <PillButton size="md">标准中钮</PillButton>
      </>,
    );
    expect(
      screen.getByRole("button", { name: "紧凑小钮" }).className,
    ).toContain("h-[var(--h-control)]");
    expect(
      screen.getByRole("button", { name: "标准中钮" }).className,
    ).toContain("h-[calc(var(--h-control)_+_4px)]");
  });
});

describe("IconCircleButton", () => {
  it("is named by its aria-label, which is also the tooltip", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <IconCircleButton aria-label="复制 Key" icon={Copy} onClick={onClick} />,
    );
    const button = screen.getByRole("button", { name: "复制 Key" });
    expect(button).toHaveAttribute("title", "复制 Key");
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("keeps an explicit title and can be disabled", () => {
    render(
      <IconCircleButton
        aria-label="更多操作"
        title="更多"
        icon={Copy}
        disabled
      />,
    );
    const button = screen.getByRole("button", { name: "更多操作" });
    expect(button).toHaveAttribute("title", "更多");
    expect(button).toBeDisabled();
  });
});

describe("StatTile", () => {
  it("shows the label, the value and the hint", () => {
    render(
      <StatTile
        icon={KeyRound}
        label="可用 Key"
        value="1 / 2"
        hint="1 张已用完"
        hintTone="exhausted"
      />,
    );
    expect(screen.getByText("可用 Key")).toBeInTheDocument();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.getByText("1 张已用完")).toBeInTheDocument();
  });
});

describe("DashedAddRow", () => {
  it("is one button with the label and the hint", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <DashedAddRow
        label="再加一张 Key"
        hint="每台电脑、每个工具可以各用一张"
        onClick={onClick}
      />,
    );
    const button = screen.getByRole("button", { name: /再加一张 Key/ });
    expect(button).toHaveTextContent("每台电脑、每个工具可以各用一张");
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does nothing when disabled", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<DashedAddRow label="添加" disabled onClick={onClick} />);
    await user.click(screen.getByRole("button", { name: "添加" }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("SheetHeader", () => {
  it("renders the title as the page heading with subtitle, actions, and bottom hairline divider", () => {
    const { container } = render(
      <SheetHeader
        icon={House}
        title="首页"
        subtitle="下午好，smoke"
        titleAddon={<StatusPill tone="off">未配置</StatusPill>}
        actions={<PillButton variant="muted">刷新</PillButton>}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "首页" }),
    ).toBeInTheDocument();
    expect(screen.getByText("下午好，smoke")).toBeInTheDocument();
    expect(screen.getByText("未配置")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();
    const header = container.querySelector("header");
    expect(header?.className).toContain("min-h-[80px]");
    expect(header?.className).toContain("px-[30px]");
    expect(header?.className).toContain("py-4");
    expect(header?.className).toContain("border-b");
    expect(header?.className).toContain("border-[var(--lk-line)]");
  });

  it("accepts a ready-made node as the icon", () => {
    render(
      <SheetHeader
        icon={<span data-testid="custom-icon">C</span>}
        tone="light"
        title="Claude Code"
      />,
    );
    expect(screen.getByTestId("custom-icon")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Claude Code" }),
    ).toBeInTheDocument();
  });
});

describe("StatusPill", () => {
  it("always shows the status as text, the dot or icon is decoration", () => {
    const { container } = render(
      <>
        <StatusPill tone="ok">正常</StatusPill>
        <StatusPill tone="exhausted" icon={CircleAlert}>
          额度已用完
        </StatusPill>
        <StatusPill tone="info" variant="text" dot={false}>
          官方
        </StatusPill>
      </>,
    );
    expect(screen.getByText("正常")).toBeInTheDocument();
    expect(screen.getByText("额度已用完")).toBeInTheDocument();
    expect(screen.getByText("官方")).toBeInTheDocument();
    // 正常：一个圆点；额度用完：图标代替圆点；官方：都没有
    expect(
      container.querySelectorAll(':scope > span > [aria-hidden="true"]'),
    ).toHaveLength(2);
  });
});
