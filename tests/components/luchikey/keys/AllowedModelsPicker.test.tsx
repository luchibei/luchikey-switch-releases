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
});
