import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  MemberCard,
  MemberCardMeter,
  maskEmail,
} from "@/components/luchikey/kit";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("MemberCard", () => {
  it("shows the balance, the bonus line and the masked account", () => {
    render(
      <MemberCard
        signedIn
        balance="$128.50"
        bonus="其中签到赠送 $3.50"
        account={maskEmail("smoke@example.com")}
      />,
    );
    const card = screen.getByRole("group", { name: "会员卡" });
    expect(card).toHaveTextContent("可用余额");
    expect(card).toHaveTextContent("$128.50");
    expect(card).toHaveTextContent("其中签到赠送 $3.50");
    expect(card).toHaveTextContent("sm•••@example.com");
    expect(card).toHaveTextContent("LuchiKey");
  });

  it("is one button with the given name when it can be clicked", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <MemberCard
        signedIn
        balance="$128.50"
        onClick={onClick}
        ariaLabel="会员卡：可用余额 $128.50"
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "会员卡：可用余额 $128.50" }),
    );
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("hides the balance and shows the prompt and children when signed out", () => {
    render(
      <MemberCard signedIn={false} balance="$128.50">
        <button type="button">登录</button>
      </MemberCard>,
    );
    const card = screen.getByRole("group", { name: "会员卡" });
    expect(card).not.toHaveTextContent("$128.50");
    expect(card).not.toHaveTextContent("可用余额");
    expect(card).toHaveTextContent("登录后显示余额");
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
  });

  it("takes a custom signed-out prompt", () => {
    render(
      <MemberCard
        signedIn={false}
        balance=""
        signedOutText="先登录 LuchiKey"
      />,
    );
    expect(screen.getByRole("group", { name: "会员卡" })).toHaveTextContent(
      "先登录 LuchiKey",
    );
  });

  it("draws at most two key edges behind the pane card", () => {
    const { container } = render(
      <MemberCard
        signedIn
        balance="$1.00"
        peekKeys={["claude", "codex", "gemini"]}
      />,
    );
    const edges = container.querySelectorAll(".lk-peek");
    expect(edges).toHaveLength(2);
    // 后面的先画：codex 在最下面，claude 紧贴卡背
    expect(edges[0]).toHaveAttribute("data-tone", "codex");
    expect(edges[1]).toHaveAttribute("data-tone", "claude");
  });

  it("renders the mini variant as decoration only", () => {
    const { container } = render(
      <MemberCard
        variant="mini"
        signedIn
        balance="$128.50"
        peekKeys={["claude"]}
      />,
    );
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(container).toHaveTextContent("$128.50");
    expect(
      container.querySelector('.lk-peek[data-tone="claude"]'),
    ).not.toBeNull();
  });

  it("shows a dash on the mini card when signed out", () => {
    const { container } = render(
      <MemberCard variant="mini" signedIn={false} balance="$128.50" />,
    );
    expect(container).not.toHaveTextContent("$128.50");
    expect(container).toHaveTextContent("—");
  });

  it("applies dark ring and text-badge on alert chip and full-contrast white text on MemberCardMeter", () => {
    const { container } = render(
      <MemberCard
        signedIn
        balance="$12.00"
        alert={{ label: "余额不足", tone: "warn" }}
        meter={
          <MemberCardMeter percent={42} label="Claude 月度订阅" hint="剩 42%" />
        }
      />,
    );
    const chip = container.querySelector('[data-lk-card-alert="warn"]');
    expect(chip?.className).toContain("text-badge");
    expect(chip?.className).toContain("dark:ring-1");
    expect(chip?.className).toContain("dark:ring-white/20");
    expect(chip?.className).toContain("bg-[var(--lk-card-warn-bg)]");
    expect(chip?.className).toContain("text-[var(--lk-card-warn-fg)]");

    const meterRow = screen.getByText("Claude 月度订阅").parentElement;
    expect(meterRow?.className).toContain("text-badge");
    expect(meterRow?.className).toContain("text-white");
    expect(meterRow?.className).not.toContain("text-white/85");
    expect(screen.getByText("剩 42%").className).toContain("lk-num");
  });

  it.each([
    [
      "danger",
      "bg-[var(--lk-card-danger-bg)]",
      "text-[var(--lk-card-danger-fg)]",
    ],
    [
      "neutral",
      "bg-[var(--lk-card-neutral-bg)]",
      "text-[var(--lk-card-neutral-fg)]",
    ],
  ] as const)(
    "uses non-darkening card-safe alert tokens for %s tone",
    (tone, bgClass, fgClass) => {
      const { container } = render(
        <MemberCard
          signedIn
          balance="$0.00"
          alert={{ label: "状态提示", tone }}
        />,
      );
      const chip = container.querySelector(`[data-lk-card-alert="${tone}"]`);
      expect(chip?.className).toContain(bgClass);
      expect(chip?.className).toContain(fgClass);
    },
  );
});
