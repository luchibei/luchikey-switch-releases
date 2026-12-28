import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import {
  QueryClientProvider,
  focusManager,
  type QueryClient,
} from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { QqBindingState } from "@/lib/api/relayQqBot";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const qqBotApi = vi.hoisted(() => ({
  binding: vi.fn(),
  createCode: vi.fn(),
  confirm: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
const copySecret = vi.hoisted(() => vi.fn());
const account = vi.hoisted(() => ({ signedIn: true, reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayQqBot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayQqBot")>()),
  qqBotApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/lib/luchikey/secretClipboard", () => ({ copySecret }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { QqBotSection } from "@/components/luchikey/accountPage/QqBotSection";
import {
  codeDeadline,
  formatCountdown,
} from "@/components/luchikey/accountPage/qq/qqCode";

/** 网关的绑定码是 24 位十六进制 */
const CODE = "0123456789abcdef01234567";
const COMMAND = `绑定 ${CODE}`;
/** 每 5 秒看一次有没有人认领（useQqClaimPolling 的 QQ_CLAIM_POLL_MS） */
const POLL_MS = 5_000;

const UNBOUND: QqBindingState = { enabled: true, binding: null, pending: null };
const PENDING: QqBindingState = {
  enabled: true,
  binding: null,
  pending: {
    memberId: "MEMBER-OPENID-7F3A",
    groupId: "GROUP-OPENID-19C2",
    nickname: "小明",
    expiresAt: "2026-11-25T10:10:00Z",
  },
};
const BOUND: QqBindingState = {
  enabled: true,
  binding: {
    memberId: "MEMBER-OPENID-7F3A",
    groupId: "GROUP-OPENID-19C2",
    nickname: "小明",
    boundAt: "2026-11-20T08:00:00Z",
  },
  pending: null,
};

/** 网关回了认不出的内容：不是暂时的错误，查询不自动重试，测试不用等 */
const badResponse = {
  kind: "unexpectedResponse",
  status: 200,
  message: "unexpected body",
};

const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

function renderSection(client: QueryClient = createTestQueryClient()) {
  const view = render(
    <QueryClientProvider client={client}>
      <QqBotSection />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

/** 查询缓存（查询和操作两边）、本机存储、提示、日志里有没有这段文字 */
function leaksText(client: QueryClient, text: string): string[] {
  const queries = JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map((query) => [query.queryKey, query.state.data]),
  );
  const mutations = JSON.stringify(
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => [mutation.state.data, mutation.state.variables]),
  );
  const stored = Object.keys(localStorage)
    .map((key) => `${key}=${localStorage.getItem(key)}`)
    .join("\n");
  const toasts = JSON.stringify([
    toast.success.mock.calls,
    toast.error.mock.calls,
    toast.info.mock.calls,
  ]);
  return Object.entries({ queries, mutations, stored, toasts })
    .filter(([, dump]) => dump.includes(text))
    .map(([where]) => where);
}

/**
 * 只假装 setInterval（查询库的定时刷新）：React、查询库的通知、绑定码的倒计时和 waitFor 用的
 * setTimeout 照常走
 */
function fakeIntervals() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** 等 React 把这次渲染之后的副作用跑完：开始、停掉轮询的定时器都在副作用里 */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

/** 点「生成绑定码」，等那句话出现（假定时器下用 vi.waitFor：它自己用真的定时器） */
async function generateCode() {
  await vi.waitFor(() =>
    expect(
      screen.getByRole("button", { name: "生成绑定码" }),
    ).toBeInTheDocument(),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "生成绑定码" }));
  });
  await vi.waitFor(() =>
    expect(screen.getByTestId("lk-qq-command")).toBeInTheDocument(),
  );
}

async function bindingLoaded(client: QueryClient) {
  await waitFor(() =>
    expect(client.getQueryState(relayQueryKeys.qqBinding)?.status).toBe(
      "success",
    ),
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
  qqBotApi.binding.mockReset().mockResolvedValue(UNBOUND);
  qqBotApi.createCode
    .mockReset()
    .mockImplementation(async () => ({ code: CODE, expiresAt: inMinutes(10) }));
  qqBotApi.confirm.mockReset().mockResolvedValue(undefined);
  copyText.mockReset().mockResolvedValue(undefined);
  copySecret.mockReset().mockResolvedValue(undefined);
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  // 回到按页面可见性判断前台后台
  focusManager.setFocused(undefined);
});

describe("QqBotSection: when it shows", () => {
  it("stays hidden when the bot is off and nothing is bound", async () => {
    qqBotApi.binding.mockResolvedValue({
      enabled: false,
      binding: null,
      pending: null,
    });
    const { container, client } = renderSection();
    await bindingLoaded(client);

    expect(container).toBeEmptyDOMElement();
  });

  it("still shows an existing binding while the bot is paused", async () => {
    qqBotApi.binding.mockResolvedValue({ ...BOUND, enabled: false });
    renderSection();

    expect(
      await screen.findByRole("heading", { name: "QQ 群账号绑定" }),
    ).toBeInTheDocument();
    expect(screen.getByText("已绑定")).toBeInTheDocument();
    expect(
      screen.getByText("群机器人暂时停用了，绑定还在。"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "生成绑定码" })).toBeNull();
  });

  it("stays hidden when the gateway has no QQ bot", async () => {
    qqBotApi.binding.mockRejectedValue({
      kind: "notFound",
      status: 404,
      message: "not found",
    });
    const { container, client } = renderSection();
    await waitFor(() =>
      expect(client.getQueryState(relayQueryKeys.qqBinding)?.status).toBe(
        "error",
      ),
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("says the status did not load and retries", async () => {
    const user = userEvent.setup();
    qqBotApi.binding
      .mockRejectedValueOnce(badResponse)
      .mockResolvedValue(UNBOUND);
    renderSection();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "QQ 绑定状态没取到",
    );
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(
      await screen.findByRole("button", { name: "生成绑定码" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("QqBotSection: bound", () => {
  it("shows the bound QQ with its OpenID and date, and no way to unbind", async () => {
    qqBotApi.binding.mockResolvedValue(BOUND);
    renderSection();

    expect(await screen.findByText("小明")).toBeInTheDocument();
    expect(screen.getByText("已绑定")).toBeInTheDocument();
    const openId = screen.getByText("MEMBER-OPENID-7F3A");
    expect(openId).toHaveClass("font-mono");
    expect(screen.getByText(/2026.*绑定$/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /解绑|解除/ })).toBeNull();
  });
});

describe("QqBotSection: binding with a code", () => {
  it("shows the command, takes the claim and confirms it, keeping the code out of every cache", async () => {
    const user = userEvent.setup();
    const consoleSpies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ];
    const { client } = renderSection();

    await user.click(await screen.findByRole("button", { name: "生成绑定码" }));
    const command = await screen.findByTestId("lk-qq-command");
    expect(command).toHaveTextContent(COMMAND);
    expect(command).toHaveClass("font-mono");
    expect(screen.getByText(/前有效，还剩 \d+:\d{2}/)).toBeInTheDocument();
    // 生成后马上重查一次（新码让旧码作废）
    await waitFor(() => expect(qqBotApi.binding).toHaveBeenCalledTimes(2));

    // 复制的是整句话；提示里不带绑定码
    await user.click(screen.getByRole("button", { name: "复制绑定指令" }));
    expect(copySecret).toHaveBeenCalledWith(COMMAND);
    expect(copyText).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("绑定指令已复制"),
    );

    // 群里有人认领了：点「刷新」看到待确认的身份
    qqBotApi.binding.mockResolvedValue(PENDING);
    await user.click(screen.getByRole("button", { name: "刷新 QQ 绑定状态" }));
    const card = await screen.findByTestId("lk-qq-pending");
    expect(within(card).getByText("待确认的 QQ 身份")).toBeInTheDocument();
    expect(within(card).getByText("小明")).toHaveClass("font-mono");
    expect(within(card).getByText("MEMBER-OPENID-7F3A")).toHaveClass(
      "font-mono",
    );
    expect(within(card).getByText("GROUP-OPENID-19C2")).toHaveClass(
      "font-mono",
    );
    expect(card).toHaveTextContent("只确认你自己的 QQ");
    expect(card).toHaveTextContent("重新生成一个绑定码");

    qqBotApi.binding.mockResolvedValue(BOUND);
    await user.click(
      within(card).getByRole("button", { name: "确认绑定此 QQ 身份" }),
    );
    expect(qqBotApi.confirm).toHaveBeenCalledWith("MEMBER-OPENID-7F3A");
    expect(await screen.findByText("已绑定")).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith("QQ 已绑定");
    // 绑定好了：绑定码跟着没了
    expect(screen.queryByTestId("lk-qq-command")).toBeNull();
    expect(screen.queryByText(CODE, { exact: false })).toBeNull();

    // 绑定码从来不进查询缓存、本机存储、提示和日志
    expect(leaksText(client, CODE)).toEqual([]);
    for (const spy of consoleSpies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(CODE);
      spy.mockRestore();
    }
  });

  it("puts a claim that appears in the group on screen without a click", async () => {
    fakeIntervals();
    renderSection();
    await generateCode();

    qqBotApi.binding.mockResolvedValue(PENDING);
    await advance(POLL_MS);
    await vi.waitFor(() =>
      expect(screen.getByTestId("lk-qq-pending")).toBeInTheDocument(),
    );
    // 读屏也会听到有人认领了
    expect(screen.getByRole("status")).toHaveTextContent(
      "群里有人认领了这个账号",
    );
  });
});

describe("QqBotSection: checking for a claim", () => {
  it("checks every 5 s only while a code is shown and the window is in front", async () => {
    fakeIntervals();
    renderSection();
    await vi.waitFor(() =>
      expect(
        screen.getByRole("button", { name: "生成绑定码" }),
      ).toBeInTheDocument(),
    );
    expect(qqBotApi.binding).toHaveBeenCalledTimes(1);

    // 还没有绑定码：不查
    await advance(4 * POLL_MS);
    expect(qqBotApi.binding).toHaveBeenCalledTimes(1);

    await generateCode();
    // 生成后重查一次，之后每 5 秒一次
    await vi.waitFor(() => expect(qqBotApi.binding).toHaveBeenCalledTimes(2));
    await advance(POLL_MS);
    await vi.waitFor(() => expect(qqBotApi.binding).toHaveBeenCalledTimes(3));
    await advance(POLL_MS);
    await vi.waitFor(() => expect(qqBotApi.binding).toHaveBeenCalledTimes(4));

    // 窗口在后台：不查；回到前台接着查
    focusManager.setFocused(false);
    await advance(3 * POLL_MS);
    expect(qqBotApi.binding).toHaveBeenCalledTimes(4);
    focusManager.setFocused(true);
    await advance(POLL_MS);
    await vi.waitFor(() => expect(qqBotApi.binding).toHaveBeenCalledTimes(5));

    // 出现认领后停：要确认的是眼前这一个
    qqBotApi.binding.mockResolvedValue(PENDING);
    await advance(POLL_MS);
    await vi.waitFor(() =>
      expect(screen.getByTestId("lk-qq-pending")).toBeInTheDocument(),
    );
    await settle();
    const calls = qqBotApi.binding.mock.calls.length;
    await advance(4 * POLL_MS);
    expect(qqBotApi.binding).toHaveBeenCalledTimes(calls);
  });

  it("stops checking once the code expires", async () => {
    fakeIntervals();
    // 很快就过期的码（倒计时按真实时间走）
    qqBotApi.createCode.mockImplementation(async () => ({
      code: CODE,
      expiresAt: new Date(Date.now() + 1_500).toISOString(),
    }));
    renderSection();
    await generateCode();

    await vi.waitFor(
      () =>
        expect(
          screen.getByText("绑定码已过期，请重新生成。", { selector: "span" }),
        ).toBeInTheDocument(),
      { timeout: 4_000 },
    );
    expect(screen.queryByTestId("lk-qq-command")).toBeNull();
    expect(screen.getByRole("button", { name: "重新生成" })).toBeEnabled();
    await settle();
    const calls = qqBotApi.binding.mock.calls.length;
    await advance(4 * POLL_MS);
    expect(qqBotApi.binding).toHaveBeenCalledTimes(calls);
  }, 10_000);
});

describe("QqBotSection: errors", () => {
  it("explains a refused code and reports the error", async () => {
    const user = userEvent.setup();
    const refused = {
      kind: "invalidRequest",
      status: 400,
      message: "无法生成绑定码，请检查机器人是否启用",
    };
    qqBotApi.createCode.mockRejectedValue(refused);
    renderSection();

    await user.click(await screen.findByRole("button", { name: "生成绑定码" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "绑定码没生成：群机器人可能暂时停用了，请稍后再试。",
    );
    expect(account.reportError).toHaveBeenCalledWith(refused);
    expect(screen.queryByTestId("lk-qq-command")).toBeNull();
    expect(screen.getByRole("button", { name: "生成绑定码" })).toBeEnabled();
  });

  it("sends an expired session back to sign-in", async () => {
    const user = userEvent.setup();
    const expired = {
      kind: "sessionExpired",
      status: 401,
      message: "expired",
    };
    qqBotApi.createCode.mockRejectedValue(expired);
    renderSection();

    await user.click(await screen.findByRole("button", { name: "生成绑定码" }));
    await waitFor(() =>
      expect(account.reportError).toHaveBeenCalledWith(expired),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("登录已过期");
  });

  it("keeps the claim on screen when confirming fails", async () => {
    const user = userEvent.setup();
    const refused = {
      kind: "invalidRequest",
      status: 400,
      message: "绑定请求不存在、尚未收到群内指令或已过期",
    };
    qqBotApi.binding.mockResolvedValue(PENDING);
    qqBotApi.confirm.mockRejectedValue(refused);
    renderSection();

    const card = await screen.findByTestId("lk-qq-pending");
    const confirm = within(card).getByRole("button", {
      name: "确认绑定此 QQ 身份",
    });
    await user.click(confirm);

    expect(await within(card).findByRole("alert")).toHaveTextContent(
      "没绑定上：认领可能已经过期",
    );
    expect(account.reportError).toHaveBeenCalledWith(refused);
    expect(toast.success).not.toHaveBeenCalled();
    expect(confirm).toBeEnabled();
  });

  it("does not take a second click while a request is in flight", async () => {
    const user = userEvent.setup();
    let finish: (value: { code: string; expiresAt: string }) => void = () => {};
    qqBotApi.createCode.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderSection();

    const create = await screen.findByRole("button", { name: "生成绑定码" });
    await user.click(create);
    expect(create).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "刷新 QQ 绑定状态" }),
    ).toBeDisabled();
    await user.click(create);
    expect(qqBotApi.createCode).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish({ code: CODE, expiresAt: inMinutes(10) });
    });
    expect(await screen.findByTestId("lk-qq-command")).toBeInTheDocument();
  });
});

describe("binding code expiry", () => {
  const now = Date.parse("2026-11-25T10:00:00Z");
  const tenMinutes = 10 * 60_000;

  it("follows the gateway's expiry but never runs past 10 minutes", () => {
    expect(codeDeadline("2026-11-25T10:09:30Z", now)).toBe(now + 570_000);
    // 本机时钟慢了：网关的时间看起来更远，倒计时也不超过 10 分钟
    expect(codeDeadline("2026-11-25T10:15:00Z", now)).toBe(now + tenMinutes);
    // 没给、认不出、看起来已经过了（本机时钟快得离谱）：按拿到码之后的 10 分钟
    expect(codeDeadline(null, now)).toBe(now + tenMinutes);
    expect(codeDeadline("not a time", now)).toBe(now + tenMinutes);
    expect(codeDeadline("2026-11-25T09:59:00Z", now)).toBe(now + tenMinutes);
  });

  it("writes the countdown as m:ss", () => {
    expect(formatCountdown(600)).toBe("10:00");
    expect(formatCountdown(65)).toBe("1:05");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-3)).toBe("0:00");
  });
});
