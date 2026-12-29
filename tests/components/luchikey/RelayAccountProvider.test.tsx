import { memo } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import i18n from "i18next";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  logout: vi.fn(),
  dashboard: vi.fn(),
}));
const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  relayConsoleApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import {
  RelayAccountProvider,
  useOptionalRelayAccount,
  useOptionalRelayAccountActions,
  useRelayAccount,
  useRelayAccountActions,
  useRelayErrorReporter,
  useRelayTransientState,
  type RelayAccountActionsValue,
  type RelayAccountContextValue,
  type RelayAccountTransientValue,
} from "@/components/luchikey/account/RelayAccountProvider";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import {
  openLotteryPage,
  takeLotteryIntent,
} from "@/components/luchikey/lottery/lotteryIntent";
import { lotteryQueryKeys } from "@/components/luchikey/lottery/lotteryQueries";
import { savePendingDrawBatch } from "@/lib/luchikey/lotteryDrawStore";
import {
  markShopVisit,
  takeShopReturn,
} from "@/components/luchikey/wallet/shopReturn";

const account = (id: number, email: string) => ({
  signedIn: true,
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: { id, email, username: "" },
});
const signedOut = { ...account(0, ""), signedIn: false, user: null };

let context: RelayAccountContextValue;
let transient: RelayAccountTransientValue;
function Probe() {
  context = useRelayAccount();
  transient = useRelayTransientState();
  return (
    <div data-testid="state">
      {context.signedIn ? context.status?.user?.email : "signed-out"}
      {context.sessionExpired ? " expired" : ""}
    </div>
  );
}

function renderProvider() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RelayAccountProvider>
        <Probe />
      </RelayAccountProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.status.mockReset().mockResolvedValue(account(1, "a@x.io"));
  relayAccountApi.logout.mockReset().mockResolvedValue({
    serverSignedOut: true,
  });
  relayConsoleApi.clearData.mockReset().mockResolvedValue(undefined);
});

describe("RelayAccountProvider", () => {
  it("drops the previous account's data when another account signs in", async () => {
    const queryClient = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );
    queryClient.setQueryData(relayQueryKeys.keys, [{ id: 1, key: "sk-a" }]);
    queryClient.setQueryData(relayQueryKeys.dashboard, {
      availableBalance: 9,
    });

    act(() => context.completeLogin(account(2, "b@x.io")));

    expect(screen.getByTestId("state")).toHaveTextContent("b@x.io");
    expect(queryClient.getQueryData(relayQueryKeys.keys)).toBeUndefined();
    expect(queryClient.getQueryData(relayQueryKeys.dashboard)).toBeUndefined();
    // 控制台窗口里的网页登录是另一份：一起清掉，免得充值充到别的账号
    await waitFor(() => expect(relayConsoleApi.clearData).toHaveBeenCalled());
  });

  it("returns to signed out when an action reports an expired session", async () => {
    const queryClient = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );
    queryClient.setQueryData(relayQueryKeys.keys, [{ id: 1, key: "sk-a" }]);
    relayAccountApi.status.mockResolvedValue(signedOut);

    act(() =>
      context.reportError({
        kind: "sessionExpired",
        reason: "REFRESH_TOKEN_REUSED",
        status: 401,
        message: "refresh token reused",
      }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent(
        "signed-out expired",
      ),
    );
    expect(queryClient.getQueryData(relayQueryKeys.keys)).toBeUndefined();
    expect(context.sessionError?.reason).toBe("REFRESH_TOKEN_REUSED");
  });

  it("ignores ordinary errors from actions", async () => {
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );
    act(() => context.reportError({ kind: "conflict", message: "used" }));
    expect(screen.getByTestId("state")).toHaveTextContent("a@x.io");
    expect(relayAccountApi.status).toHaveBeenCalledTimes(1);
  });

  it("signs out: gateway session, console login and cached data", async () => {
    const queryClient = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );
    queryClient.setQueryData(relayQueryKeys.keys, [{ id: 1, key: "sk-a" }]);
    relayAccountApi.status.mockResolvedValue(signedOut);

    await act(() => context.signOut());

    expect(relayAccountApi.logout).toHaveBeenCalledTimes(1);
    expect(relayConsoleApi.clearData).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(relayQueryKeys.keys)).toBeUndefined();
    expect(screen.getByTestId("state")).toHaveTextContent("signed-out");
    expect(context.sessionExpired).toBe(false);
  });

  it("ends a session the gateway already revoked: login screen with a notice, no 'expired' banner", async () => {
    const queryClient = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );
    queryClient.setQueryData(relayQueryKeys.profile, { id: 1 });
    // 后端已经忘掉了会话：再查状态就是未登录
    relayAccountApi.status.mockResolvedValue(signedOut);

    await act(() =>
      context.endSession({ kind: "passwordChanged", email: "a@x.io" }),
    );

    // 网关那边已经作废了，不再去调退出登录
    expect(relayAccountApi.logout).not.toHaveBeenCalled();
    expect(relayConsoleApi.clearData).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(relayQueryKeys.profile)).toBeUndefined();
    expect(screen.getByTestId("state")).toHaveTextContent("signed-out");
    expect(context.sessionExpired).toBe(false);
    expect(transient.loginOpen).toBe(true);
    expect(transient.loginNotice).toEqual({
      kind: "passwordChanged",
      email: "a@x.io",
    });

    // 重新登录后说明就不要了
    act(() => context.completeLogin(account(1, "a@x.io")));
    expect(transient.loginNotice).toBeNull();
  });

  it("clears the notice when the user skips signing in", async () => {
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );
    act(() =>
      context.showLoginNotice({ kind: "passwordReset", email: "a@x.io" }),
    );
    expect(transient.loginNotice?.kind).toBe("passwordReset");
    act(() => context.skipLogin());
    expect(transient.loginNotice).toBeNull();
  });

  it("tracks recoverable gateway network errors and clears them on dismiss or success", async () => {
    relayAccountApi.dashboard.mockRejectedValue({
      kind: "network",
      message: "offline",
    });
    const queryClient = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );

    await queryClient
      .fetchQuery({
        queryKey: relayQueryKeys.dashboard,
        queryFn: () => relayAccountApi.dashboard(),
      })
      .catch(() => {});

    await waitFor(() => expect(transient.gatewayError).not.toBeNull());

    act(() => context.dismissGatewayError());
    expect(transient.gatewayError).toBeNull();

    await queryClient
      .fetchQuery({
        queryKey: relayQueryKeys.dashboard,
        queryFn: () => relayAccountApi.dashboard(),
      })
      .catch(() => {});
    await waitFor(() => expect(transient.gatewayError).not.toBeNull());

    relayAccountApi.dashboard.mockResolvedValue({ availableBalance: 10 });
    act(() => context.retryGateway());
    await waitFor(() => expect(transient.gatewayError).toBeNull());
  });

  it("treats timeout errors as gatewayError and ignores local-only query successes", async () => {
    relayAccountApi.dashboard.mockRejectedValue({
      kind: "timeout",
      message: "request timed out",
    });

    const queryClient = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );

    await queryClient
      .fetchQuery({
        queryKey: relayQueryKeys.dashboard,
        queryFn: () => relayAccountApi.dashboard(),
      })
      .catch(() => {});

    await waitFor(() => expect(transient.gatewayError).not.toBeNull());

    await queryClient.fetchQuery({
      queryKey: ["mcp", "all"],
      queryFn: async () => [],
    });
    expect(transient.gatewayError).not.toBeNull();
  });

  it("clears account storage and signed-in status synchronously on signOut before status refetch resolves", async () => {
    const queryClient = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );
    localStorage.setItem("luchikey-usage-filters", '{"app":"claude"}');
    queryClient.setQueryData(relayQueryKeys.keys, [{ id: 1, key: "sk-a" }]);

    let resolveStatus!: (val: typeof signedOut) => void;
    relayAccountApi.status.mockImplementationOnce(
      () =>
        new Promise<typeof signedOut>((resolve) => {
          resolveStatus = resolve;
        }),
    );

    let signOutPromise!: Promise<void>;
    await act(async () => {
      signOutPromise = context.signOut();
      await Promise.resolve();
    });

    // 状态重拉还没返回时，本地账号缓存与登录态已同步清空
    expect(localStorage.getItem("luchikey-usage-filters")).toBeNull();
    expect(queryClient.getQueryData(relayQueryKeys.keys)).toBeUndefined();
    expect(screen.getByTestId("state")).toHaveTextContent("signed-out");

    await act(async () => {
      resolveStatus(signedOut);
      await signOutPromise;
    });
  });
});

describe("RelayAccountProvider and the lucky draw", () => {
  const KEY = "11111111-1111-4111-8111-111111111111";

  it("clears a pending lottery jump on account switch but keeps pending draw keys", async () => {
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );
    openLotteryPage(3);
    savePendingDrawBatch(1, 3, [KEY]);

    act(() => context.completeLogin(account(2, "b@x.io")));

    expect(takeLotteryIntent()).toBeUndefined();
    // 待确认的抽奖键按账号分开记：换回原账号还能查询
    expect(
      JSON.parse(
        localStorage.getItem("luchikey-lottery-pending-draws") ?? "[]",
      ),
    ).toHaveLength(1);
  });

  it("refreshes the lottery when a recharge arrives", async () => {
    const queryClient = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("state")).toHaveTextContent("a@x.io"),
    );
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    queryClient.setQueryData(relayQueryKeys.dashboard, { availableBalance: 5 });
    relayAccountApi.dashboard.mockReset().mockResolvedValue({
      availableBalance: 15,
    });

    act(() => context.watchRecharge());
    act(() => focusManager.setFocused(true));

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: lotteryQueryKeys.all,
      }),
    );
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.redeemHistory,
    });
    act(() => focusManager.setFocused(undefined));
  });

  it("clears luchikey.hub.recent on signOut and refreshes status and channelStatus on online", async () => {
    localStorage.setItem("luchikey.hub.recent", JSON.stringify(["lkKeys"]));
    const queryClient = renderProvider();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    await waitFor(() => expect(context.signedIn).toBe(true));
    await act(async () => {
      await context.signOut();
    });
    expect(localStorage.getItem("luchikey.hub.recent")).toBeNull();

    invalidate.mockClear();
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.status,
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.channelStatus,
    });
  });

  it("guards queued dropAccountData against re-login race", async () => {
    const queryClient = renderProvider();
    await waitFor(() => expect(context.signedIn).toBe(true));

    act(() => {
      context.reportError({ kind: "sessionExpired", message: "expired" });
      context.completeLogin(account(99, "new@example.com"));
      queryClient.setQueryData(relayQueryKeys.dashboard, {
        availableBalance: 42,
      });
    });

    await Promise.resolve();
    expect(queryClient.getQueryData(relayQueryKeys.dashboard)).toEqual({
      availableBalance: 42,
    });
  });

  it("closes login temporarily via closeLogin without persisting luchikey-login-skipped", async () => {
    relayAccountApi.status.mockResolvedValueOnce(signedOut);
    renderProvider();
    await waitFor(() => expect(transient.loginOpen).toBe(true));

    act(() => context.closeLogin());

    expect(transient.loginOpen).toBe(false);
    expect(context.loginTemporarilyClosed).toBe(true);
    expect(localStorage.getItem("luchikey-login-skipped")).toBeNull();
  });

  it("clears shopReturn sessionStorage and keyListPrefs/pricePrefs on signOut", async () => {
    renderProvider();
    await waitFor(() => expect(context.signedIn).toBe(true));
    markShopVisit(Date.now());
    localStorage.setItem("luchikey.keys.listPrefs.v1", '{"density":"dense"}');
    localStorage.setItem("luchikey.prices.filters.v1", '{"platform":"openai"}');
    localStorage.setItem("luchikey.prices.currency.v1", "CNY");

    await act(async () => {
      await context.signOut();
    });

    expect(takeShopReturn(Date.now())).toBe(false);
    expect(sessionStorage.getItem("luchikey-shop-visit")).toBeNull();
    expect(localStorage.getItem("luchikey.keys.listPrefs.v1")).toBeNull();
    expect(localStorage.getItem("luchikey.prices.filters.v1")).toBeNull();
    expect(localStorage.getItem("luchikey.prices.currency.v1")).toBeNull();
  });
});

describe("B1 RelayAccountProvider state/actions context split", () => {
  it("does not re-render pure action/error-reporter consumers when volatile state changes", async () => {
    let actionsRenders = 0;
    let optionalActionsRenders = 0;
    let reporterRenders = 0;
    let stateRenders = 0;
    let transientRenders = 0;
    const seenActions: RelayAccountActionsValue[] = [];
    const seenReporters: Array<(error: unknown) => void> = [];

    const ActionsOnly = memo(function ActionsOnly() {
      actionsRenders += 1;
      const actions = useRelayAccountActions();
      seenActions.push(actions);
      return <span data-testid="actions-only">ok</span>;
    });

    const OptionalActionsOnly = memo(function OptionalActionsOnly() {
      optionalActionsRenders += 1;
      const actions = useOptionalRelayAccountActions();
      return (
        <span data-testid="opt-actions-only">{actions ? "yes" : "no"}</span>
      );
    });

    const ReporterOnly = memo(function ReporterOnly() {
      reporterRenders += 1;
      const reportError = useRelayErrorReporter();
      seenReporters.push(reportError);
      return <span data-testid="reporter-only">ok</span>;
    });

    const StateOnly = memo(function StateOnly() {
      stateRenders += 1;
      context = useRelayAccount();
      return (
        <div data-testid="split-state">
          {context.signedIn ? context.status?.user?.email : "signed-out"}
        </div>
      );
    });

    const TransientOnly = memo(function TransientOnly() {
      transientRenders += 1;
      transient = useRelayTransientState();
      return (
        <div data-testid="split-transient">
          {transient.loginOpen ? "open" : "closed"}|
          {transient.gatewayError ?? "no-gw-err"}|
          {transient.loginNotice?.kind ?? "no-notice"}
        </div>
      );
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    relayAccountApi.dashboard.mockRejectedValueOnce({
      kind: "network",
      message: "offline",
    });

    render(
      <QueryClientProvider client={queryClient}>
        <RelayAccountProvider>
          <StateOnly />
          <TransientOnly />
          <ActionsOnly />
          <OptionalActionsOnly />
          <ReporterOnly />
        </RelayAccountProvider>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("split-state")).toHaveTextContent("a@x.io"),
    );

    const stateRendersBeforeTransient = stateRenders;
    const transientRendersBeforeMutations = transientRenders;
    expect(actionsRenders).toBe(1);
    expect(optionalActionsRenders).toBe(1);
    expect(reporterRenders).toBe(1);

    // 触发瞬态更新（gatewayError / dismissGatewayError / loginNotice）：仅 TransientOnly 重渲染，主 StateOnly 零重渲染
    await queryClient
      .fetchQuery({
        queryKey: relayQueryKeys.dashboard,
        queryFn: () => relayAccountApi.dashboard(),
      })
      .catch(() => {});
    await waitFor(() => expect(transient.gatewayError).not.toBeNull());

    act(() => context.dismissGatewayError());
    act(() =>
      context.showLoginNotice({ kind: "passwordReset", email: "a@x.io" }),
    );
    expect(transientRenders).toBeGreaterThan(transientRendersBeforeMutations);
    expect(stateRenders).toBe(stateRendersBeforeTransient);

    // 继续触发 openLogin/closeLogin/sessionExpired/completeLogin
    act(() => context.openLogin());
    act(() => context.closeLogin());

    relayAccountApi.status.mockResolvedValue(signedOut);
    act(() =>
      seenReporters[0]({
        kind: "sessionExpired",
        reason: "TOKEN_EXPIRED",
        status: 401,
        message: "expired",
      }),
    );
    await waitFor(() => expect(context.sessionExpired).toBe(true));

    act(() => context.completeLogin(account(2, "b@x.io")));
    expect(screen.getByTestId("split-state")).toHaveTextContent("b@x.io");

    // 易变状态消费者发生了多次更新，但纯 action / reportError 消费者 0 次额外重渲染
    expect(stateRenders).toBeGreaterThan(stateRendersBeforeTransient);
    expect(actionsRenders).toBe(1);
    expect(optionalActionsRenders).toBe(1);
    expect(reporterRenders).toBe(1);
    expect(seenActions).toHaveLength(1);
    expect(seenReporters).toHaveLength(1);
  });

  it("handles outside-provider calls safely for optional hooks and useRelayTransientState, and throws for required hooks", () => {
    let optionalAccount: RelayAccountContextValue | null | undefined;
    let optionalActions: RelayAccountActionsValue | null | undefined;
    let outsideTransient: RelayAccountTransientValue | undefined;
    let reporter: ((error: unknown) => void) | undefined;

    function OutsideOptional() {
      optionalAccount = useOptionalRelayAccount();
      optionalActions = useOptionalRelayAccountActions();
      outsideTransient = useRelayTransientState();
      reporter = useRelayErrorReporter();
      return null;
    }

    render(<OutsideOptional />);
    expect(optionalAccount).toBeNull();
    expect(optionalActions).toBeNull();
    expect(outsideTransient).toEqual({
      loginOpen: false,
      loginNotice: null,
      gatewayError: null,
    });
    expect(typeof reporter).toBe("function");
    expect(() => reporter?.(new Error("ignored"))).not.toThrow();

    function OutsideRequired() {
      useRelayAccountActions();
      return null;
    }

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => render(<OutsideRequired />)).toThrow(
        "useRelayAccountActions must be used inside RelayAccountProvider",
      );
    } finally {
      errSpy.mockRestore();
    }
  });
});
