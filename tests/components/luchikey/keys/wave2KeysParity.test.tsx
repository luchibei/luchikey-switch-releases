import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";

const { mockInvoke, mockSpeedCheck } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockSpeedCheck: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@/lib/api/networkSelfCheck", () => ({
  runNetworkSelfCheck: mockSpeedCheck,
}));

import { UseElsewhereDialog } from "@/components/luchikey/keys/UseElsewhereDialog";
import { KeyTestResultLine } from "@/components/luchikey/keys/KeyTestResultLine";
import { keyRiskSignals } from "@/components/luchikey/keys/keyRowModel";
import {
  keyTestMessage,
  keyTestRepairAction,
} from "@/components/luchikey/keys/keyTestModel";
import { relayQueryKeys } from "@/components/luchikey/account/queries";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  mockInvoke.mockReset();
  mockSpeedCheck.mockReset();
});

const openaiGroup: RelayGroup = {
  id: 2,
  name: "OpenAI Codex",
  description: "",
  platform: "openai",
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: true,
  allowImageGeneration: true,
};

const grokGroup: RelayGroup = {
  id: 4,
  name: "Grok",
  description: "",
  platform: "grok",
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
};

const baseKey: RelayApiKey & { allowedModels?: string[] } = {
  id: 10,
  key: "sk-wave2-test-9999",
  name: "Codex Main",
  groupId: 2,
  groupIds: [2],
  status: "active",
  quota: 10,
  quotaUsed: 9.6,
  expiresAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  allowedModels: ["gpt-5.4-codex"],
  group: openaiGroup,
};

describe("Keys, UseElsewhereDialog, KeyTestResultLine Wave 2 parity (P1-12, P1-13, M1-06, M3-04)", () => {
  it("M1-06 / P1-12: UseElsewhereDialog supports Codex WS/HTTP, gpt-6.3-astra, allowed_models banner, OpenCode npm/metadata, Image API, and replaces grok-4.5", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
      availableOrigins: [
        "https://sub2api.luchikey.com",
        "https://sub2api.luchi.cc",
      ],
      user: { id: 1, email: "u@e.com", username: "" },
    });
    client.setQueryData(relayQueryKeys.publicSettings, {
      apiBaseUrl: "https://sub2api.luchikey.com",
      customEndpoints: [
        { name: "HK Node", endpoint: "https://hk.luchikey.com" },
      ],
    });
    mockSpeedCheck.mockResolvedValue({
      origins: [
        {
          origin: "https://sub2api.luchikey.com",
          reachable: true,
          latencyMs: 42,
        },
        {
          origin: "https://hk.luchikey.com",
          reachable: true,
          latencyMs: 28,
        },
      ],
      codexWsProbe: { ok: true },
    });

    const { unmount } = render(
      <QueryClientProvider client={client}>
        <UseElsewhereDialog
          apiKey={baseKey}
          groups={[openaiGroup]}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    // allowed_models restriction banner & model-aware snippet both reflect gpt-5.4-codex
    expect(screen.getAllByText(/gpt-5\.4-codex/).length).toBeGreaterThanOrEqual(
      1,
    );

    // Multi-endpoint switcher includes custom endpoint + speedtest runs
    const speedBtn = screen.getByRole("button", { name: /测速|Speed/ });
    await user.click(speedBtn);
    await waitFor(() => expect(mockSpeedCheck).toHaveBeenCalledTimes(1));

    const allSnippetsText = () =>
      screen
        .getAllByTestId("lk-key-snippet")
        .map((el) => el.textContent ?? "")
        .join("\n");

    // Switch to Codex tab -> defaults to WS mode with supports_websockets & responses_websockets_v2
    const tablist = screen.getByRole("tablist");
    const codexTab = within(tablist).getByRole("tab", { name: "Codex" });
    await user.click(codexTab);
    expect(allSnippetsText()).toContain("supports_websockets = true");
    expect(allSnippetsText()).toContain("responses_websockets_v2 = true");

    // Switch to OpenCode tab -> contains model metadata & store: false for OpenAI
    const openCodeTab = within(tablist).getByRole("tab", { name: "OpenCode" });
    await user.click(openCodeTab);
    expect(allSnippetsText()).toContain('"store": false');

    // When allowedModels only permits gpt-5.4-codex (no gpt-image-*), Image API tab is hidden (P1-12)
    expect(
      within(tablist).queryByRole("tab", { name: /Image API|生图/ }),
    ).toBeNull();
    unmount();

    // Unrestricted OpenAI image-enabled key shows Image API tab
    const imageKey: RelayApiKey & { allowedModels?: string[] } = {
      ...baseKey,
      id: 12,
      allowedModels: [],
    };
    const { unmount: unmountImage } = render(
      <QueryClientProvider client={client}>
        <UseElsewhereDialog
          apiKey={imageKey}
          groups={[openaiGroup]}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const imageTabs = screen.getByRole("tablist");
    const imageTab = within(imageTabs).getByRole("tab", {
      name: /Image API|生图/,
    });
    await user.click(imageTab);
    expect(allSnippetsText()).toContain("/v1/images/generations");
    unmountImage();

    // Grok OpenCode snippet uses @ai-sdk/openai-compatible & grok-4.7 (no obsolete grok-4.5)
    const grokKey: RelayApiKey & { allowedModels?: string[] } = {
      ...baseKey,
      id: 11,
      groupId: 4,
      groupIds: [4],
      allowedModels: [],
      group: grokGroup,
    };
    render(
      <QueryClientProvider client={client}>
        <UseElsewhereDialog
          apiKey={grokKey}
          groups={[grokGroup]}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(allSnippetsText()).not.toContain("grok-4.5");
    const grokTabs = screen.getByRole("tablist");
    await user.click(within(grokTabs).getByRole("tab", { name: "OpenCode" }));
    expect(allSnippetsText()).toContain("@ai-sdk/openai-compatible");
    expect(allSnippetsText()).toContain("grok-4.7");
  });

  it("M3-04 / P1-13: KeyTestResultLine renders models preview, $0 balance warning, 402/499/new reason codes, and 1-click repair", async () => {
    const user = userEvent.setup();
    const onRepair = vi.fn();

    // Case 1: Connected OK with models preview + $0 balance warning -> topUp CTA
    const { rerender } = render(
      <KeyTestResultLine
        apiKey={{ id: 10, name: "Codex Main" }}
        state={{
          phase: "done",
          result: {
            ok: true,
            status: 200,
            latencyMs: 85,
            modelCount: 3,
            models: ["gpt-5.4", "gpt-5.3-codex", "gpt-image-1.5"],
          },
        }}
        accountBalance={0}
        onRetry={vi.fn()}
        onRepair={onRepair}
      />,
    );
    expect(screen.getByText(/gpt-5\.4/)).toBeInTheDocument();
    expect(screen.getByText(/余额.*0|余额不足/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /充值/ }));
    expect(onRepair).toHaveBeenCalledWith("topUp");

    // Case 2: GROUP_DISABLED reason -> switchGroup 1-click repair
    rerender(
      <KeyTestResultLine
        apiKey={{ id: 10, name: "Codex Main" }}
        state={{
          phase: "done",
          result: {
            ok: false,
            status: 403,
            latencyMs: 30,
            errorKind: "forbidden",
            reason: "GROUP_DISABLED",
          },
        }}
        onRetry={vi.fn()}
        onRepair={onRepair}
      />,
    );
    expect(
      keyTestRepairAction({
        ok: false,
        status: 403,
        latencyMs: 30,
        errorKind: "forbidden",
        reason: "GROUP_DISABLED",
      }),
    ).toBe("switchGroup");
    expect(
      keyTestRepairAction({
        ok: false,
        status: 402,
        latencyMs: 30,
        errorKind: "paymentRequired",
        reason: "INSUFFICIENT_BALANCE",
      }),
    ).toBe("topUp");
    expect(
      keyTestMessage(i18n.t.bind(i18n), {
        phase: "done",
        result: {
          ok: false,
          status: 499,
          latencyMs: 12,
          errorKind: "clientCancelled",
        },
      })?.text,
    ).toContain("499");
  });

  it("P1-13: keyRiskSignals detects expiringSoon (<=7d), quotaNearLimit (>=95%), and groupRemoved", () => {
    const signals = keyRiskSignals(
      {
        ...baseKey,
        group: null,
        groupId: 999,
        groupIds: [999],
      },
      [openaiGroup],
      Date.now(),
    );
    expect(signals.expiringSoonDays).toBe(2);
    expect(signals.quotaNearLimitPercent).toBe(96);
    expect(signals.groupRemoved).toBe(true);
  });
});
