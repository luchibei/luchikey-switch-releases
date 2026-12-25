import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import type { Profile } from "@/lib/api/relayProfile";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const identityBindingApi = vi.hoisted(() => ({
  unbind: vi.fn(),
}));
const openRelayConsole = vi.hoisted(() => vi.fn());
const endSession = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  identityBindingApi,
}));
vi.mock("@/lib/luchikey/console", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/luchikey/console")>()),
  openRelayConsole,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    status: {
      signedIn: true,
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
    reportError,
    endSession,
  }),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { ThirdPartyBindingsRow } from "@/components/luchikey/accountPage/ThirdPartyBindingsRow";

const makeProfile = (overrides: Partial<Profile> = {}): Profile => ({
  id: 1,
  email: "user@example.com",
  username: "tester",
  role: "user",
  status: "active",
  balance: 10,
  concurrency: 5,
  createdAt: "2026-01-01T00:00:00Z",
  avatarUrl: null,
  balanceNotify: {
    enabled: true,
    thresholdType: "fixed",
    threshold: null,
    extraEmails: [],
  },
  totalRecharged: 20,
  emailBound: true,
  thirdParty: {
    google: false,
    github: true,
    linuxdo: false,
    oidc: false,
    wechat: false,
    qq: false,
    dingtalk: false,
  },
  ...overrides,
});

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  identityBindingApi.unbind.mockReset();
  openRelayConsole.mockReset().mockResolvedValue("app");
  endSession.mockReset().mockResolvedValue(undefined);
  reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("ThirdPartyBindingsRow", () => {
  it("lists only supported bindable providers (+ legacy bound), opens console profile to bind, and ends session cleanly on unbind", async () => {
    const user = userEvent.setup();
    identityBindingApi.unbind.mockResolvedValue({ signedOut: true });

    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.publicSettings, {
      googleOAuthEnabled: true,
      githubOAuthEnabled: true,
      qqOAuthEnabled: true,
      otherOAuthProviders: ["linuxdo"],
      oidcProviderName: "OIDC",
    });
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    render(
      <QueryClientProvider client={client}>
        <ThirdPartyBindingsRow profile={makeProfile()} />
      </QueryClientProvider>,
    );

    // Unsupported unbound google must NOT be offered as bindable
    expect(screen.queryByText("Google")).toBeNull();
    // Already-bound legacy github remains visible for unbind
    expect(screen.getByText("GitHub")).toBeInTheDocument();
    // Supported bindable providers LinuxDo & QQ are shown
    expect(screen.getByText("LinuxDo")).toBeInTheDocument();
    expect(screen.getByText("QQ")).toBeInTheDocument();

    const bindButtons = screen.getAllByRole("button", { name: "绑定" });
    expect(bindButtons).toHaveLength(2);
    await user.click(bindButtons[0]);
    await waitFor(() =>
      expect(openRelayConsole).toHaveBeenCalledWith(
        "profile",
        expect.any(String),
        "https://sub2api.luchikey.com",
      ),
    );

    await user.click(screen.getByRole("button", { name: "解绑" }));
    // Confirmation warns about revoking active sessions across all devices
    expect(await screen.findByText(/当前会话都将退出/)).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "确认解绑" }));
    await waitFor(() =>
      expect(identityBindingApi.unbind).toHaveBeenCalledWith("github"),
    );
    await waitFor(() =>
      expect(endSession).toHaveBeenCalledWith({
        kind: "signedOutEverywhere",
        email: "user@example.com",
      }),
    );
    // Must NOT call invalidateQueries(profile) with a revoked token
    expect(invalidateSpy).not.toHaveBeenCalledWith({
      queryKey: relayQueryKeys.profile,
    });
  });

  it("hides when no bindable providers are enabled and none are bound", () => {
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.publicSettings, {
      googleOAuthEnabled: true,
      githubOAuthEnabled: true,
      qqOAuthEnabled: false,
      otherOAuthProviders: [],
      oidcProviderName: "OIDC",
    });
    const { container } = render(
      <QueryClientProvider client={client}>
        <ThirdPartyBindingsRow
          profile={makeProfile({
            thirdParty: {
              google: false,
              github: false,
              linuxdo: false,
              oidc: false,
              wechat: false,
              qq: false,
              dingtalk: false,
            },
          })}
        />
      </QueryClientProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps unbind ConfirmDialog open and pending until mutation settles (UX-07)", async () => {
    const user = userEvent.setup();
    let resolveUnbind!: (value: { signedOut: boolean }) => void;
    identityBindingApi.unbind.mockImplementationOnce(
      () =>
        new Promise<{ signedOut: boolean }>((resolve) => {
          resolveUnbind = resolve;
        }),
    );
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.publicSettings, {
      googleOAuthEnabled: true,
      githubOAuthEnabled: true,
      qqOAuthEnabled: false,
      otherOAuthProviders: [],
      oidcProviderName: "OIDC",
    });

    render(
      <QueryClientProvider client={client}>
        <ThirdPartyBindingsRow profile={makeProfile()} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "解绑" }));
    const confirmBtn = await screen.findByRole("button", { name: "确认解绑" });
    const cancelBtn = screen.getByRole("button", { name: "common.cancel" });
    await user.click(confirmBtn);

    // Dialog MUST stay open and buttons MUST be disabled while unbind is in-flight
    await waitFor(() =>
      expect(identityBindingApi.unbind).toHaveBeenCalledWith("github"),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(confirmBtn).toBeDisabled();
    expect(cancelBtn).toBeDisabled();

    resolveUnbind({ signedOut: true });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "确认解绑" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("invalidates profile instead of ending session when unbind returns signedOut: false", async () => {
    const user = userEvent.setup();
    identityBindingApi.unbind.mockResolvedValue({ signedOut: false });
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.publicSettings, {
      googleOAuthEnabled: true,
      githubOAuthEnabled: true,
      qqOAuthEnabled: false,
      otherOAuthProviders: [],
      oidcProviderName: "OIDC",
    });
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    render(
      <QueryClientProvider client={client}>
        <ThirdPartyBindingsRow profile={makeProfile()} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "解绑" }));
    await user.click(await screen.findByRole("button", { name: "确认解绑" }));
    await waitFor(() =>
      expect(identityBindingApi.unbind).toHaveBeenCalledWith("github"),
    );
    expect(endSession).not.toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.profile,
    });
  });
});
