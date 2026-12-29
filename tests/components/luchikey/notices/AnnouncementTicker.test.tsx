import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { notice, signedIn } from "./noticeFixtures";

const noticesApi = vi.hoisted(() => ({ list: vi.fn(), markRead: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const account = vi.hoisted(() => ({
  signedIn: true,
  status: undefined as unknown,
  reportError: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/relayNotices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayNotices")>()),
  noticesApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import {
  AnnouncementTicker,
  resetAnnouncementTickerDismissedForTest,
} from "@/components/luchikey/notices/AnnouncementTicker";

function renderTicker() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <AnnouncementTicker />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  window.sessionStorage.clear();
  resetAnnouncementTickerDismissedForTest();
  account.signedIn = true;
  account.status = signedIn(7);
  account.reportError.mockReset();
  relayAccountApi.status.mockReset().mockResolvedValue(signedIn(7));
  noticesApi.list.mockReset().mockResolvedValue([]);
  noticesApi.markRead.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

afterEach(() => {
  window.sessionStorage.clear();
  resetAnnouncementTickerDismissedForTest();
});

describe("AnnouncementTicker (P1-6)", () => {
  it("renders nothing when signed out or when no active show_in_header announcement exists", async () => {
    account.signedIn = false;
    const out = renderTicker();
    expect(out.container).toBeEmptyDOMElement();
    out.unmount();

    account.signedIn = true;
    noticesApi.list.mockResolvedValue([
      notice(1, { title: "仅铃铛公告", showInHeader: false }),
      notice(2, {
        title: "已过期广播",
        showInHeader: true,
        endsAt: "2020-01-01T00:00:00Z",
      }),
    ]);
    const none = renderTicker();
    await waitFor(() => expect(noticesApi.list).toHaveBeenCalledTimes(1));
    expect(none.queryByTestId("lk-announcement-ticker")).toBeNull();
  });

  it("displays active show_in_header items sorted desc by id, opens detail and marks read, and supports stepping & session dismiss", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([
      notice(10, {
        title: "旧广播",
        content: "旧内容详情",
        showInHeader: true,
      }),
      notice(20, {
        title: "线路维护通知",
        content: "**今晚 02:00** 临时割接 5 分钟",
        showInHeader: true,
      }),
    ]);

    renderTicker();
    const ticker = await screen.findByTestId("lk-announcement-ticker");
    expect(ticker).toHaveTextContent("线路维护通知");
    expect(ticker).toHaveTextContent("今晚 02:00");
    expect(ticker).toHaveTextContent("1/2");

    // Step to next header announcement
    await user.click(
      within(ticker).getByRole("button", { name: "下一条广播公告" }),
    );
    expect(ticker).toHaveTextContent("旧广播");
    expect(ticker).toHaveTextContent("2/2");

    // Click opens detail dialog and marks unread announcement as read
    await user.click(within(ticker).getByRole("button", { name: /旧广播/ }));
    const dialog = await screen.findByTestId("lk-announcement-ticker-detail");
    expect(within(dialog).getByText("旧内容详情")).toBeInTheDocument();
    await waitFor(() => expect(noticesApi.markRead).toHaveBeenCalledWith(10));
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByTestId("lk-announcement-ticker-detail"),
      ).not.toBeInTheDocument(),
    );

    // Dismiss hides the current item locally without marking the other item read
    await user.click(
      within(ticker).getByRole("button", { name: "暂时收起这条顶栏公告" }),
    );
    expect(ticker).toHaveTextContent("线路维护通知");
    expect(
      within(ticker).queryByRole("button", { name: "下一条广播公告" }),
    ).toBeNull();

    // Dismissing the remaining item hides the ticker entirely
    await user.click(
      within(ticker).getByRole("button", { name: "暂时收起这条顶栏公告" }),
    );
    expect(screen.queryByTestId("lk-announcement-ticker")).toBeNull();
  });

  it("immediately clears a fetched announcement whose endsAt expired between mount and query resolution", async () => {
    const mountMs = Date.parse("2026-12-21T10:00:00Z");
    const endsAtIso = "2026-12-21T10:00:02Z";
    const receiveMs = Date.parse("2026-12-21T10:00:05Z");
    let currentNow = mountMs;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => currentNow);

    let resolveList!: (items: ReturnType<typeof notice>[]) => void;
    noticesApi.list.mockImplementationOnce(
      () =>
        new Promise<ReturnType<typeof notice>[]>((resolve) => {
          resolveList = resolve;
        }),
    );

    try {
      renderTicker();
      await waitFor(() => expect(noticesApi.list).toHaveBeenCalledTimes(1));

      // Clock advances past endsAt before the network response resolves
      currentNow = receiveMs;
      resolveList([
        notice(77, {
          title: "刚过期的顶栏广播",
          content: "应在收到数据时立即下线",
          showInHeader: true,
          endsAt: endsAtIso,
        }),
      ]);

      await waitFor(() => {
        expect(screen.queryByTestId("lk-announcement-ticker")).toBeNull();
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("stops the 8s rotation interval while hidden and resumes when visible again (A8)", async () => {
    vi.useFakeTimers();
    let visState: DocumentVisibilityState = "visible";
    const visSpy = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visState);
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    const clearIntervalSpy = vi.spyOn(window, "clearInterval");
    noticesApi.list.mockResolvedValue([
      notice(10, { title: "旧广播", content: "A", showInHeader: true }),
      notice(20, { title: "新广播", content: "B", showInHeader: true }),
    ]);

    try {
      renderTicker();
      for (
        let i = 0;
        i < 10 && !screen.queryByTestId("lk-announcement-ticker");
        i += 1
      ) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
      }
      const ticker = screen.getByTestId("lk-announcement-ticker");
      expect(ticker).toHaveTextContent("新广播");
      const rotationCallsBeforeHide = setIntervalSpy.mock.calls.filter(
        ([, delay]) => delay === 8_000,
      ).length;
      expect(rotationCallsBeforeHide).toBe(1);

      // Rotates after 8s while visible
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });
      expect(ticker).toHaveTextContent("旧广播");

      // Hiding clears the 8s rotation interval — no rotation even after 24s
      const clearsBeforeHide = clearIntervalSpy.mock.calls.length;
      visState = "hidden";
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(
        clearsBeforeHide,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(24_000);
      });
      expect(ticker).toHaveTextContent("旧广播");

      // Restoring visibility restarts the 8s rotation interval
      visState = "visible";
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(
        setIntervalSpy.mock.calls.filter(([, delay]) => delay === 8_000).length,
      ).toBe(rotationCallsBeforeHide + 1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });
      expect(ticker).toHaveTextContent("新广播");
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
      visSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
