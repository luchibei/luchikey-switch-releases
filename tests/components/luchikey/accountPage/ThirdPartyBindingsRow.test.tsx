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
  start: vi.fn(),
  unbind: vi.fn(),
}));
const openExternal = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  identityBindingApi,
}));
vi.mock("@/lib/api/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/settings")>();
  return { ...actual, settingsApi: { ...actual.settingsApi, openExternal } };
});
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ reportError: vi.fn() }),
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
    dingtalk: false,
  },
  ...overrides,
});

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  identityBindingApi.start.mockReset();
  identityBindingApi.unbind.mockReset();
  openExternal.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("ThirdPartyBindingsRow", () => {
  it("starts OAuth binding in browser and unbinds with confirmation", async () => {
    const user = userEvent.setup();
    identityBindingApi.start.mockResolvedValue({
      authUrl: "https://sub2api.luchikey.com/oauth/google/bind?state=abc",
    });
    identityBindingApi.unbind.mockResolvedValue(undefined);

    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.publicSettings, {
      googleOAuthEnabled: true,
      githubOAuthEnabled: true,
      otherOAuthProviders: ["linuxdo"],
      oidcProviderName: "OIDC",
    });
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    render(
      <QueryClientProvider client={client}>
        <ThirdPartyBindingsRow profile={makeProfile()} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Google")).toBeInTheDocument();
    expect(screen.getByText("GitHub")).toBeInTheDocument();
    expect(screen.getByText("LinuxDo")).toBeInTheDocument();

    const bindButtons = screen.getAllByRole("button", { name: "绑定" });
    await user.click(bindButtons[0]);
    await waitFor(() =>
      expect(identityBindingApi.start).toHaveBeenCalledWith("google"),
    );
    expect(openExternal).toHaveBeenCalledWith(
      "https://sub2api.luchikey.com/oauth/google/bind?state=abc",
    );

    await user.click(screen.getByRole("button", { name: "解绑" }));
    await user.click(await screen.findByRole("button", { name: "确认解绑" }));
    await waitFor(() =>
      expect(identityBindingApi.unbind).toHaveBeenCalledWith("github"),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.profile,
    });
  });

  it("hides when no OAuth providers are enabled or bound", () => {
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.publicSettings, {
      googleOAuthEnabled: false,
      githubOAuthEnabled: false,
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
              dingtalk: false,
            },
          })}
        />
      </QueryClientProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
