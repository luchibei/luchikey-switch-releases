import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";

const keyEditApi = vi.hoisted(() => ({
  detail: vi.fn(),
  update: vi.fn(),
  groupModels: vi.fn(),
}));

vi.mock("@/lib/api/relayKeyEdit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyEdit")>()),
  keyEditApi,
}));

import { AllowedModelsPicker } from "@/components/luchikey/keys/AllowedModelsPicker";

function renderPicker(props: {
  groupIds: number[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AllowedModelsPicker {...props} />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  keyEditApi.groupModels.mockReset();
});

describe("AllowedModelsPicker", () => {
  it("loads models for selected groups, filters by search, and toggles selection", async () => {
    keyEditApi.groupModels.mockResolvedValue([
      "gpt-6.2-sol",
      "claude-sonnet-4-6",
      "gemini-3.8-flash",
    ]);
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderPicker({ groupIds: [3], value: [], onChange });

    expect(await screen.findByText("gpt-6.2-sol")).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("搜索模型 ID…"), "claude");
    expect(screen.getByText("claude-sonnet-4-6")).toBeInTheDocument();
    expect(screen.queryByText("gpt-6.2-sol")).toBeNull();

    await user.click(screen.getByLabelText("claude-sonnet-4-6"));
    expect(onChange).toHaveBeenCalledWith(["claude-sonnet-4-6"]);
  });

  it("shows fallback message when gateway does not support groups.models", async () => {
    keyEditApi.groupModels.mockRejectedValue(new Error("404 Not Found"));
    renderPicker({ groupIds: [3], value: [], onChange: vi.fn() });

    expect(
      await screen.findByText("当前网关暂未返回分组模型列表。"),
    ).toBeInTheDocument();
  });

  it("prevents Enter from submitting parent form and clears search on Escape without bubbling", async () => {
    keyEditApi.groupModels.mockResolvedValue(["gpt-5", "claude-sonnet-4-6"]);
    const onSubmit = vi.fn((e) => e.preventDefault());
    const onParentKeyDown = vi.fn();
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <div onKeyDown={onParentKeyDown}>
          <form onSubmit={onSubmit}>
            <AllowedModelsPicker groupIds={[3]} value={[]} onChange={vi.fn()} />
            <button type="submit">提交</button>
          </form>
        </div>
      </QueryClientProvider>,
    );

    await screen.findByText("gpt-5");
    const search = screen.getByPlaceholderText("搜索模型 ID…");
    await user.type(search, "gpt{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();

    onParentKeyDown.mockClear();
    await user.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(onParentKeyDown).not.toHaveBeenCalled();
  });

  it("surfaces fetch error + retry even when value is non-empty, and handles partial group fetch errors", async () => {
    keyEditApi.groupModels
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(["gpt-5"]);
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderPicker({ groupIds: [3], value: ["legacy-model"], onChange });

    const errorBanner = await screen.findByTestId(
      "lk-allowed-models-fetch-error",
    );
    expect(errorBanner).toHaveTextContent("当前网关暂未返回分组模型列表。");
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("gpt-5")).toBeInTheDocument();

    // Partial failure across 2 groups: fulfilled models stay usable + partial notice shown
    keyEditApi.groupModels.mockImplementation(async (id: number) => {
      if (id === 10) return ["claude-sonnet-4-6"];
      throw new Error("group 11 failed");
    });
    renderPicker({ groupIds: [10, 11], value: [], onChange: vi.fn() });
    expect(await screen.findByText("claude-sonnet-4-6")).toBeInTheDocument();
    expect(
      screen.getByText(/有 1 个分组的模型列表未能加载/),
    ).toBeInTheDocument();
  });

  it("flags out-of-group selected models and prunes them in one click", async () => {
    keyEditApi.groupModels.mockResolvedValue(["gpt-5", "gpt-5-mini"]);
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderPicker({
      groupIds: [3],
      value: ["gpt-5", "claude-sonnet-4-6"],
      onChange,
    });

    const notice = await screen.findByTestId("lk-allowed-models-incompatible");
    expect(notice).toHaveTextContent(/1 个已选模型不在当前所选分组中/);
    await user.click(screen.getByRole("button", { name: "移除不支持的模型" }));
    expect(onChange).toHaveBeenCalledWith(["gpt-5"]);
  });

  it("rejects custom allowed_models containing internal whitespace immediately client-side", async () => {
    keyEditApi.groupModels.mockResolvedValue(["claude-sonnet-5-5"]);
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderPicker({ groupIds: [3], value: [], onChange });

    await screen.findByText("claude-sonnet-5-5");
    const search = screen.getByPlaceholderText("搜索模型 ID…");
    await user.type(search, "claude sonnet *");
    await user.click(
      screen.getByRole("button", { name: /添加「claude sonnet \*」/ }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "模型名不能包含空格或控制字符。",
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("D4: preserves last-known-good models with stale indicator on refetch error for same group, and clears immediately on group switch", async () => {
    keyEditApi.groupModels
      .mockResolvedValueOnce(["gpt-6.3-astra", "claude-sonnet-4-6"])
      .mockRejectedValueOnce(new Error("upstream timeout"))
      .mockRejectedValueOnce(new Error("group 9 unreachable"));
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <AllowedModelsPicker groupIds={[3]} value={[]} onChange={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("gpt-6.3-astra")).toBeInTheDocument();

    // Refetch on the SAME group fails -> preserves last-known-good models with explicit stale marker
    await client.refetchQueries({
      queryKey: ["luchikey-relay", "group-models", [3]],
    });
    const staleBanner = await screen.findByTestId(
      "lk-allowed-models-fetch-error",
    );
    expect(staleBanner).toHaveAttribute("data-stale", "true");
    expect(screen.getByText("gpt-6.3-astra")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();

    // Switching permission/group scope ([3] -> [9]) immediately clears old group's stale models
    rerender(
      <QueryClientProvider client={client}>
        <AllowedModelsPicker groupIds={[9]} value={[]} onChange={vi.fn()} />
      </QueryClientProvider>,
    );
    await screen.findByTestId("lk-allowed-models-fetch-error");
    expect(screen.queryByText("gpt-6.3-astra")).toBeNull();
    expect(
      screen.getByTestId("lk-allowed-models-fetch-error"),
    ).not.toHaveAttribute("data-stale", "true");
    void user;
  });
});
