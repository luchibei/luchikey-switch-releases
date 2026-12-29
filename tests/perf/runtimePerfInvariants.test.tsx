import { readFileSync } from "node:fs";
import path from "node:path";
import { act, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  UpdateProvider,
  useUpdate,
  useUpdateActiveConnections,
  useUpdateDownloadProgress,
} from "@/contexts/UpdateContext";
import { RelayAccountProvider } from "@/components/luchikey/account/RelayAccountProvider";
import {
  relayQueryKeys,
  useRelayDashboard,
  useRelayUsageTrend,
} from "@/components/luchikey/account/queries";
import {
  useAnnouncements,
  useKeyRisks,
} from "@/components/luchikey/account/supportQueries";
import { proxyKeys, useProxyRunning } from "@/lib/query/proxy";
import {
  getCachedDateTimeFormat,
  getCachedNumberFormat,
  getCachedRelativeTimeFormat,
} from "@/lib/luchikey/intlCache";
import {
  coreIcons,
  coreIconUrls,
  mayExistInIconCatalog,
} from "@/icons/extracted/core";
import {
  UPDATE_DOWNLOAD_PROGRESS_EVENT,
  type DownloadProgress,
} from "@/lib/updater";

const listeners = vi.hoisted(
  () => new Map<string, (event: { payload: unknown }) => void>(),
);
const relayStatusMock = vi.hoisted(() => vi.fn());
const autoUpdateStatusMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (
      eventName: string,
      handler: (event: { payload: unknown }) => void,
    ) => {
      listeners.set(eventName, handler);
      return () => {
        if (listeners.get(eventName) === handler) {
          listeners.delete(eventName);
        }
      };
    },
  ),
}));

vi.mock("@/lib/api/settings", () => ({
  settingsApi: {
    getAutoUpdateStatus: autoUpdateStatusMock,
    downloadAppUpdate: vi.fn(async () => null),
  },
}));

const checkForUpdateMock = vi.hoisted(() =>
  vi.fn(async () => ({ status: "up-to-date" as const })),
);

vi.mock("@/lib/updater", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/updater")>()),
  checkForUpdate: checkForUpdateMock,
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi: {
    status: relayStatusMock,
    logout: vi.fn(async () => ({ serverSignedOut: true })),
    dashboard: vi.fn(async () => ({})),
  },
}));

describe("R3 UpdateContext download progress isolation", () => {
  beforeEach(() => {
    listeners.clear();
    checkForUpdateMock.mockClear();
    autoUpdateStatusMock.mockReset().mockResolvedValue({
      supported: true,
      enabled: true,
      downloading: true,
      ready: { version: "1.2.3", notes: "release" },
      routingInUse: false,
    });
  });

  it("does not re-render useUpdate() consumers on download progress ticks and memoizes effectiveUpdateInfo", async () => {
    let shellRenders = 0;
    let latestIsChecking = false;
    const seenInfos: Array<unknown> = [];
    const seenProgress: Array<DownloadProgress | null> = [];

    function ShellConsumer() {
      const update = useUpdate();
      shellRenders += 1;
      latestIsChecking = update.isChecking;
      seenInfos.push(update.updateInfo);
      return (
        <span data-testid="ver">
          {update.updateInfo?.availableVersion ?? ""}
        </span>
      );
    }

    function ProgressConsumer() {
      const progress = useUpdateDownloadProgress();
      seenProgress.push(progress);
      return <span data-testid="bytes">{progress?.downloaded ?? 0}</span>;
    }

    render(
      <UpdateProvider enabled>
        <ShellConsumer />
        <ProgressConsumer />
      </UpdateProvider>,
    );

    await waitFor(() => {
      expect(listeners.has(UPDATE_DOWNLOAD_PROGRESS_EVENT)).toBe(true);
      expect(seenInfos.at(-1)).toMatchObject({ availableVersion: "1.2.3" });
      expect(checkForUpdateMock).toHaveBeenCalledTimes(1);
      expect(latestIsChecking).toBe(false);
    });

    const rendersBeforeTicks = shellRenders;
    const stableInfoRef = seenInfos.at(-1);
    const emitProgress = listeners.get(UPDATE_DOWNLOAD_PROGRESS_EVENT)!;

    act(() => {
      emitProgress({ payload: { downloaded: 1024, total: 4096 } });
      emitProgress({ payload: { downloaded: 2048, total: 4096 } });
      emitProgress({ payload: { downloaded: 4096, total: 4096 } });
    });

    // 进度消费者收到最新进度，但消费 useUpdate() 的外壳组件 0 次额外重渲染
    expect(seenProgress.at(-1)).toEqual({ downloaded: 4096, total: 4096 });
    expect(shellRenders).toBe(rendersBeforeTicks);
    expect(seenInfos.at(-1)).toBe(stableInfoRef);
  });

  it("does not re-render useUpdate() shell consumers when activeConnections changes across refreshAutoUpdate polls (A-5)", async () => {
    let shellRenders = 0;
    let latestIsChecking = false;
    let refreshFn!: () => Promise<void>;
    const seenConnections: number[] = [];

    function ShellConsumer() {
      const update = useUpdate();
      shellRenders += 1;
      latestIsChecking = update.isChecking;
      refreshFn = update.refreshAutoUpdate;
      return (
        <span data-testid="ver">
          {update.updateInfo?.availableVersion ?? ""}
        </span>
      );
    }

    function ConnectionsConsumer() {
      const count = useUpdateActiveConnections();
      seenConnections.push(count);
      return <span data-testid="conn">{count}</span>;
    }

    autoUpdateStatusMock.mockResolvedValue({
      supported: true,
      enabled: true,
      downloading: false,
      ready: { version: "1.2.3", notes: "release" },
      routingInUse: true,
      activeConnections: 0,
    });

    render(
      <UpdateProvider enabled>
        <ShellConsumer />
        <ConnectionsConsumer />
      </UpdateProvider>,
    );

    await waitFor(() => {
      expect(checkForUpdateMock).toHaveBeenCalledTimes(1);
      expect(latestIsChecking).toBe(false);
    });

    const rendersBeforePolls = shellRenders;

    for (const nextConnections of [2, 1, 0]) {
      autoUpdateStatusMock.mockResolvedValueOnce({
        supported: true,
        enabled: true,
        downloading: false,
        ready: { version: "1.2.3", notes: "release" },
        routingInUse: true,
        activeConnections: nextConnections,
      });
      await act(async () => {
        await refreshFn();
      });
    }

    expect(seenConnections.slice(-3)).toEqual([2, 1, 0]);
    expect(shellRenders).toBe(rendersBeforePolls);
  });
});

describe("R4 RelayAccountProvider visibilitychange cooldown", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("throttles rapid visibilitychange invalidations within the 15s cooldown window", async () => {
    let now = 100_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    relayStatusMock.mockReset().mockResolvedValue({
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchi.cc",
      user: { id: 1, email: "u@example.com", username: "u" },
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    render(
      <QueryClientProvider client={queryClient}>
        <RelayAccountProvider>
          <div />
        </RelayAccountProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(relayStatusMock).toHaveBeenCalledTimes(1));
    invalidateSpy.mockClear();

    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });

    // 第 1 次回到前台立即失效刷新
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.status,
    });
    const callsAfterFirst = invalidateSpy.mock.calls.length;

    // 5 秒内再次 Alt+Tab 切回：命中 15s 冷却窗口，不重复失效
    now += 5_000;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(invalidateSpy.mock.calls.length).toBe(callsAfterFirst);

    // 满 15 秒后再次切回：重新允许刷新
    now += 10_000;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(invalidateSpy.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });
});

describe("R4 intlCache bounded LRU & B4 icon core split invariants", () => {
  it("reuses identical Intl formatter instances and stays bounded at 64 entries", () => {
    const dt1 = getCachedDateTimeFormat(
      "zh-CN",
      { month: "short", day: "numeric" },
      "test::dt",
    );
    const dt2 = getCachedDateTimeFormat(
      "zh-CN",
      { month: "short", day: "numeric" },
      "test::dt",
    );
    expect(dt1).toBe(dt2);

    const num1 = getCachedNumberFormat(
      "en-US",
      { maximumFractionDigits: 2 },
      "test::num",
    );
    const num2 = getCachedNumberFormat(
      "en-US",
      { maximumFractionDigits: 2 },
      "test::num",
    );
    expect(num1).toBe(num2);

    const rel1 = getCachedRelativeTimeFormat(
      "zh-CN",
      { numeric: "auto" },
      "test::rel",
    );
    const rel2 = getCachedRelativeTimeFormat(
      "zh-CN",
      { numeric: "auto" },
      "test::rel",
    );
    expect(rel1).toBe(rel2);

    // 超过 64 条上限时淘汰最旧项而不无限增长
    const first = getCachedNumberFormat("en-US", undefined, "evict::0");
    for (let i = 1; i <= 70; i++) {
      getCachedNumberFormat("en-US", undefined, `evict::${i}`);
    }
    const recreated = getCachedNumberFormat("en-US", undefined, "evict::0");
    expect(recreated).not.toBe(first);
  });

  it("keeps core icons minimal and accurately classifies deferred catalog icons", () => {
    expect(Object.keys(coreIcons).length).toBeLessThanOrEqual(12);
    expect("claude" in coreIcons).toBe(true);
    expect("openai" in coreIcons).toBe(true);
    expect("gemini" in coreIcons).toBe(true);
    expect("githubcopilot" in coreIcons).toBe(true);
    expect("copilot" in coreIcons).toBe(false);
    expect("luchikey" in coreIconUrls).toBe(true);

    // 核心图标无需懒加载目录，非核心内置图标应命中，未知名称不触发加载
    expect(mayExistInIconCatalog("claude")).toBe(false);
    expect(mayExistInIconCatalog("githubcopilot")).toBe(false);
    expect(mayExistInIconCatalog("luchikey")).toBe(false);
    expect(mayExistInIconCatalog("copilot")).toBe(true);
    expect(mayExistInIconCatalog("deepseek")).toBe(true);
    expect(mayExistInIconCatalog("pi")).toBe(true);
    expect(mayExistInIconCatalog("non-existent-icon-xyz")).toBe(false);
  });

  it("keeps MirrorOriginMenu off heavy relay.ts on the boot path", () => {
    const source = readFileSync(
      path.resolve(
        __dirname,
        "../../src/components/luchikey/shell/MirrorOriginMenu.tsx",
      ),
      "utf8",
    );
    expect(source).toContain("@/lib/luchikey/preferredRelayOrigin");
    expect(source).toContain("@/config/editionCore");
    expect(source).not.toMatch(/from\s+["']@\/lib\/luchikey\/relay["']/);
    expect(source).not.toMatch(/from\s+["']@\/config\/edition["']/);
    expect(source).not.toMatch(/from\s+["']\.\.\/home\/toolQuickActions["']/);
  });
});

describe("R1 opt-in polling invariants", () => {
  it("disables refetchInterval by default and enables it only with { poll: true }", () => {
    relayStatusMock.mockReset().mockResolvedValue({
      signedIn: false,
      remembered: false,
      twoFactorPending: false,
      host: "sub2api.luchi.cc",
      user: null,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, enabled: false } },
    });

    function Subscribers() {
      useRelayDashboard();
      useRelayDashboard({ poll: true });
      useRelayUsageTrend();
      useRelayUsageTrend({ poll: true });
      useAnnouncements();
      useAnnouncements({ poll: true });
      useKeyRisks();
      useKeyRisks({ poll: true });
      useProxyRunning();
      useProxyRunning({ poll: true });
      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <Subscribers />
      </QueryClientProvider>,
    );

    const pairs: Array<[readonly unknown[], string]> = [
      [relayQueryKeys.dashboard, "dashboard"],
      [relayQueryKeys.usageTrend, "usageTrend"],
      [relayQueryKeys.announcements, "announcements"],
      [relayQueryKeys.keyRisks, "keyRisks"],
      [proxyKeys.status, "proxyStatus"],
    ];

    for (const [queryKey, label] of pairs) {
      const query = queryClient.getQueryCache().find({ queryKey });
      expect(query, `${label} query should exist`).toBeDefined();
      const intervals = query!.observers.map((o) => o.options.refetchInterval);
      expect(intervals, `${label} should have 2 observers`).toHaveLength(2);
      expect(intervals[0], `${label} default observer must not poll`).toBe(
        false,
      );
      expect(
        Boolean(intervals[1]),
        `${label} poll:true observer must enable polling`,
      ).toBe(true);
    }
  });
});
