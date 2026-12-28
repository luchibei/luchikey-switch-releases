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
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import type { CheckinStatus } from "@/lib/api/relayCheckin";
import type { Profile } from "@/lib/api/relayProfile";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const account = vi.hoisted(() => ({
  signedIn: true,
  status: { user: { id: 7, email: "user@example.com", username: "" } },
}));
const relay = vi.hoisted(() => ({
  dashboard: {} as Record<string, unknown>,
}));
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
const checkinApi = vi.hoisted(() => ({ status: vi.fn() }));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useRelaySignedIn: () => account.signedIn,
  useRelayDashboard: () => relay.dashboard,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/lib/api/relayCheckin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayCheckin")>()),
  checkinApi,
}));

import { BalanceBreakdown } from "@/components/luchikey/wallet/BalanceBreakdown";

const STATS: RelayDashboardStats = {
  balance: 40,
  availableBalance: 40,
  activeTemporaryBalance: 0,
  temporaryBalanceExpiresAt: null,
  totalApiKeys: 1,
  activeApiKeys: 1,
  todayRequests: 0,
  todayActualCost: 0,
  totalActualCost: 0,
};

const EXPIRES = "2026-12-20T08:30:00Z";

function withStats(overrides: Partial<RelayDashboardStats> = {}) {
  relay.dashboard = { data: { ...STATS, ...overrides }, isError: false };
}

/** 只有余额明细用得上的字段 */
function profileOf(frozenBalance: number, id = 7): Profile {
  return {
    id,
    email: "user@example.com",
    totalRecharged: 0,
    frozenBalance,
  } as unknown as Profile;
}

function renderBreakdown(profile?: Profile, checkin?: CheckinStatus) {
  const client = createTestQueryClient();
  if (profile) client.setQueryData(relayQueryKeys.profile, profile);
  if (checkin) client.setQueryData(relayQueryKeys.checkin, checkin);
  render(
    <QueryClientProvider client={client}>
      <BalanceBreakdown />
    </QueryClientProvider>,
  );
}

/** 某一格（StatTile）的全部文字 */
function tileText(label: string): string {
  const tile = screen.getByText(label).closest("li");
  expect(tile).not.toBeNull();
  return (tile as HTMLElement).textContent ?? "";
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  withStats();
  profileApi.get.mockReset().mockResolvedValue(profileOf(0));
  checkinApi.status.mockReset().mockResolvedValue({
    currentDate: "2026-12-20",
    wheel: [],
    today: null,
    totalDays: 0,
    nextMilestoneDays: 7,
    weekRecords: [],
    temporaryExpiresAt: "",
    policy: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("BalanceBreakdown", () => {
  it("renders nothing when the permanent balance is all there is", async () => {
    renderBreakdown();
    await waitFor(() => expect(profileApi.get).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: "余额明细" })).toBeNull();
  });

  it("shows the check-in bonus with its expiry next to the permanent balance", () => {
    withStats({
      balance: 36.5,
      availableBalance: 40,
      activeTemporaryBalance: 3.5,
      temporaryBalanceExpiresAt: EXPIRES,
    });
    renderBreakdown(profileOf(0));
    const region = screen.getByRole("region", { name: "余额明细" });
    expect(within(region).getAllByRole("listitem")).toHaveLength(2);
    expect(tileText("永久余额")).toContain("$36.50");
    expect(tileText("永久余额")).toContain("不含签到赠送");
    expect(tileText("签到赠送")).toContain("$3.50");
    expect(tileText("签到赠送")).toContain(
      `${formatDateTime(EXPIRES, "zh")} 到期`,
    );
    // 冻结金额是 0：这两格不显示
    expect(screen.queryByText("冻结金额")).toBeNull();
    expect(screen.queryByText("总余额")).toBeNull();
  });

  it("shows the frozen amount and the total (available plus frozen)", () => {
    renderBreakdown(profileOf(2.25));
    expect(tileText("冻结金额")).toContain("$2.25");
    expect(tileText("冻结金额")).toContain("进行中的任务");
    expect(tileText("总余额")).toContain("$42.25");
    expect(tileText("永久余额")).toContain("$40.00");
    // 没有签到赠送时不放那一格
    expect(screen.queryByText("签到赠送")).toBeNull();
  });

  it("leaves out the frozen and total tiles when the profile cannot be read", async () => {
    withStats({ balance: 37, activeTemporaryBalance: 3 });
    profileApi.get.mockRejectedValue({
      kind: "unexpectedResponse",
      message: "bad profile",
    });
    renderBreakdown();
    await waitFor(() => expect(profileApi.get).toHaveBeenCalled());
    expect(
      screen.getByRole("region", { name: "余额明细" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("冻结金额")).toBeNull();
    expect(screen.queryByText("总余额")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores a profile that belongs to another account", () => {
    renderBreakdown(profileOf(5, 99));
    expect(screen.queryByRole("region", { name: "余额明细" })).toBeNull();
  });

  it("renders nothing before the balance has loaded", () => {
    relay.dashboard = { data: undefined, isError: false };
    renderBreakdown(profileOf(5));
    expect(screen.queryByRole("region", { name: "余额明细" })).toBeNull();
  });

  it("shows spendable vs locked check-in amounts and suppresses misleading spend-first hint when hybrid-locked (W-P0-3)", () => {
    withStats({
      balance: 1,
      availableBalance: 4.5,
      activeTemporaryBalance: 3.5,
      temporaryBalanceExpiresAt: EXPIRES,
    });
    renderBreakdown(profileOf(0), {
      currentDate: "2026-12-20",
      wheel: [],
      today: null,
      totalDays: 3,
      nextMilestoneDays: 7,
      weekRecords: [],
      temporaryExpiresAt: EXPIRES,
      policy: {
        enforced: true,
        hybridEnabled: true,
        matchPercent: 50,
        hybridRemainingCapUsd: 10,
        qualifyingPrincipalBalance: 1,
        spendableCheckinBalance: 1,
        netPaidCny: 20,
        minNetPaidCny: 20,
        lifetimeCapPercent: 50,
        lifetimeCapUsd: 25,
        lifetimeGrantedUsd: 3.5,
        remainingLifetimeUsd: 21.5,
        recentUsageUsd: 1,
        recentUsageMinUsd: 1,
        recentUsageWindowDays: 7,
        recentUsageQualifies: true,
        milestones: [],
      },
    });
    expect(tileText("永久余额")).not.toContain("签到赠送先扣");
    expect(tileText("签到赠送")).toContain("$3.50");
    expect(tileText("签到赠送")).toContain("当前可用 $1.00");
    expect(tileText("签到赠送")).toContain("待解锁 $2.50");
    const notice = screen.getByTestId("lk-checkin-locked-hint");
    expect(notice).toHaveTextContent("$1.00");
    expect(notice).toHaveTextContent("$2.50");
    expect(notice).toHaveTextContent("充值本金解锁");
  });

  it("does not query checkin status when activeTemporaryBalance is 0", async () => {
    renderBreakdown(profileOf(2.25));
    await waitFor(() =>
      expect(screen.getByText("冻结金额")).toBeInTheDocument(),
    );
    expect(checkinApi.status).not.toHaveBeenCalled();
  });

  it("uses container-adaptive auto-fit grid for 4 tiles so desktop sidebar widths avoid squeezing", () => {
    withStats({
      balance: 36.5,
      availableBalance: 40,
      activeTemporaryBalance: 3.5,
      temporaryBalanceExpiresAt: EXPIRES,
    });
    renderBreakdown(profileOf(2.25));
    const region = screen.getByRole("region", { name: "余额明细" });
    const list = within(region).getByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(list.className).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]",
    );
    expect(list.className).not.toContain("lg:grid-cols-4");
  });
});
