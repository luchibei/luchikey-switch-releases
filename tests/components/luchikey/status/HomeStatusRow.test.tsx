import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  HomeDownBanner,
  HomeStatusRow,
} from "@/components/luchikey/status/HomeStatusRow";

const mockOverview = vi.hoisted(() => vi.fn());

vi.mock("@/components/luchikey/account/statusQueries", () => ({
  useChannelStatusOverview: () => mockOverview(),
}));

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  mockOverview.mockReset();
});

describe("HomeStatusRow and HomeDownBanner stale error handling", () => {
  it("marks cached status as stale and offers retry when latest refresh fails", () => {
    const refetch = vi.fn().mockResolvedValue(undefined);
    const onOpenStatus = vi.fn();
    mockOverview.mockReturnValue({
      monitorEnabled: true,
      isError: true,
      isFetching: false,
      error: new Error("network down"),
      dataUpdatedAt: new Date("2026-12-06T12:00:00Z").getTime(),
      refetch,
      data: {
        mode: "v2",
        overallHealth: "ok",
        degradedCount: 0,
        downCount: 0,
        totalCount: 1,
        dataThrough: null,
        byGroupId: new Map(),
        byGroupName: new Map(),
      },
    });

    render(<HomeStatusRow onOpenStatus={onOpenStatus} />);

    expect(screen.getByText("刷新失败 · 数据可能已过期")).toBeInTheDocument();
    expect(screen.getByText(/暂时连不上 LuchiKey/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows refresh failed state with retry when initial load fails without cache", () => {
    const refetch = vi.fn().mockResolvedValue(undefined);
    mockOverview.mockReturnValue({
      monitorEnabled: true,
      isError: true,
      isFetching: false,
      error: new Error("timeout"),
      dataUpdatedAt: 0,
      refetch,
      data: undefined,
    });

    render(<HomeStatusRow onOpenStatus={vi.fn()} />);

    expect(screen.getByText("状态刷新失败")).toBeInTheDocument();
    expect(screen.queryByText("暂无状态样本")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows stale notice and retry button on HomeDownBanner when refresh fails", () => {
    const refetch = vi.fn().mockResolvedValue(undefined);
    mockOverview.mockReturnValue({
      monitorEnabled: true,
      isError: true,
      isFetching: false,
      error: new Error("network error"),
      dataUpdatedAt: new Date("2026-12-06T12:00:00Z").getTime(),
      refetch,
      data: {
        mode: "v2",
        overallHealth: "down",
        degradedCount: 0,
        downCount: 2,
        totalCount: 3,
        dataThrough: null,
        byGroupId: new Map(),
        byGroupName: new Map(),
      },
    });

    render(<HomeDownBanner onOpenStatus={vi.fn()} />);

    expect(screen.getByTestId("lk-home-outage-banner")).toHaveTextContent(
      /暂时连不上 LuchiKey/,
    );
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows loading state instead of flashing unknown summary during initial load (P1-43)", () => {
    mockOverview.mockReturnValue({
      monitorEnabled: true,
      isError: false,
      isLoading: true,
      isFetching: true,
      error: null,
      dataUpdatedAt: 0,
      refetch: vi.fn(),
      data: undefined,
    });

    render(<HomeStatusRow onOpenStatus={vi.fn()} />);

    expect(screen.getByText("正在读取服务状态…")).toBeInTheDocument();
    expect(screen.queryByText("暂无状态样本")).toBeNull();
  });

  it("shows unknown summary once loaded with unknown overallHealth", () => {
    mockOverview.mockReturnValue({
      monitorEnabled: true,
      isError: false,
      isLoading: false,
      isFetching: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
      data: {
        mode: "v3",
        overallHealth: "unknown",
        degradedCount: 0,
        downCount: 0,
        totalCount: 0,
        dataThrough: null,
        byGroupId: new Map(),
        byGroupName: new Map(),
      },
    });

    render(<HomeStatusRow onOpenStatus={vi.fn()} />);

    expect(screen.getByText("暂无状态样本")).toBeInTheDocument();
  });
});
