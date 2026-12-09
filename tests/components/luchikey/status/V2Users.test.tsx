import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createGateway, queriesTo, renderStatusPage } from "./v2Gateway";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useOptionalRelayAccount: () => ({
    signedIn: true,
    status: {
      signedIn: true,
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
  }),
}));

afterEach(() => {
  vi.clearAllMocks();
});

async function openUsers() {
  fireEvent.click(await screen.findByRole("tab", { name: "用户排行" }));
  return screen.findByRole("table", { name: /用户排行/ });
}

describe("V2 user ranking", () => {
  it("has no ranking view when the site hides it", async () => {
    mockInvoke.mockImplementation(
      createGateway({ settings: { channel_monitor_hide_user_ranking: true } }),
    );
    renderStatusPage();
    await screen.findByText("实时分组");
    await screen.findByRole("tab", { name: "错误分布" });
    expect(screen.queryByRole("tab", { name: "用户排行" })).toBeNull();
    expect(queriesTo(mockInvoke, "monitor.v2Users")).toHaveLength(0);
  });

  it("asks for the ranking only when the view is opened, with the filters", async () => {
    mockInvoke.mockImplementation(createGateway());
    renderStatusPage();
    await screen.findByText("实时分组");
    expect(queriesTo(mockInvoke, "monitor.v2Users")).toHaveLength(0);
    await openUsers();
    expect(queriesTo(mockInvoke, "monitor.v2Users")).toContainEqual({
      range: "90m",
    });
  });

  it("shows medals, anonymous names and the unranked self row in Chinese", async () => {
    mockInvoke.mockImplementation(createGateway());
    renderStatusPage();
    await screen.findByText("实时分组");
    const table = await openUsers();
    expect(
      await within(table).findByRole("img", { name: "第 1 名 金" }),
    ).toBeInTheDocument();
    expect(
      within(table).getByRole("img", { name: "第 2 名 银" }),
    ).toBeInTheDocument();
    expect(within(table).getByText("其他用户 #1")).toBeInTheDocument();
    expect(within(table).getByText("其他用户 #2")).toBeInTheDocument();

    const self = within(table).getByText("我").closest("tr");
    expect(self).not.toBeNull();
    expect(self).toHaveAttribute("aria-current", "true");
    expect(within(self!).getByText("当前用户")).toBeInTheDocument();
    expect(within(self!).getByTitle("未上榜")).toHaveTextContent("—");

    expect(screen.queryByText(/Other user/)).toBeNull();
    expect(screen.queryByText("Me")).toBeNull();
  });

  it("keeps the last ranking and says it couldn't update when rate limited", async () => {
    let limited = false;
    mockInvoke.mockImplementation(
      createGateway({
        overrides: {
          "monitor.v2Users": () => {
            if (limited) {
              throw {
                kind: "rateLimited",
                status: 429,
                message: "too many user ranking requests",
              };
            }
            return {
              coverage: {},
              items: [
                {
                  rank: 1,
                  display_label: "Other user #1",
                  is_self: false,
                  metrics: {},
                },
              ],
            };
          },
        },
      }),
    );
    const { client } = renderStatusPage();
    await screen.findByText("实时分组");
    const table = await openUsers();
    expect(await within(table).findByText("其他用户 #1")).toBeInTheDocument();

    limited = true;
    await act(() =>
      client.invalidateQueries({
        queryKey: ["luchikey-relay", "channel-status"],
      }),
    );
    await waitFor(() =>
      expect(screen.getByText(/^排行没能更新/)).toBeInTheDocument(),
    );
    expect(screen.getByText("其他用户 #1")).toBeInTheDocument();
  });

  it("says the ranking is unavailable when the gateway returns no rows", async () => {
    mockInvoke.mockImplementation(
      createGateway({
        overrides: {
          "monitor.v2Users": () => ({ coverage: {}, items: [] }),
        },
      }),
    );
    renderStatusPage();
    await screen.findByText("实时分组");
    fireEvent.click(await screen.findByRole("tab", { name: "用户排行" }));
    expect(await screen.findByText("排行暂不可用")).toBeInTheDocument();
  });
});
