import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayGroup } from "@/lib/api/relayAccount";
import {
  ExtraGroupsPicker,
  MAX_KEY_GROUPS,
  unavailableGroupIds,
} from "@/components/luchikey/keys/ExtraGroupsPicker";

const group = (
  id: number,
  name: string,
  platform = "anthropic",
): RelayGroup => ({
  id,
  name,
  description: "",
  platform,
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
});

const GROUPS = [
  group(3, "Claude 标准"),
  group(5, "GPT 标准", "openai"),
  group(7, "Gemini", "gemini"),
];

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("ExtraGroupsPicker", () => {
  it("offers every group except the main one and toggles them", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ExtraGroupsPicker
        primaryId={3}
        value={[7]}
        onChange={onChange}
        groups={GROUPS}
      />,
    );
    expect(screen.queryByRole("checkbox", { name: /Claude 标准/ })).toBeNull();
    const gpt = screen.getByRole("checkbox", { name: /GPT 标准/ });
    const gemini = screen.getByRole("checkbox", { name: /^Gemini/ });
    expect(gemini).toBeChecked();
    await user.click(gpt);
    expect(onChange).toHaveBeenLastCalledWith([7, 5]);
    await user.click(screen.getByRole("button", { name: "去掉「Gemini」" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    await user.click(screen.getByRole("button", { name: "全部去掉" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("marks groups that are no longer available and stops at 20", () => {
    expect(unavailableGroupIds([5, 99], GROUPS)).toEqual([99]);
    render(
      <ExtraGroupsPicker
        primaryId={3}
        value={[99]}
        onChange={vi.fn()}
        groups={GROUPS}
      />,
    );
    expect(
      screen.getByText("分组 #99（已停用或无权使用）"),
    ).toBeInTheDocument();
  });

  it("disables more groups once the key has twenty", () => {
    const many = Array.from({ length: MAX_KEY_GROUPS + 2 }, (_, index) =>
      group(100 + index, `分组 ${index}`),
    );
    const chosen = many.slice(1, MAX_KEY_GROUPS).map((item) => item.id);
    render(
      <ExtraGroupsPicker
        primaryId={many[0].id}
        value={chosen}
        onChange={vi.fn()}
        groups={many}
      />,
    );
    // 主分组 + 19 个 = 20：没选的那两个不能再勾
    const last = screen.getByRole("checkbox", {
      name: new RegExp(`^分组 ${MAX_KEY_GROUPS + 1}`),
    });
    expect(last).toBeDisabled();
    expect(
      screen.getByText(`已经 ${MAX_KEY_GROUPS} 个分组了`),
    ).toBeInTheDocument();
  });

  it("filters a long list by name or platform", async () => {
    const user = userEvent.setup();
    const many = [
      ...GROUPS,
      group(8, "Claude 高速"),
      group(9, "Claude 夜间"),
      group(10, "Codex 专线", "openai"),
      group(11, "Gemini 备用", "gemini"),
    ];
    render(
      <ExtraGroupsPicker
        primaryId={3}
        value={[]}
        onChange={vi.fn()}
        groups={many}
      />,
    );
    await user.type(
      screen.getByRole("textbox", { name: "按名字或平台筛选" }),
      "openai",
    );
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    await user.clear(screen.getByRole("textbox", { name: "按名字或平台筛选" }));
    await user.type(
      screen.getByRole("textbox", { name: "按名字或平台筛选" }),
      "zzz",
    );
    expect(screen.getByText("没有匹配的分组")).toBeInTheDocument();
  });

  it("keeps the current groups read-only when the group list did not load", () => {
    render(
      <ExtraGroupsPicker
        primaryId={3}
        value={[5, 7]}
        onChange={vi.fn()}
        groups={[]}
      />,
    );
    // 不说成「已停用」，也不给去掉的按钮（去掉了就真的把能用的分组删了）
    expect(screen.getByText("分组 #5")).toBeInTheDocument();
    expect(screen.getByText("分组 #7")).toBeInTheDocument();
    expect(screen.queryByText(/已停用或无权使用/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByText("分组列表没加载出来，暂时改不了分组，已有的照原样保留"),
    ).toBeInTheDocument();
  });

  it("hides picker when multiGroupEnabled is false and value is empty, and blocks adding when pre-populated", () => {
    const { rerender } = render(
      <ExtraGroupsPicker
        primaryId={3}
        value={[]}
        onChange={vi.fn()}
        groups={GROUPS}
        multiGroupEnabled={false}
      />,
    );
    expect(screen.queryByText("同时使用其他分组")).toBeNull();

    rerender(
      <ExtraGroupsPicker
        primaryId={3}
        value={[7]}
        onChange={vi.fn()}
        groups={GROUPS}
        multiGroupEnabled={false}
      />,
    );
    expect(screen.getByText("Gemini")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
