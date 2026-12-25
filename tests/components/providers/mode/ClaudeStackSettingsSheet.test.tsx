import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProxyStack } from "@/types/proxy";

const useProxyStack = vi.hoisted(() => vi.fn());
const useSetProxyStackRoleBindings = vi.hoisted(() => vi.fn());

vi.mock("@/lib/query/proxy", () => ({
  useProxyStack,
  useSetProxyStackRoleBindings,
}));

import { ClaudeStackSettingsSheet } from "@/components/providers/mode/ClaudeStackSettingsSheet";

function renderSheet(stack: ProxyStack, onOpenChange = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(["providers", "claude"], {
    providers: {
      "luchikey-claude": { id: "luchikey-claude", name: "LuchiKey" },
    },
    currentProviderId: "luchikey-claude",
  });
  useProxyStack.mockReturnValue({ data: stack, isPending: false });
  useSetProxyStackRoleBindings.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  });

  return {
    onOpenChange,
    ...render(
      <QueryClientProvider client={client}>
        <ClaudeStackSettingsSheet open onOpenChange={onOpenChange} />
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ClaudeStackSettingsSheet", () => {
  it("shows an inline hint and CTA when a member publishes 0 models", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderSheet({
      active: true,
      members: [
        {
          providerId: "luchikey-claude",
          modelIds: [],
          route: true,
          memberModels: 0,
        },
      ],
      roleCandidates: [],
    });

    const hint = screen.getByRole("status");
    expect(hint).toHaveTextContent("LuchiKey");
    await user.click(screen.getByRole("button", { name: "前往配置模型" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("hides the empty-member hint when all members publish models", () => {
    renderSheet({
      active: true,
      members: [
        {
          providerId: "luchikey-claude",
          modelIds: ["claude-sonnet-4-6"],
          route: false,
          memberModels: 1,
        },
      ],
      roleCandidates: [
        {
          providerId: "luchikey-claude",
          providerName: "LuchiKey",
          modelId: "ccs-lk/claude-sonnet-4-6",
          name: "claude-sonnet-4-6",
          displayName: "claude-sonnet-4-6（LuchiKey）",
        },
      ],
    });

    expect(screen.queryByRole("status")).toBeNull();
  });
});
