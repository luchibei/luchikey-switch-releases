import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { KeyRiskNotice } from "@/lib/api/relayKeyRisk";
import { formatDateTime } from "@/lib/luchikey/format";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const keyRiskApi = vi.hoisted(() => ({
  list: vi.fn(),
  acknowledge: vi.fn(),
}));
// 提醒卡自己也读 Key 列表那份查询：取到了才说得出哪把 Key 已经删了
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn(), keys: vi.fn() }));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayKeyRisk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyRisk")>()),
  keyRiskApi,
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

import { useKeyRisks } from "@/components/luchikey/account/supportQueries";
import { KeyRiskNotices } from "@/components/luchikey/keys/KeyRiskNotices";

const apiKey = (overrides: Partial<RelayApiKey>): RelayApiKey => ({
  id: 1,
  key: "sk-claude-0001aaaa",
  name: "我的电脑",
  groupId: 3,
  groupIds: null,
  status: "active",
  quota: 0,
  quotaUsed: 0,
  expiresAt: null,
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: null,
  ...overrides,
});
const KEYS = [
  apiKey({}),
  apiKey({
    id: 2,
    key: "sk-other-0002bbbb",
    name: "备用",
    status: "inactive",
  }),
];

const notice = (overrides: Partial<KeyRiskNotice> = {}): KeyRiskNotice => ({
  id: 41,
  generation: 3,
  rule: "key_ip_spread",
  state: "pending",
  keyIds: [1],
  keys: [{ id: 1, name: "我的电脑" }],
  firstSeen: "2026-11-24T01:00:00Z",
  lastSeen: "2026-11-24T02:30:00Z",
  attempts: 2,
  maxReminders: 3,
  acknowledgedAt: null,
  ...overrides,
});
const ACKNOWLEDGED_AT = "2026-11-25T08:00:00Z";

const ONE_WAITING = "Key 风险提醒 · 1 条待处理";
const ONE_SEEN = "Key 风险提醒 · 1 条已知晓，风险未解除";

/** 界面上显示的时间（不同环境里 Intl 输出的空白不一样，比较前统一成一个空格） */
const shownTime = (value: string) =>
  formatDateTime(value, "zh").replace(/\s+/g, " ");

/** 和提醒卡读同一份查询：它显示出结果时，提醒卡也已经按这个结果画过了 */
function QueryProbe() {
  const { status } = useKeyRisks();
  return <span data-testid="probe">{status}</span>;
}

function renderNotices({
  keys = KEYS,
  togglingId = null,
}: { keys?: RelayApiKey[]; togglingId?: number | null } = {}) {
  const onDisable = vi.fn();
  const onEdit = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <KeyRiskNotices
        keys={keys}
        togglingId={togglingId}
        onDisable={onDisable}
        onEdit={onEdit}
      />
      <QueryProbe />
    </QueryClientProvider>,
  );
  return { onDisable, onEdit };
}

const findCard = (name = ONE_WAITING) => screen.findByRole("region", { name });

const findItem = async (id = 41, name = ONE_WAITING) =>
  within(await findCard(name)).getByTestId(`lk-key-risk-${id}`);

/** 卡里的提醒照显示的顺序 */
const shownIds = (card: HTMLElement) =>
  within(card)
    .getAllByTestId(/^lk-key-risk-/)
    .map((item) => item.dataset.testid);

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
  relayAccountApi.keys.mockReset().mockResolvedValue(KEYS);
  keyRiskApi.list.mockReset().mockResolvedValue([notice()]);
  keyRiskApi.acknowledge.mockReset().mockResolvedValue(undefined);
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("KeyRiskNotices", () => {
  it("stays hidden when the gateway has cleared every alert", async () => {
    keyRiskApi.list.mockResolvedValue([
      notice({ id: 40, state: "resolved" }),
      notice({ id: 39, state: "ignored" }),
      notice({ id: 38, state: "resolved", acknowledgedAt: ACKNOWLEDGED_AT }),
    ]);
    renderNotices();
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("success"),
    );
    expect(screen.queryByTestId("lk-key-risks")).toBeNull();
  });

  it.each([
    [
      "does not have the feature",
      { kind: "notFound", status: 404, message: "404 page not found" },
    ],
    [
      "is busy",
      { kind: "server", status: 503, message: "Risk notices unavailable" },
    ],
  ])("stays hidden when the gateway %s", async (_case, error) => {
    keyRiskApi.list.mockRejectedValue(error);
    renderNotices();
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("error"),
    );
    expect(screen.queryByTestId("lk-key-risks")).toBeNull();
  });

  it("lists the waiting alerts with their rule, keys, time and reminders, then the acknowledged ones", async () => {
    keyRiskApi.list.mockResolvedValue([
      notice({ id: 42, acknowledgedAt: ACKNOWLEDGED_AT }),
      notice(),
      notice({
        id: 39,
        rule: "new_rule",
        keyIds: [2, 7],
        keys: [{ id: 2, name: "备用" }],
        firstSeen: null,
        lastSeen: null,
        attempts: 1,
      }),
    ]);
    renderNotices();
    const card = await findCard("Key 风险提醒 · 2 条待处理 · 1 条已知晓");
    expect(card).toHaveTextContent(
      "「我已知晓」只是不再发提醒邮件，风险不会因此解除",
    );
    // 待处理的在前，知晓过的排在最后
    expect(shownIds(card)).toEqual([
      "lk-key-risk-41",
      "lk-key-risk-39",
      "lk-key-risk-42",
    ]);

    const first = within(card).getByTestId("lk-key-risk-41");
    expect(
      within(first).getByRole("heading", {
        name: "同一把 Key 短时间内从多个 IP 使用",
      }),
    ).toBeInTheDocument();
    expect(first).toHaveTextContent("事件 #41");
    expect(first).toHaveTextContent(
      `最近一次 ${shownTime("2026-11-24T02:30:00Z")} · 已提醒 2/3 次`,
    );
    expect(within(first).getByText("我的电脑")).toBeInTheDocument();
    expect(
      within(first).getByRole("button", { name: "我已知晓" }),
    ).toBeInTheDocument();

    // 认不出的规则照原样显示代码；不是自己的 Key（7 号）不显示
    const second = within(card).getByTestId("lk-key-risk-39");
    expect(
      within(second).getByRole("heading", { name: "new_rule" }),
    ).toBeInTheDocument();
    expect(second).toHaveTextContent("已提醒 1/3 次");
    expect(second).not.toHaveTextContent("最近一次");
    expect(within(second).getByText("备用")).toBeInTheDocument();
    expect(within(second).getByText("已停用")).toBeInTheDocument();
    expect(within(second).queryByText("Key #7")).toBeNull();

    // 知晓过的风险还在：留着，小字换成「已知晓 · 时间」，没有「我已知晓」，停用、编辑照样能点
    const seen = within(card).getByTestId("lk-key-risk-42");
    expect(seen).toHaveTextContent(`已知晓 · ${shownTime(ACKNOWLEDGED_AT)}`);
    expect(seen).not.toHaveTextContent("已提醒");
    expect(within(seen).queryByRole("button", { name: "我已知晓" })).toBeNull();
    expect(
      within(seen).getByRole("button", { name: "停用这把 Key" }),
    ).toBeInTheDocument();
  });

  it("keeps alerts acknowledged earlier under the title, folded, while the risk is not cleared", async () => {
    const user = userEvent.setup();
    keyRiskApi.list.mockResolvedValue([
      notice({ acknowledgedAt: ACKNOWLEDGED_AT }),
    ]);
    renderNotices();
    const card = await findCard(ONE_SEEN);
    const toggle = within(card).getByRole("button", { name: ONE_SEEN });
    // 没有要处理的：只留标题，点开才看
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(card).queryByTestId("lk-key-risk-41")).toBeNull();

    await user.click(toggle);
    const item = within(card).getByTestId("lk-key-risk-41");
    expect(item).toHaveTextContent(`已知晓 · ${shownTime(ACKNOWLEDGED_AT)}`);
    expect(within(item).queryByRole("button", { name: "我已知晓" })).toBeNull();
  });

  it("folds the alerts away and back", async () => {
    const user = userEvent.setup();
    renderNotices();
    const card = await findCard();
    const toggle = within(card).getByRole("button", { name: ONE_WAITING });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(card).queryByTestId("lk-key-risk-41")).toBeNull();

    await user.click(toggle);
    expect(within(card).getByTestId("lk-key-risk-41")).toBeInTheDocument();
  });

  it("unfolds again when a new alert arrives", async () => {
    const user = userEvent.setup();
    keyRiskApi.list
      .mockResolvedValueOnce([notice()])
      .mockResolvedValue([notice({ id: 42 }), notice()]);
    renderNotices();
    const card = await findCard();
    await user.click(within(card).getByRole("button", { name: ONE_WAITING }));
    expect(within(card).queryByTestId("lk-key-risk-41")).toBeNull();

    await user.click(
      within(card).getByRole("button", { name: "刷新风险提醒" }),
    );
    expect(
      await within(card).findByTestId("lk-key-risk-42"),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: "Key 风险提醒 · 2 条待处理" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("acknowledges an alert only after the second confirmation and keeps it as acknowledged", async () => {
    const user = userEvent.setup();
    keyRiskApi.list
      .mockResolvedValueOnce([notice()])
      .mockResolvedValue([notice({ acknowledgedAt: ACKNOWLEDGED_AT })]);
    renderNotices();
    const item = await findItem();

    // 第一下只展开说明；「取消」回到原样，焦点回到「我已知晓」上
    await user.click(within(item).getByRole("button", { name: "我已知晓" }));
    const confirm = within(item).getByRole("group", {
      name: "知晓后这条提醒不再发邮件，风险不会因此解除。",
    });
    expect(
      within(confirm).getByRole("button", { name: "确认知晓" }),
    ).toHaveFocus();
    await user.click(within(confirm).getByRole("button", { name: "取消" }));
    expect(
      within(item).getByRole("button", { name: "我已知晓" }),
    ).toHaveFocus();
    expect(keyRiskApi.acknowledge).not.toHaveBeenCalled();

    await user.click(within(item).getByRole("button", { name: "我已知晓" }));
    await user.click(within(item).getByRole("button", { name: "确认知晓" }));
    await waitFor(() =>
      expect(keyRiskApi.acknowledge).toHaveBeenCalledWith({
        id: 41,
        generation: 3,
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已知晓，这条提醒不再发邮件"),
    );

    // 知晓只是停掉邮件、风险还在：这一条留在卡里变成「已知晓」，卡也不自己收起来
    const card = await findCard(ONE_SEEN);
    const toggle = within(card).getByRole("button", { name: ONE_SEEN });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(card).getByTestId("lk-key-risk-41")).toBe(item);
    expect(within(item).queryByRole("button", { name: "我已知晓" })).toBeNull();
    // 原来的按钮没了，没有别的待处理：焦点放在标题上，不掉到页面最上面
    expect(toggle).toHaveFocus();

    // 重新取了一次，时间换成网关记下的
    await waitFor(() => expect(keyRiskApi.list).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(item).toHaveTextContent(`已知晓 · ${shownTime(ACKNOWLEDGED_AT)}`),
    );
    expect(toggle).toHaveFocus();
  });

  it("moves the focus to the next waiting alert after acknowledging one", async () => {
    const user = userEvent.setup();
    keyRiskApi.list
      .mockResolvedValueOnce([notice(), notice({ id: 40 })])
      .mockResolvedValue([
        notice({ acknowledgedAt: ACKNOWLEDGED_AT }),
        notice({ id: 40 }),
      ]);
    renderNotices();
    const card = await findCard("Key 风险提醒 · 2 条待处理");
    const first = within(card).getByTestId("lk-key-risk-41");
    await user.click(within(first).getByRole("button", { name: "我已知晓" }));
    await user.click(within(first).getByRole("button", { name: "确认知晓" }));

    await findCard("Key 风险提醒 · 1 条待处理 · 1 条已知晓");
    const next = within(card).getByTestId("lk-key-risk-40");
    expect(
      within(next).getByRole("button", { name: "我已知晓" }),
    ).toHaveFocus();
    // 知晓过的排到后面
    expect(shownIds(card)).toEqual(["lk-key-risk-40", "lk-key-risk-41"]);

    await waitFor(() => expect(keyRiskApi.list).toHaveBeenCalledTimes(2));
    expect(
      within(next).getByRole("button", { name: "我已知晓" }),
    ).toHaveFocus();
  });

  it("refreshes an alert that changed meanwhile and acknowledges the new one", async () => {
    const user = userEvent.setup();
    keyRiskApi.list
      .mockResolvedValueOnce([notice()])
      .mockResolvedValue([notice({ generation: 4, attempts: 3 })]);
    keyRiskApi.acknowledge.mockRejectedValueOnce({
      kind: "notFound",
      status: 404,
      message: "Risk notice unavailable; refresh records",
    });
    renderNotices();
    const item = await findItem();
    await user.click(within(item).getByRole("button", { name: "我已知晓" }));
    await user.click(within(item).getByRole("button", { name: "确认知晓" }));

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith("这条提醒已更新，已刷新"),
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(account.reportError).not.toHaveBeenCalled();
    // 确认框收起，焦点回到「我已知晓」上（和「取消」一样）
    await waitFor(() =>
      expect(
        within(item).getByRole("button", { name: "我已知晓" }),
      ).toHaveFocus(),
    );
    // 重新取到的是新的一代（又提醒了一次）
    await waitFor(() => expect(item).toHaveTextContent("已提醒 3/3 次"));
    expect(
      within(item).getByRole("button", { name: "我已知晓" }),
    ).toHaveFocus();

    await user.click(within(item).getByRole("button", { name: "我已知晓" }));
    await user.click(within(item).getByRole("button", { name: "确认知晓" }));
    await waitFor(() =>
      expect(keyRiskApi.acknowledge).toHaveBeenLastCalledWith({
        id: 41,
        generation: 4,
      }),
    );
  });

  it("keeps the confirmation open and says why acknowledging failed", async () => {
    const user = userEvent.setup();
    const failure = {
      kind: "server",
      status: 503,
      message: "Key risk service unavailable",
    };
    keyRiskApi.acknowledge.mockRejectedValueOnce(failure);
    renderNotices();
    const item = await findItem();
    await user.click(within(item).getByRole("button", { name: "我已知晓" }));
    await user.click(within(item).getByRole("button", { name: "确认知晓" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "没能标成已知晓：LuchiKey 服务暂时出错，请稍后再试",
      ),
    );
    expect(account.reportError).toHaveBeenCalledWith(failure);
    await waitFor(() =>
      expect(
        within(item).getByRole("button", { name: "确认知晓" }),
      ).toBeEnabled(),
    );
    expect(keyRiskApi.list).toHaveBeenCalledTimes(1);
  });

  it("offers disable and edit for the user's own keys", async () => {
    const user = userEvent.setup();
    keyRiskApi.list.mockResolvedValue([
      notice({
        keyIds: [1, 2],
        keys: [
          { id: 1, name: "我的电脑" },
          { id: 2, name: "备用" },
        ],
      }),
    ]);
    const { onDisable, onEdit } = renderNotices();
    const item = await findItem();
    const [mine, spare] = within(
      within(item).getByRole("list", { name: "涉及的 Key" }),
    ).getAllByRole("listitem");

    await user.click(
      within(mine).getByRole("button", { name: "停用这把 Key" }),
    );
    expect(onDisable).toHaveBeenCalledWith(KEYS[0]);

    // 已经停用的 Key 只能编辑
    expect(
      within(spare).queryByRole("button", { name: "停用这把 Key" }),
    ).toBeNull();
    await user.click(within(spare).getByRole("button", { name: "编辑…" }));
    expect(onEdit).toHaveBeenCalledWith(KEYS[1]);
  });

  it("shows the disable in progress", async () => {
    renderNotices({ togglingId: 1 });
    const item = await findItem();
    const button = within(item).getByRole("button", { name: "停用这把 Key" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
  });

  it("names keys the list does not have yet, without actions", async () => {
    // Key 列表还没取到：只写名字，不说删没删
    relayAccountApi.keys.mockReturnValue(new Promise(() => {}));
    renderNotices({ keys: [] });
    const item = await findItem();
    expect(within(item).getByText("我的电脑")).toBeInTheDocument();
    expect(within(item).queryByText("已删除")).toBeNull();
    expect(
      within(item).queryByRole("button", { name: "停用这把 Key" }),
    ).toBeNull();
    expect(within(item).queryByRole("button", { name: "编辑…" })).toBeNull();
  });

  it("marks keys deleted since the alert, without actions", async () => {
    // 网关删 Key 只打删除标记：提醒里照样带着已删的那把（5 号）的编号和名字
    keyRiskApi.list.mockResolvedValue([
      notice({
        keyIds: [1, 5],
        keys: [
          { id: 1, name: "我的电脑" },
          { id: 5, name: "laptop" },
        ],
      }),
    ]);
    renderNotices();
    const item = await findItem();
    const [mine, gone] = within(
      within(item).getByRole("list", { name: "涉及的 Key" }),
    ).getAllByRole("listitem");

    expect(await within(gone).findByText("已删除")).toBeInTheDocument();
    expect(within(gone).getByText("laptop")).toBeInTheDocument();
    expect(within(gone).queryByRole("button")).toBeNull();
    expect(within(mine).queryByText("已删除")).toBeNull();
    expect(
      within(mine).getByRole("button", { name: "停用这把 Key" }),
    ).toBeInTheDocument();
  });

  it("shows three alerts first and the rest on request, focusing the first one revealed", async () => {
    const user = userEvent.setup();
    keyRiskApi.list.mockResolvedValue(
      [50, 49, 48, 47, 46].map((id) => notice({ id })),
    );
    renderNotices();
    const card = await findCard("Key 风险提醒 · 5 条待处理");
    expect(within(card).getAllByTestId(/^lk-key-risk-/)).toHaveLength(3);

    await user.click(within(card).getByRole("button", { name: "再显示 2 条" }));
    expect(within(card).getAllByTestId(/^lk-key-risk-/)).toHaveLength(5);
    // 「再显示」点完就没了：焦点放到新露出来的第一条的「我已知晓」上
    expect(
      within(within(card).getByTestId("lk-key-risk-47")).getByRole("button", {
        name: "我已知晓",
      }),
    ).toHaveFocus();
  });

  it("focuses a revealed acknowledged alert itself, as it has no button of its own", async () => {
    const user = userEvent.setup();
    keyRiskApi.list.mockResolvedValue([
      ...[50, 49, 48].map((id) => notice({ id })),
      notice({ id: 47, acknowledgedAt: ACKNOWLEDGED_AT }),
    ]);
    renderNotices();
    const card = await findCard("Key 风险提醒 · 3 条待处理 · 1 条已知晓");

    await user.click(within(card).getByRole("button", { name: "再显示 1 条" }));
    expect(within(card).getByTestId("lk-key-risk-47")).toHaveFocus();
  });

  it("reads older pages, so a waiting alert behind fifty older events still shows", async () => {
    // 第一页满 50 条，全是早就解除了的；待处理的那条在第二页
    const cleared = Array.from({ length: 50 }, (_, index) =>
      notice({ id: 200 - index, state: "resolved" }),
    );
    keyRiskApi.list.mockImplementation(async (before: number) =>
      before === 0 ? cleared : [notice({ id: 7 })],
    );
    renderNotices();
    const card = await findCard();
    expect(shownIds(card)).toEqual(["lk-key-risk-7"]);
    // 第二页从第一页最后一条的事件号往后取
    expect(keyRiskApi.list.mock.calls).toEqual([[0], [151]]);
  });

  it("refreshes on request and says when that failed", async () => {
    const user = userEvent.setup();
    keyRiskApi.list.mockResolvedValueOnce([notice()]).mockRejectedValueOnce({
      kind: "unexpectedResponse",
      message: "keyRisk.list: items invalid",
    });
    renderNotices();
    const card = await findCard();
    await user.click(
      within(card).getByRole("button", { name: "刷新风险提醒" }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "风险提醒没刷新成功：LuchiKey 返回了无法识别的内容，请更新到最新版本",
      ),
    );
    expect(keyRiskApi.list).toHaveBeenCalledTimes(2);
    // 上次取到的照旧显示
    expect(within(card).getByTestId("lk-key-risk-41")).toBeInTheDocument();
  });
});
