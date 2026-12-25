import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { ShellRailContext } from "@/components/luchikey/shell/rail";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
  keys: vi.fn(),
}));
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    status: {
      signedIn: true,
      remembered: false,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "smoke@example.com", username: "" },
    },
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
}));

import { useFrozenBalance } from "@/components/luchikey/account/useFrozenBalance";
import { WalletCard } from "@/components/luchikey/shell/WalletCard";

function makeProfile(id = 1, frozenBalance = 1.2) {
  return {
    id,
    email: "smoke@example.com",
    username: "smoke",
    role: "user" as const,
    status: "active",
    balance: 100,
    frozenBalance,
    concurrency: 10,
    createdAt: "2026-01-01T00:00:00Z",
    hasPassword: true,
    oauthProviders: [],
  };
}

function renderCard({ rail = false, client = createTestQueryClient() } = {}) {
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <ShellRailContext.Provider value={rail}>
          <WalletCard onOpenWallet={vi.fn()} />
        </ShellRailContext.Provider>
      </QueryClientProvider>,
    ),
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: false,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "smoke@example.com", username: "" },
  });
  relayAccountApi.dashboard.mockReset().mockResolvedValue({
    balance: 100,
    availableBalance: 128.5,
    activeTemporaryBalance: 3.5,
    temporaryBalanceExpiresAt: "2099-11-30T12:00:00Z",
    totalApiKeys: 1,
    activeApiKeys: 1,
    todayRequests: 0,
    todayActualCost: 0,
    totalActualCost: 0,
  });
  relayAccountApi.keys.mockReset().mockResolvedValue([]);
  usageApi.publicSettings.mockReset().mockResolvedValue({});
  profileApi.get.mockReset().mockResolvedValue(makeProfile(1, 1.2));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("WalletCardFrozen", () => {
  it("shows frozen amount on card subline and aria-label", async () => {
    renderCard();
    expect(
      await screen.findByText("冻结中 $1.20，任务结束后结算"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "会员卡，可用余额 $128.50，另有 $1.20 冻结中，打开钱包",
      }),
    ).toBeInTheDocument();
  });

  it("ignores frozen balance when profile id does not match current user id", async () => {
    profileApi.get.mockResolvedValue(makeProfile(999, 5));
    renderCard();
    expect(await screen.findByText(/其中签到赠送 \$3\.50/)).toBeInTheDocument();
    expect(screen.queryByText(/冻结中/)).toBeNull();
  });

  it("includes frozen balance in rail mode aria-label", async () => {
    renderCard({ rail: true });
    expect(
      await screen.findByRole("button", {
        name: "会员卡，可用余额 $128.50，另有 $1.20 冻结中，打开钱包",
      }),
    ).toBeInTheDocument();
  });

  it("invalidates dashboard when frozen drops from >0 to 0 and polls every 30s while frozen", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      shouldAdvanceTime: true,
    });
    profileApi.get
      .mockResolvedValueOnce(makeProfile(1, 1.2))
      .mockResolvedValueOnce(makeProfile(1, 0));

    renderCard();
    await waitFor(() =>
      expect(
        screen.getByText("冻结中 $1.20，任务结束后结算"),
      ).toBeInTheDocument(),
    );
    const dashBefore = relayAccountApi.dashboard.mock.calls.length;

    // 30s 轮询后 profile 返回 frozen=0，触发 dashboard 重取
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await waitFor(() =>
      expect(relayAccountApi.dashboard.mock.calls.length).toBeGreaterThan(
        dashBefore,
      ),
    );

    // 冻结为 0 后不再每 30s 轮询 profile
    const profileCallsAtZero = profileApi.get.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(profileApi.get).toHaveBeenCalledTimes(profileCallsAtZero);
  });

  it("does not poll profile by default in useFrozenBalance (single-owner poll)", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      shouldAdvanceTime: true,
    });
    profileApi.get.mockResolvedValue(makeProfile(1, 2.5));
    const client = createTestQueryClient();
    const { result } = renderHook(() => useFrozenBalance(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });

    await waitFor(() => expect(result.current).toBe(2.5));
    const callsAfterMount = profileApi.get.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(90_000);
    });
    expect(profileApi.get).toHaveBeenCalledTimes(callsAfterMount);
  });

  it("stops polling profile when poll=true receives permanent 403 error", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      shouldAdvanceTime: true,
    });
    profileApi.get
      .mockResolvedValueOnce(makeProfile(1, 2.5))
      .mockRejectedValueOnce({
        kind: "forbidden",
        status: 403,
        message: "forbidden",
      });
    const client = createTestQueryClient();
    renderHook(() => useFrozenBalance({ poll: true }), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });

    await waitFor(() => expect(profileApi.get).toHaveBeenCalledTimes(1));
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await waitFor(() => expect(profileApi.get).toHaveBeenCalledTimes(2));

    await act(async () => {
      vi.advanceTimersByTime(90_000);
    });
    expect(profileApi.get).toHaveBeenCalledTimes(2);
  });
});
