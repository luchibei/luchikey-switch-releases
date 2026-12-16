import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { Page } from "@/lib/api/relayGateway";
import type {
  SecurityEvent,
  SecuritySummary,
} from "@/lib/api/relaySecurityRecords";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const securityRecordsApi = vi.hoisted(() => ({
  summary: vi.fn(),
  events: vi.fn(),
  event: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relaySecurityRecords", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relaySecurityRecords")>()),
  securityRecordsApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/lib/toast", () => ({ toast }));

import { SecurityRecordsSection } from "@/components/luchikey/accountPage/SecurityRecordsSection";

const CLEAN: SecuritySummary = {
  enabled: true,
  observeOnly: false,
  policy: "session",
  threshold: 5,
  restricted: false,
  states: [],
};

const RESTRICTED: SecuritySummary = {
  ...CLEAN,
  restricted: true,
  states: [
    {
      scope: "session",
      subjectKey: "sess_0123456789abcdefXYZ",
      count: 5,
      until: "2026-11-26T08:00:00Z",
      action: "block",
      reason: "violence:graphic",
      updatedAt: "2026-11-25T08:00:00Z",
    },
    // 网关以后加的范围、处理方式：原样显示
    {
      scope: "tenant",
      subjectKey: "tenant-1",
      count: 2,
      until: null,
      action: "quarantine",
      reason: "",
      updatedAt: null,
    },
  ],
};

const event = (
  id: number,
  extra: Partial<SecurityEvent> = {},
): SecurityEvent => ({
  id,
  scope: "session",
  reason: `reason-${id}`,
  model: "claude-sonnet-4-5",
  count: 2,
  apiKeyId: 3,
  createdAt: "2026-11-25T08:00:00Z",
  fullPrompt: null,
  ...extra,
});

const pageOf = (
  items: SecurityEvent[],
  page = 1,
  total = items.length,
): Page<SecurityEvent> => ({
  items,
  total,
  page,
  pageSize: 10,
  pages: Math.ceil(total / 10),
});

/** 网关回了认不出的内容：不是暂时的错误，查询不自动重试，测试不用等 */
const badResponse = {
  kind: "unexpectedResponse",
  status: 200,
  message: "unexpected body",
};

function renderSection() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <SecurityRecordsSection />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  securityRecordsApi.summary.mockReset().mockResolvedValue(CLEAN);
  securityRecordsApi.events.mockReset().mockResolvedValue(pageOf([]));
  securityRecordsApi.event.mockReset();
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("SecurityRecordsSection: status", () => {
  it("says there is nothing in one line when the account is clean", async () => {
    renderSection();

    expect(await screen.findByText("暂无安全记录")).toBeInTheDocument();
    expect(screen.getByText("当前未受限制")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "命中记录" })).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("shows a restriction and a card for each state", async () => {
    securityRecordsApi.summary.mockResolvedValue(RESTRICTED);
    renderSection();

    expect(await screen.findByText("模型请求受限")).toBeInTheDocument();
    expect(screen.queryByText("当前未受限制")).toBeNull();
    expect(
      screen.getByText("限制只针对模型 API 请求，不影响登录和查看个人资料。"),
    ).toBeInTheDocument();

    const states = screen.getByRole("list", { name: "限制详情" });
    const [session, other] = within(states).getAllByRole("listitem");
    expect(session).toHaveTextContent("会话级");
    expect(session).toHaveTextContent("拒绝请求");
    expect(session).toHaveTextContent("命中 5/5 次");
    expect(session).toHaveTextContent("violence:graphic");
    expect(session).toHaveTextContent("解除时间");
    // 会话标识只露前 12 位
    expect(within(session).getByText("sess_0123456")).toHaveClass("font-mono");
    expect(session).not.toHaveTextContent("sess_0123456789");

    // 认不出的范围、处理方式原样显示；没有原因时写「—」，不是会话就不写会话标识
    expect(other).toHaveTextContent("tenant");
    expect(other).toHaveTextContent("quarantine");
    expect(other).toHaveTextContent("命中 2/5 次");
    expect(other).toHaveTextContent("—");
    expect(other).not.toHaveTextContent("解除时间");
    expect(other).not.toHaveTextContent("tenant-1");
  });

  it("mentions observation mode only when penalties are on", async () => {
    const observing = "当前为观察模式，只记录，不新增处罚。";
    securityRecordsApi.events.mockResolvedValue(pageOf([event(1)]));
    // 站点没开请求处罚：观察模式也就无从谈起
    securityRecordsApi.summary.mockResolvedValue({
      ...CLEAN,
      enabled: false,
      observeOnly: true,
    });
    const { unmount } = renderSection();
    expect(await screen.findByText("当前未受限制")).toBeInTheDocument();
    expect(screen.queryByText(observing)).toBeNull();
    unmount();

    securityRecordsApi.summary.mockResolvedValue({
      ...CLEAN,
      observeOnly: true,
    });
    renderSection();
    expect(await screen.findByText(observing)).toBeInTheDocument();
  });

  it("never claims the account is unrestricted when the status did not load", async () => {
    const user = userEvent.setup();
    securityRecordsApi.summary
      .mockRejectedValueOnce(badResponse)
      .mockResolvedValue(CLEAN);
    renderSection();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "安全状态没取到，当前状态未知",
    );
    expect(screen.queryByText("当前未受限制")).toBeNull();

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("当前未受限制")).toBeInTheDocument();
    expect(screen.getByText("暂无安全记录")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the findings did not load and retries", async () => {
    const user = userEvent.setup();
    securityRecordsApi.events
      .mockRejectedValueOnce(badResponse)
      .mockResolvedValue(pageOf([event(4)]));
    renderSection();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "命中记录没取到",
    );
    // 没取到不等于没有记录
    expect(screen.queryByText("暂无安全记录")).toBeNull();

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("原因：reason-4")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refreshes the whole group", async () => {
    const user = userEvent.setup();
    renderSection();
    await screen.findByText("暂无安全记录");

    await user.click(screen.getByRole("button", { name: "刷新安全记录" }));
    await waitFor(() =>
      expect(securityRecordsApi.summary).toHaveBeenCalledTimes(2),
    );
    expect(securityRecordsApi.events).toHaveBeenCalledTimes(2);
  });
});

describe("SecurityRecordsSection: findings", () => {
  it("lists each finding with its number, model, reason, scope and count", async () => {
    securityRecordsApi.events.mockResolvedValue(
      pageOf([event(12, { scope: "user", count: 3 })]),
    );
    renderSection();

    const item = await screen.findByTestId("lk-security-event-12");
    expect(item).toHaveTextContent("#12");
    expect(item).toHaveTextContent("claude-sonnet-4-5");
    expect(item).toHaveTextContent("原因：reason-12");
    expect(item).toHaveTextContent("全部请求");
    expect(item).toHaveTextContent("本周期第 3 次");
    expect(
      screen.getByText(
        "展开可以看触发审核的提示词原文，原文只有你和管理员看得到。",
      ),
    ).toBeInTheDocument();
    // 没展开时不取原文
    expect(securityRecordsApi.event).not.toHaveBeenCalled();
  });

  it("fetches the prompt only when expanded and shows it as plain text", async () => {
    const user = userEvent.setup();
    const prompt = "<b>不要</b>当成 HTML\n第二行  保留空格";
    securityRecordsApi.events.mockResolvedValue(pageOf([event(7)]));
    securityRecordsApi.event.mockResolvedValue(
      event(7, { fullPrompt: prompt }),
    );
    renderSection();

    const toggle = await screen.findByRole("button", {
      name: "查看触发提示词原文",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const regionId = toggle.getAttribute("aria-controls") ?? "";
    expect(document.getElementById(regionId)).not.toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const text = await screen.findByTestId("lk-security-prompt");
    expect(text.textContent).toBe(prompt);
    expect(text.querySelector("b")).toBeNull();
    expect(text).toHaveClass(
      "max-h-[18rem]",
      "overflow-auto",
      "whitespace-pre-wrap",
      "break-words",
      "font-mono",
    );
    expect(document.getElementById(regionId)).toContainElement(text);
    expect(securityRecordsApi.event).toHaveBeenCalledWith(7);

    await user.click(screen.getByRole("button", { name: "复制提示词原文" }));
    expect(copyText).toHaveBeenCalledWith(prompt);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("原文已复制"),
    );

    // 收起再展开：用取过的，不再取一次
    await user.click(screen.getByRole("button", { name: "收起原文" }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("lk-security-prompt")).toBeNull();
    await user.click(toggle);
    expect(await screen.findByTestId("lk-security-prompt")).toBeInTheDocument();
    expect(securityRecordsApi.event).toHaveBeenCalledTimes(1);
  });

  it("says when a finding has no saved prompt, and when the prompt did not load", async () => {
    const user = userEvent.setup();
    securityRecordsApi.events.mockResolvedValue(pageOf([event(1), event(2)]));
    securityRecordsApi.event.mockImplementation(async (id: number) => {
      if (id === 2) throw badResponse;
      return event(1, { fullPrompt: null });
    });
    renderSection();

    const first = await screen.findByTestId("lk-security-event-1");
    await user.click(
      within(first).getByRole("button", { name: "查看触发提示词原文" }),
    );
    expect(
      await within(first).findByText("这条记录没有保存原文。"),
    ).toBeInTheDocument();

    const second = screen.getByTestId("lk-security-event-2");
    await user.click(
      within(second).getByRole("button", { name: "查看触发提示词原文" }),
    );
    expect(await within(second).findByRole("alert")).toHaveTextContent(
      "原文没取到",
    );
  });

  it("pages through the findings", async () => {
    const user = userEvent.setup();
    const firstPage = Array.from({ length: 10 }, (_, index) =>
      event(100 - index),
    );
    securityRecordsApi.events.mockImplementation(async (page: number) =>
      page === 1
        ? pageOf(firstPage, 1, 25)
        : pageOf([event(90 - (page - 2) * 10)], page, 25),
    );
    renderSection();

    const nav = await screen.findByRole("navigation", {
      name: "命中记录翻页",
    });
    expect(within(nav).getByText("1 / 3")).toBeInTheDocument();
    const previous = within(nav).getByRole("button", { name: "上一页" });
    const next = within(nav).getByRole("button", { name: "下一页" });
    expect(previous).toBeDisabled();
    expect(screen.getAllByRole("listitem")).toHaveLength(10);

    await user.click(next);
    expect(await screen.findByTestId("lk-security-event-90")).toBeVisible();
    expect(within(nav).getByText("2 / 3")).toBeInTheDocument();
    expect(securityRecordsApi.events).toHaveBeenLastCalledWith(2);
    expect(screen.queryByTestId("lk-security-event-100")).toBeNull();
    expect(previous).toBeEnabled();

    await user.click(next);
    expect(await screen.findByTestId("lk-security-event-80")).toBeVisible();
    expect(within(nav).getByText("3 / 3")).toBeInTheDocument();
    expect(next).toBeDisabled();

    await user.click(previous);
    expect(await screen.findByTestId("lk-security-event-90")).toBeVisible();
  });
});
