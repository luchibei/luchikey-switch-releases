import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { CheckinInactivity, CheckinStatus } from "@/lib/api/relayCheckin";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const checkinApi = vi.hoisted(() => ({ status: vi.fn(), checkIn: vi.fn() }));
const account = vi.hoisted(() => ({
  reportError: vi.fn(),
  watchRecharge: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayCheckin", () => ({ checkinApi }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { CheckinDialog } from "@/components/luchikey/checkin/CheckinDialog";
import { inactivityNotice } from "@/components/luchikey/checkin/inactivity";

const quiet: CheckinInactivity = {
  consecutiveDays: 2,
  hasRecentApiUsage: true,
  daysUntilReset: 0,
  locked: false,
  streakLimit: 7,
};
const idle = (consecutiveDays: number): CheckinInactivity => ({
  ...quiet,
  consecutiveDays,
  hasRecentApiUsage: false,
  daysUntilReset: 7 - consecutiveDays,
});

const BASE: CheckinStatus = {
  currentDate: "2026-11-24",
  wheel: [0.1, 0.2, 0.5, 1].map((reward) => ({ reward, weight: 25 })),
  today: null,
  totalDays: 5,
  nextMilestoneDays: 7,
  weekRecords: [],
  temporaryExpiresAt: "2026-11-30T16:00:00Z",
};

const originalMatchMedia = window.matchMedia;

function renderDialog() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <CheckinDialog open onOpenChange={vi.fn()} />
    </QueryClientProvider>,
  );
  return client;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  checkinApi.status.mockReset().mockResolvedValue(BASE);
  checkinApi.checkIn.mockReset();
  account.reportError.mockReset();
  account.watchRecharge.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

describe("inactivityNotice", () => {
  it("stays quiet for old gateways and recent API users", () => {
    expect(inactivityNotice(undefined)).toBeNull();
    expect(inactivityNotice(quiet)).toBeNull();
    expect(inactivityNotice({ ...idle(6), hasRecentApiUsage: true })).toBe(
      null,
    );
  });

  it("warns from five idle check-ins on, urgently on the last one", () => {
    expect(inactivityNotice(idle(4))).toBeNull();
    expect(inactivityNotice(idle(5))).toEqual({
      kind: "warning",
      days: 5,
      remaining: 2,
      limit: 7,
      urgent: false,
    });
    expect(inactivityNotice(idle(6))).toMatchObject({
      remaining: 1,
      urgent: true,
    });
  });

  it("reports a locked check-in", () => {
    expect(inactivityNotice({ ...quiet, locked: true })).toEqual({
      kind: "locked",
      limit: 7,
    });
  });
});

describe("CheckinDialog inactivity warnings", () => {
  it("shows no warning without the fields", async () => {
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    await within(dialog).findByRole("button", { name: "立即签到" });
    expect(within(dialog).queryByTestId("lk-checkin-inactivity")).toBeNull();
  });

  it("warns how many more idle check-ins reset the streak", async () => {
    checkinApi.status.mockResolvedValue({ ...BASE, inactivity: idle(5) });
    renderDialog();
    const notice = await screen.findByTestId("lk-checkin-inactivity");
    expect(notice).toHaveAttribute("data-tone", "warn");
    expect(notice).toHaveTextContent(
      "已连续签到 5 天，近 7 天都没调用过 API。再连续签到 2 天仍不调用，签到临时余额和连续签到会清零。",
    );
  });

  it("asks for one API call before the next check-in on the last day", async () => {
    checkinApi.status.mockResolvedValue({ ...BASE, inactivity: idle(6) });
    renderDialog();
    const notice = await screen.findByTestId("lk-checkin-inactivity");
    expect(notice).toHaveAttribute("data-tone", "danger");
    expect(notice).toHaveTextContent("下次签到前请先用工具发一次请求");
  });

  it("explains a locked check-in and disables the check-in CTA (P1-4)", async () => {
    checkinApi.status.mockResolvedValue({
      ...BASE,
      inactivity: { ...quiet, locked: true },
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    expect(
      await within(dialog).findByTestId("lk-checkin-inactivity"),
    ).toHaveTextContent("签到奖励暂时锁定");
    const cta = within(dialog).getByRole("button", { name: "请先消费达标" });
    expect(cta).toBeDisabled();
    expect(checkinApi.checkIn).not.toHaveBeenCalled();
  });

  it("renders dynamic recentUsageMinUsd and recentUsageWindowDays in inactivity notices (P1-4)", async () => {
    checkinApi.status.mockResolvedValue({
      ...BASE,
      inactivity: { ...quiet, locked: true },
      policy: {
        enforced: true,
        hybridEnabled: true,
        matchPercent: 50,
        hybridRemainingCapUsd: 10,
        netPaidCny: 50,
        minNetPaidCny: 50,
        lifetimeCapPercent: 0,
        lifetimeCapUsd: 0,
        lifetimeGrantedUsd: 0,
        remainingLifetimeUsd: 0,
        recentUsageUsd: 0.01,
        recentUsageMinUsd: 0.05,
        recentUsageWindowDays: 7,
        recentUsageQualifies: false,
        milestones: [],
      },
    });
    renderDialog();
    const notice = await screen.findByTestId("lk-checkin-inactivity");
    expect(notice).toHaveTextContent("近 7 天 API 消费满 $0.05");
  });

  it("explains a reset instead of a generic failure and refreshes the balance", async () => {
    const user = userEvent.setup();
    checkinApi.checkIn.mockRejectedValue({
      kind: "forbidden",
      reason: "CHECKIN_INACTIVITY_RESET",
      status: 403,
      message: "consecutive check-ins for 7 days without API usage",
    });
    const client = renderDialog();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    await user.click(
      await within(dialog).findByRole("button", { name: "立即签到" }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "连续 7 天签到都没调用 API，签到临时余额和连续签到已清零。先用工具调用一次 API 再来签到。",
        expect.anything(),
      ),
    );
    expect(account.reportError).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.dashboard,
    });
  });
});
