import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { settingsApi } from "@/lib/api/settings";
import * as frontendLogger from "@/lib/frontendLogger";
import { toast } from "@/lib/toast";
import { UseElsewhereDialog } from "@/components/luchikey/keys/UseElsewhereDialog";

const baseGroup: RelayGroup = {
  id: 1,
  name: "Claude",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
};

const baseKey: RelayApiKey = {
  id: 10,
  key: "sk-elsewhere-test-1234",
  name: "测试",
  groupId: 1,
  groupIds: [1],
  status: "active",
  quota: 0,
  quotaUsed: 0,
  expiresAt: null,
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: baseGroup,
};

function renderElsewhere(
  apiKey: RelayApiKey & { allowedModels?: readonly string[] | null },
  groups: RelayGroup[] = [baseGroup],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <UseElsewhereDialog apiKey={apiKey} groups={groups} onClose={() => {}} />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("ElsewhereSnippets", () => {
  it("switches client tabs with the arrow keys", async () => {
    const user = userEvent.setup();
    renderElsewhere(baseKey);
    const tablist = screen.getByRole("tablist");
    const first = within(tablist).getByRole("tab", { name: "Claude Code" });
    const panel = screen.getByRole("tabpanel");
    expect(first).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("aria-labelledby", first.id);
    first.focus();
    await user.keyboard("{ArrowRight}");
    expect(
      within(tablist).getByRole("tab", { name: "OpenCode" }),
    ).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{End}");
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs[tabs.length - 1]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Home}");
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  });

  it("shows a masked key and copies the full key", () => {
    renderElsewhere(baseKey);
    expect(screen.getByTestId("lk-key-elsewhere-key")).toHaveTextContent(
      "sk-els…1234",
    );
  });

  it("shows the typesafe and no-group notes instead of snippets", () => {
    const typesafeGroup: RelayGroup = {
      ...baseGroup,
      id: 2,
      platform: "typesafe",
    };
    const { rerender } = renderElsewhere(
      { ...baseKey, groupId: 2, groupIds: [2], group: typesafeGroup },
      [typesafeGroup],
    );
    expect(screen.getByText(/SystemOne 接口/)).toBeInTheDocument();

    rerender(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <UseElsewhereDialog
          apiKey={{ ...baseKey, groupId: null, groupIds: [], group: null }}
          groups={[]}
          onClose={() => {}}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/还没有分组/)).toBeInTheDocument();
  });

  it("provides a dedicated Windsurf setup guide", async () => {
    const user = userEvent.setup();
    renderElsewhere(baseKey);
    const tab = screen.getByRole("tab", { name: "Windsurf" });
    await user.click(tab);
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByText("Windsurf → Settings → Custom Provider"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("lk-key-snippet")).toHaveTextContent("Base URL:");
    expect(screen.getByText(/Cascade 自定义模型/)).toBeInTheDocument();
  });

  it("maps base URLs through active mirror effectiveOrigin and scopes Codex fallback notice to OpenAI platform", async () => {
    const user = userEvent.setup();
    const openaiGroup: RelayGroup = {
      ...baseGroup,
      id: 2,
      name: "OpenAI",
      platform: "openai",
      allowImageGeneration: false,
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(["luchikey-relay", "status"], {
      signedIn: true,
      effectiveOrigin: "https://sub2api.luchikey.cn",
    });
    client.setQueryData(["luchikey-relay", "public-settings"], {
      apiBaseUrl: "https://sub2api.luchikey.com",
      codexImageFallbackEnabled: true,
      codexImageFallbackGroupName: "生图专用组",
      codexImageFallbackPrice: 0.04,
    });
    render(
      <QueryClientProvider client={client}>
        <UseElsewhereDialog
          apiKey={{
            ...baseKey,
            groupId: 2,
            groupIds: [2, 1],
            group: openaiGroup,
          }}
          groups={[openaiGroup, baseGroup]}
          onClose={() => {}}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-key-elsewhere-dialog");
    expect(dialog).toHaveTextContent("https://sub2api.luchikey.cn/v1");
    expect(dialog).not.toHaveTextContent("https://sub2api.luchikey.com");
    expect(
      within(dialog).getByText(/跨分组生图：生图专用组/),
    ).toBeInTheDocument();

    // Switching platform tab to Anthropic hides the Codex fallback hint
    await user.click(within(dialog).getByRole("button", { name: "Anthropic" }));
    expect(within(dialog).queryByText(/跨分组生图：生图专用组/)).toBeNull();
  });

  it("gates OpenAI Codex image snippets via allowedModelsPermitCodexImage without Gemini/Grok cross-talk", async () => {
    const openaiImgGroup: RelayGroup = {
      ...baseGroup,
      id: 3,
      name: "OpenAI-Image",
      platform: "openai",
      allowImageGeneration: true,
    };

    const allowedOut = renderElsewhere(
      {
        ...baseKey,
        groupId: 3,
        groupIds: [3],
        group: openaiImgGroup,
        allowedModels: ["gpt-6.2-sol", "gpt-image-2.5-flare"],
      },
      [openaiImgGroup],
    );
    const allowedDialog = await screen.findByTestId("lk-key-elsewhere-dialog");
    expect(
      within(allowedDialog).getByRole("tab", { name: "生图 API" }),
    ).toBeInTheDocument();
    expect(
      within(allowedDialog).getAllByTestId("lk-key-snippet")[0],
    ).toHaveTextContent("image_generation = true");
    allowedOut.unmount();

    renderElsewhere(
      {
        ...baseKey,
        groupId: 3,
        groupIds: [3],
        group: openaiImgGroup,
        allowedModels: ["gpt-6.2-sol", "gemini-3.1-flash-image"],
      },
      [openaiImgGroup],
    );
    const blockedDialog = await screen.findByTestId("lk-key-elsewhere-dialog");
    expect(
      within(blockedDialog).queryByRole("tab", { name: "生图 API" }),
    ).toBeNull();
    expect(
      within(blockedDialog).getAllByTestId("lk-key-snippet")[0],
    ).not.toHaveTextContent("image_generation = true");
  });

  it("uses a group ariaLabel for Codex catalog mode and toasts when typesafe docs fail to open", async () => {
    const user = userEvent.setup();
    const openaiGroup: RelayGroup = {
      ...baseGroup,
      id: 4,
      name: "OpenAI",
      platform: "openai",
    };
    const first = renderElsewhere(
      { ...baseKey, groupId: 4, groupIds: [4], group: openaiGroup },
      [openaiGroup],
    );
    expect(
      screen.getByRole("group", { name: "Codex 模型目录来源" }),
    ).toBeInTheDocument();
    first.unmount();

    const openSpy = vi
      .spyOn(settingsApi, "openExternal")
      .mockRejectedValueOnce(new Error("boom"));
    const toastSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    const logSpy = vi
      .spyOn(frontendLogger, "reportFrontendError")
      .mockImplementation(() => {});
    const typesafeGroup: RelayGroup = {
      ...baseGroup,
      id: 5,
      platform: "typesafe",
    };
    renderElsewhere(
      { ...baseKey, groupId: 5, groupIds: [5], group: typesafeGroup },
      [typesafeGroup],
    );
    await user.click(screen.getByRole("button", { name: /文档/ }));
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      "ElsewhereSnippets.openDocs",
      expect.any(Error),
    );
    expect(toastSpy).toHaveBeenCalledWith("无法打开文档链接，请稍后重试");
    openSpy.mockRestore();
    toastSpy.mockRestore();
    logSpy.mockRestore();
  });
});
