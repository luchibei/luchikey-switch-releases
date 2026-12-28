import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const checkInMock = vi.hoisted(() => vi.fn());
const toastSuccessMock = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN" },
  }),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: toastSuccessMock,
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const initialStatus = {
  currentDate: "2026-12-06",
  wheel: [
    { reward: 0.1, weight: 50 },
    { reward: 0.2, weight: 50 },
  ],
  today: null,
  totalDays: 0,
  nextMilestoneDays: 7,
  weekRecords: [],
  monthDates: [],
  claimedMilestones: [],
  milestones: [],
  temporaryBalance: 0,
  temporaryExpiresAt: null,
  inactivity: {
    consecutiveDays: 0,
    hasRecentApiUsage: true,
    daysUntilReset: 0,
    locked: false,
    streakLimit: 7,
  },
};

vi.mock("@/lib/api/relayCheckin", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/relayCheckin")>(
    "@/lib/api/relayCheckin",
  );
  return {
    ...actual,
    checkinApi: {
      ...actual.checkinApi,
      checkIn: checkInMock,
    },
  };
});

vi.mock("../account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ reportError: vi.fn() }),
  useOptionalRelayAccount: () => null,
  useRelayAccountActions: () => ({ reportError: vi.fn() }),
  useRelayErrorReporter: () => vi.fn(),
}));

vi.mock("../account/accountQueries", () => ({
  captureProfileTarget: () => ({ userId: 1 }),
  isSameSessionTarget: () => true,
}));

vi.mock("../account/queries", async () => {
  const actual =
    await vi.importActual<typeof import("../account/queries")>(
      "../account/queries",
    );
  return {
    ...actual,
    useCheckinStatus: () => ({
      data: initialStatus,
      isError: false,
      error: null,
      isFetching: false,
      refetch: vi.fn(),
    }),
    useRelayDashboard: () => ({
      data: { activeTemporaryBalance: 0 },
      dataUpdatedAt: 0,
    }),
  };
});

import { relayQueryKeys } from "../account/queries";
import { CheckinDialog } from "./CheckinDialog";

beforeEach(() => {
  checkInMock.mockReset();
  toastSuccessMock.mockReset();
});

describe("CheckinDialog non-blocking close", () => {
  it("allows closing while checkIn is in-flight and updates cache safely on completion", async () => {
    let resolveCheckIn!: (value: unknown) => void;
    checkInMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCheckIn = resolve;
        }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const onOpenChange = vi.fn();

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const { rerender } = render(
      createElement(CheckinDialog, { open: true, onOpenChange }),
      { wrapper },
    );

    // Start check-in (now spinning/in-flight)
    const actionBtn = screen.getByRole("button", {
      name: "luchikey.checkin.action",
    });
    fireEvent.click(actionBtn);
    expect(checkInMock).toHaveBeenCalledTimes(1);

    // Close button MUST NOT be disabled while spinning
    const closeBtn = screen.getByRole("button", { name: "common.close" });
    expect(closeBtn).not.toBeDisabled();
    fireEvent.click(closeBtn);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    // Unmount body by closing dialog
    rerender(createElement(CheckinDialog, { open: false, onOpenChange }));

    // Resolve in-flight check-in after dialog closed
    const completedStatus = {
      ...initialStatus,
      today: { dailyReward: 0.2, milestoneReward: 0 },
    };
    await act(async () => {
      resolveCheckIn(completedStatus);
      await Promise.resolve();
    });

    expect(queryClient.getQueryData(relayQueryKeys.checkin)).toEqual(
      completedStatus,
    );
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.dashboard,
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("luchikey.checkin.success");
  });
});
