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
import type { CheckinStatus } from "@/lib/api/relayCheckin";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import {
  landingIndex,
  restingRotation,
  spinTo,
} from "@/components/luchikey/checkin/wheel";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
}));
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

const WHEEL = [0.05, 0.1, 0.2, 0.3, 0.5, 0.8, 1, 0.15].map((reward) => ({
  reward,
  weight: 12.5,
}));
const TODAY = {
  id: 9,
  signedDate: "2026-11-24",
  dailyReward: 0.3,
  milestoneDays: 7,
  milestoneReward: 2,
  totalReward: 2.3,
  expiresAt: "2026-11-30T16:00:00Z",
};
const NOT_YET: CheckinStatus = {
  currentDate: "2026-11-24",
  wheel: WHEEL,
  today: null,
  totalDays: 6,
  nextMilestoneDays: 7,
  weekRecords: [],
  temporaryExpiresAt: "2026-11-30T16:00:00Z",
};
const DONE: CheckinStatus = {
  ...NOT_YET,
  today: TODAY,
  totalDays: 7,
  nextMilestoneDays: 15,
  weekRecords: [TODAY],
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
  // 「减少动态效果」：轮盘不转，测试不用等 2 秒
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
  relayAccountApi.dashboard.mockReset().mockResolvedValue({
    balance: 100,
    availableBalance: 100,
    activeTemporaryBalance: 0,
    temporaryBalanceExpiresAt: null,
    totalApiKeys: 1,
    activeApiKeys: 1,
    todayRequests: 0,
    todayActualCost: 0,
    totalActualCost: 0,
  });
  checkinApi.status.mockReset().mockResolvedValue(NOT_YET);
  checkinApi.checkIn.mockReset().mockResolvedValue(DONE);
  account.reportError.mockReset();
  account.watchRecharge.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("CheckinDialog", () => {
  it("spins the wheel in the app and shows the reward and the streak bonus", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    expect(
      await within(dialog).findByRole("img", { name: /签到轮盘/ }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("$0.05 – $1.00")).toBeInTheDocument();
    expect(within(dialog).getByText(/离下一档还差 1 天/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "立即签到" }));
    expect(checkinApi.checkIn).toHaveBeenCalledTimes(1);
    expect(
      await within(dialog).findByText("这次获得临时余额"),
    ).toBeInTheDocument();
    // 轮盘上也写着 $0.30：只看结果那一块（读屏会念它）
    const result = within(dialog).getByRole("status");
    expect(result).toHaveTextContent("$0.30");
    expect(result).toHaveTextContent("累计签到额外奖励 $2.00");
    expect(
      within(dialog).getByRole("button", { name: "今日已签到" }),
    ).toBeDisabled();
    expect(toast.success).toHaveBeenCalledWith("签到成功，临时余额已到账");
  });

  it("does not complain when today was already checked in elsewhere", async () => {
    const user = userEvent.setup();
    checkinApi.checkIn.mockRejectedValue({
      kind: "conflict",
      reason: "CHECKIN_ALREADY_COMPLETED",
      status: 409,
      message: "today's check-in has already been completed",
    });
    const client = renderDialog();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    // 先等第一次取状态（还没签）回来，再让之后的查询说「签过了」
    const checkIn = await within(dialog).findByRole("button", {
      name: "立即签到",
    });
    checkinApi.status.mockResolvedValue(DONE);
    await user.click(checkIn);
    expect(
      await within(dialog).findByRole("button", { name: "今日已签到" }),
    ).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
    // 签到其实成了：余额照样刷新
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.dashboard,
    });
  });

  it("says so when the gateway reports today done but the status lags", async () => {
    const user = userEvent.setup();
    checkinApi.checkIn.mockRejectedValue({
      kind: "conflict",
      reason: "CHECKIN_ALREADY_COMPLETED",
      status: 409,
      message: "today's check-in has already been completed",
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    await user.click(
      await within(dialog).findByRole("button", { name: "立即签到" }),
    );
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith("今天已经签过了"),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says so when check-in is not available", async () => {
    checkinApi.status.mockRejectedValue({
      kind: "server",
      reason: "CHECKIN_UNAVAILABLE",
      status: 501,
      message: "check-in capability is not configured",
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    // 501 算暂时的错误，会自动重试一次（约 1 秒）再报
    await waitFor(
      () =>
        expect(within(dialog).getByRole("alert")).toHaveTextContent(
          "签到暂未开放",
        ),
      { timeout: 4000 },
    );
    expect(
      within(dialog).queryByRole("button", { name: "重试" }),
    ).not.toBeInTheDocument();
  }, 10_000);

  it("shows claimed badge and next badge after inactivity reset", async () => {
    checkinApi.status.mockResolvedValue({
      ...NOT_YET,
      totalDays: 3,
      claimedMilestones: [7],
      nextMilestoneDays: 15,
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    expect(await within(dialog).findByText("已领取")).toBeInTheDocument();
    expect(within(dialog).getByText("下一档")).toBeInTheDocument();
    expect(within(dialog).getByText("已签 3/15 天")).toBeInTheDocument();
  });

  it("shows current temporary balance from result and Beijing expiry time, and expands month details", async () => {
    const user = userEvent.setup();
    checkinApi.checkIn.mockResolvedValue({
      ...DONE,
      currentDate: "2026-11-24",
      monthDates: ["2026-11-24"],
      temporaryBalance: 7.85,
      temporaryExpiresAt: "2026-11-30T16:00:00Z",
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    await user.click(
      await within(dialog).findByRole("button", { name: "立即签到" }),
    );
    expect(await within(dialog).findByText("当前临时余额")).toBeInTheDocument();
    expect(within(dialog).getByText("$7.85")).toBeInTheDocument();
    expect(within(dialog).getByText("12/01 00:00")).toBeInTheDocument();
    expect(within(dialog).getByText("北京时间")).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("button", { name: "本月签到日历和记录" }),
    );
    expect(await within(dialog).findByText("已签到")).toBeInTheDocument();
    expect(
      within(dialog).getByText("含 7 天里程碑 +$2.00"),
    ).toBeInTheDocument();
  });

  it("lands the wheel on drawnDailyReward when policy caps dailyReward to 0", async () => {
    const user = userEvent.setup();
    const cappedToday = {
      ...TODAY,
      dailyReward: 0,
      drawnDailyReward: 0.8,
      milestoneDays: null,
      milestoneReward: null,
      totalReward: 0,
    };
    checkinApi.checkIn.mockResolvedValue({
      ...NOT_YET,
      today: cappedToday,
      totalDays: 7,
      weekRecords: [cappedToday],
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    await user.click(
      await within(dialog).findByRole("button", { name: "立即签到" }),
    );

    const wheelWrap = within(dialog).getByRole("img", { name: /签到轮盘/ });
    const disc = wheelWrap.querySelector<HTMLElement>("div[style*='rotate(']");
    expect(disc).not.toBeNull();
    const expectedResting = restingRotation(
      WHEEL.length,
      landingIndex(WHEEL, undefined),
    );
    const expectedDeg = spinTo(
      expectedResting,
      WHEEL.length,
      landingIndex(WHEEL, 0.8),
    );
    expect(disc?.style.transform).toBe(`rotate(${expectedDeg}deg)`);
  });

  it("shows warning toast and binding reason instead of false cap blame when rewardEligible is false", async () => {
    const user = userEvent.setup();
    const blockedToday = {
      ...TODAY,
      dailyReward: 0,
      drawnDailyReward: 0.5,
      milestoneDays: null,
      milestoneReward: null,
      totalReward: 0,
    };
    checkinApi.checkIn.mockResolvedValue({
      ...NOT_YET,
      today: blockedToday,
      totalDays: 7,
      weekRecords: [blockedToday],
      rewardEligible: false,
      rewardBlockedReason: "device_already_bound",
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    await user.click(
      await within(dialog).findByRole("button", { name: "立即签到" }),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringContaining("当前设备已绑定其他账号领取签到奖励"),
      expect.anything(),
    );
    expect(
      within(dialog).getByTestId("lk-checkin-blocked-note"),
    ).toHaveTextContent("当前设备已绑定其他账号领取签到奖励");
    expect(within(dialog).queryByText(/受额度上限实际发放/)).toBeNull();
  });

  it("renders qualifying principal, spendable balance, principal unlock notice, zero-cap notice, non-paid milestone reason, and meter aria-label", async () => {
    checkinApi.status.mockResolvedValue({
      ...NOT_YET,
      temporaryBalance: 0.5,
      policy: {
        enforced: true,
        hybridEnabled: true,
        matchPercent: 50,
        hybridRemainingCapUsd: 10,
        qualifyingPrincipalBalance: 0,
        spendableCheckinBalance: 0,
        netPaidCny: 0,
        minNetPaidCny: 50,
        lifetimeCapPercent: 50,
        lifetimeCapUsd: 0,
        lifetimeGrantedUsd: 0,
        remainingLifetimeUsd: 0,
        recentUsageUsd: 0,
        recentUsageMinUsd: 1,
        recentUsageWindowDays: 30,
        recentUsageQualifies: false,
        milestones: [
          {
            days: 7,
            standardReward: 2,
            desiredReward: 2,
            reward: 0.5,
            reached: false,
            claimed: false,
            paidEligible: false,
            fallback: true,
            capLimited: false,
          },
          {
            days: 15,
            standardReward: 5,
            desiredReward: 5,
            reward: 0,
            reached: false,
            claimed: false,
            paidEligible: false,
            fallback: false,
            capLimited: false,
          },
          {
            days: 26,
            standardReward: 10,
            desiredReward: 10,
            reward: 0,
            reached: false,
            claimed: false,
            paidEligible: false,
            fallback: false,
            capLimited: false,
          },
        ],
      },
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    const meter = await within(dialog).findByRole("meter", {
      name: "本月累计签到奖励",
    });
    expect(meter).toBeInTheDocument();
    expect(
      within(dialog).getByText(/合格充值本金 \$0\.00/),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/当前可用签到额度 \$0\.00/),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByTestId("lk-checkin-principal-unlock"),
    ).toHaveTextContent(/去充值/);
    // P0-1: 混合模式下 hybridRemainingCapUsd > 0 时不得误显 $0.00 终身上限警告
    expect(within(dialog).queryByTestId("lk-checkin-zero-cap")).toBeNull();
    expect(
      within(dialog).getByTestId("lk-checkin-lifetime-granted"),
    ).toHaveTextContent(/累计已获签到额度 \$0\.00/);
    expect(
      within(dialog).getByText(/达充值门槛解锁 \$5\.00/),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/未达充值门槛，降档/)).toBeInTheDocument();
  });

  it("P0-1 & P2-7: shows zero-cap warning only for real hybrid cap=0 or legacy cap=0, plus collapsible policy rules", async () => {
    const user = userEvent.setup();
    const basePolicy = {
      enforced: true,
      hybridEnabled: true,
      matchPercent: 50,
      hybridRemainingCapUsd: 0,
      qualifyingPrincipalBalance: 20,
      spendableCheckinBalance: 0,
      netPaidCny: 100,
      minNetPaidCny: 50,
      lifetimeCapPercent: 0,
      lifetimeCapUsd: 0,
      lifetimeGrantedUsd: 12.5,
      remainingLifetimeUsd: 0,
      recentUsageUsd: 1.5,
      recentUsageMinUsd: 0.05,
      recentUsageWindowDays: 7,
      recentUsageQualifies: true,
      milestones: [
        {
          days: 7,
          standardReward: 2,
          desiredReward: 2,
          reward: 0,
          reached: false,
          claimed: false,
          paidEligible: true,
          fallback: false,
          capLimited: true,
        },
        {
          days: 15,
          standardReward: 3,
          desiredReward: 3,
          reward: 0,
          reached: false,
          claimed: false,
          paidEligible: true,
          fallback: false,
          capLimited: true,
        },
        {
          days: 26,
          standardReward: 5,
          desiredReward: 5,
          reward: 0,
          reached: false,
          claimed: false,
          paidEligible: true,
          fallback: false,
          capLimited: true,
        },
      ],
    };

    // Case (b): hybridEnabled=true, hybridRemainingCapUsd=0 -> hybrid cap zero warning + standard milestone display
    checkinApi.status.mockResolvedValueOnce({
      ...NOT_YET,
      policy: basePolicy,
    });
    const firstClient = createTestQueryClient();
    const { unmount } = render(
      <QueryClientProvider client={firstClient}>
        <CheckinDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    expect(
      await within(dialog).findByTestId("lk-checkin-zero-cap"),
    ).toHaveTextContent(/当前可用混合匹配额度为 \$0\.00/);
    // P1-4: capLimited milestone keeps standard reward instead of $0.00 headline
    const milestoneList = within(dialog).getByRole("list", {
      name: "本月累计签到奖励",
    });
    expect(milestoneList).toHaveTextContent("$2.00");
    expect(milestoneList).toHaveTextContent("受上限限制");
    // P2-7: hybrid mode shows cumulative granted + collapsible 3 rules
    expect(
      within(dialog).getByTestId("lk-checkin-lifetime-granted"),
    ).toHaveTextContent("$12.50");
    await user.click(
      within(dialog).getByRole("button", { name: "查看签到规则说明" }),
    );
    const rules = within(dialog).getByTestId("lk-checkin-policy-rules");
    expect(rules).toHaveTextContent(/净充值满 ¥50/);
    expect(rules).toHaveTextContent(/50% 混合比例/);
    expect(rules).toHaveTextContent(/\$2\.00/);
    unmount();

    // Case (c): hybridEnabled=false, remainingLifetimeUsd=0 -> legacy cap warning
    checkinApi.status.mockResolvedValueOnce({
      ...NOT_YET,
      policy: {
        ...basePolicy,
        hybridEnabled: false,
        hybridRemainingCapUsd: null,
        lifetimeCapPercent: 10,
        lifetimeCapUsd: 10,
        remainingLifetimeUsd: 0,
      },
    });
    renderDialog();
    const legacyDialog = await screen.findByRole("dialog", {
      name: "每日签到",
    });
    expect(
      await within(legacyDialog).findByTestId("lk-checkin-zero-cap"),
    ).toHaveTextContent(/累计签到奖励上限已用完/);
  });

  it("P1-4 & P2-7: uses zero-credit toast, renders $0-truncated milestone badges, and remembers binding block across reopen", async () => {
    window.sessionStorage.clear();
    const user = userEvent.setup();
    const zeroMilestoneToday = {
      ...TODAY,
      dailyReward: 0,
      drawnDailyReward: 0.5,
      milestoneDays: 7,
      milestoneReward: 0,
      totalReward: 0,
    };
    checkinApi.checkIn.mockResolvedValueOnce({
      ...NOT_YET,
      today: zeroMilestoneToday,
      totalDays: 7,
      weekRecords: [zeroMilestoneToday],
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    await user.click(
      await within(dialog).findByRole("button", { name: "立即签到" }),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "今日已签到（因额度上限或发放规则本次未入账）",
    );
    expect(
      within(dialog).getByTestId("lk-checkin-milestone-capped"),
    ).toHaveTextContent("已达成 7 天里程碑（受上限限制本次未发放）");
    await user.click(
      within(dialog).getByRole("button", { name: "本月签到日历和记录" }),
    );
    expect(
      within(dialog).getByText("7 天里程碑（受上限限制）"),
    ).toBeInTheDocument();

    // Re-test binding block persistence across close & reopen (GET omits rewardEligible)
    const blockedToday = {
      ...TODAY,
      signedDate: "2026-11-25",
      dailyReward: 0,
      drawnDailyReward: 0.3,
      milestoneDays: null,
      milestoneReward: null,
      totalReward: 0,
    };
    checkinApi.status.mockResolvedValueOnce({
      ...NOT_YET,
      currentDate: "2026-11-25",
      today: null,
    });
    checkinApi.checkIn.mockResolvedValueOnce({
      ...NOT_YET,
      currentDate: "2026-11-25",
      today: blockedToday,
      weekRecords: [blockedToday],
      rewardEligible: false,
      rewardBlockedReason: "device_already_bound",
    });
    const client1 = createTestQueryClient();
    client1.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      user: { id: 77, email: "u@example.com", username: "" },
    });
    const first = render(
      <QueryClientProvider client={client1}>
        <CheckinDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    const d1 = (await screen.findAllByRole("dialog", { name: "每日签到" }))[1];
    await user.click(
      await within(d1).findByRole("button", { name: "立即签到" }),
    );
    expect(within(d1).getByTestId("lk-checkin-blocked-note")).toHaveTextContent(
      "当前设备已绑定其他账号领取签到奖励",
    );
    first.unmount();

    // Reopen with GET /user/check-in (no rewardEligible / rewardBlockedReason)
    checkinApi.status.mockResolvedValueOnce({
      ...NOT_YET,
      currentDate: "2026-11-25",
      today: blockedToday,
      weekRecords: [blockedToday],
    });
    const client2 = createTestQueryClient();
    client2.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      user: { id: 77, email: "u@example.com", username: "" },
    });
    render(
      <QueryClientProvider client={client2}>
        <CheckinDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      const notes = screen.getAllByTestId("lk-checkin-blocked-note");
      expect(notes[notes.length - 1]).toHaveTextContent(
        "当前设备已绑定其他账号领取签到奖励",
      );
    });
    expect(
      screen.getAllByText("今日已记录签到（未发放额度）").length,
    ).toBeGreaterThan(0);

    // Even if sessionStorage is cleared (desktop app restart), localStorage preserves today's reason
    window.sessionStorage.clear();
    checkinApi.status.mockResolvedValueOnce({
      ...NOT_YET,
      currentDate: "2026-11-25",
      today: blockedToday,
      weekRecords: [blockedToday],
    });
    const client3 = createTestQueryClient();
    client3.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      user: { id: 77, email: "u@example.com", username: "" },
    });
    render(
      <QueryClientProvider client={client3}>
        <CheckinDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      const notes = screen.getAllByTestId("lk-checkin-blocked-note");
      expect(notes[notes.length - 1]).toHaveTextContent(
        "当前设备已绑定其他账号领取签到奖励",
      );
    });
  });

  it("infers binding limit instead of cap blame when GET returns $0 today with positive hybrid cap", async () => {
    const webBlockedToday = {
      ...TODAY,
      signedDate: "2026-11-26",
      dailyReward: 0,
      drawnDailyReward: 0.5,
      milestoneDays: null,
      milestoneReward: null,
      totalReward: 0,
    };
    checkinApi.status.mockResolvedValueOnce({
      ...NOT_YET,
      currentDate: "2026-11-26",
      today: webBlockedToday,
      weekRecords: [webBlockedToday],
      policy: {
        enforced: true,
        hybridEnabled: true,
        matchPercent: 50,
        hybridRemainingCapUsd: 12,
        qualifyingPrincipalBalance: 0,
        spendableCheckinBalance: 0,
        netPaidCny: 0,
        minNetPaidCny: 50,
        lifetimeCapPercent: 50,
        lifetimeCapUsd: 0,
        lifetimeGrantedUsd: 0,
        remainingLifetimeUsd: 0,
        recentUsageUsd: 0,
        recentUsageMinUsd: 1,
        recentUsageWindowDays: 30,
        recentUsageQualifies: false,
        milestones: [],
      },
    });
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    expect(
      await within(dialog).findByTestId("lk-checkin-blocked-note"),
    ).toHaveTextContent("受设备或账号限制未发放临时余额");
    expect(within(dialog).queryByText(/受额度上限实际发放/)).toBeNull();
    expect(
      within(dialog).getByText("今日已记录签到（未发放额度）"),
    ).toBeInTheDocument();
  });

  it("toasts checkin outcome when dialog unmounts mid-spin", async () => {
    window.matchMedia = vi.fn().mockImplementation(() => ({
      matches: false,
      media: "",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    const user = userEvent.setup();
    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <CheckinDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    const dialog = await screen.findByRole("dialog", { name: "每日签到" });
    await user.click(
      await within(dialog).findByRole("button", { name: "立即签到" }),
    );
    await waitFor(() => expect(checkinApi.checkIn).toHaveBeenCalledTimes(1));
    // Unmount mid-spin (before 2200ms SPIN_MS completes)
    rerender(
      <QueryClientProvider client={client}>
        <CheckinDialog open={false} onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(toast.success).toHaveBeenCalledWith("签到成功，临时余额已到账");
  });
});
