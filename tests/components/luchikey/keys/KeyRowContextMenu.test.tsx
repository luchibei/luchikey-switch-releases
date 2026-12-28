import type { ComponentType } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ reportError: vi.fn() }),
  useRelayAccountActions: () => ({ reportError: vi.fn() }),
  useRelayErrorReporter: () =>
    (() => ({ reportError: vi.fn() }))().reportError ?? (() => {}),
}));

import { KeyDenseRow } from "@/components/luchikey/keys/KeyDenseRow";
import { KeyRow, type KeyRowProps } from "@/components/luchikey/keys/KeyRow";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const GROUPS: RelayGroup[] = [
  {
    id: 10,
    name: "Codex 组",
    description: "",
    platform: "openai",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
];

const KEY: RelayApiKey = {
  id: 7,
  key: "sk-test-key-0007",
  name: "日常 Key",
  groupId: 10,
  groupIds: [10],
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
};

const ROWS: Array<[string, ComponentType<KeyRowProps>]> = [
  ["KeyRow", KeyRow],
  ["KeyDenseRow", KeyDenseRow],
];

function renderRow(
  Row: ComponentType<KeyRowProps>,
  overrides: Partial<KeyRowProps> = {},
) {
  const props: KeyRowProps = {
    apiKey: KEY,
    groups: GROUPS,
    usage: undefined,
    inUseBy: [],
    applying: null,
    compact: false,
    onUseFor: vi.fn(),
    onDelete: vi.fn(),
    onEdit: vi.fn(),
    onShowUsage: vi.fn(),
    onToggleStatus: vi.fn(),
    onTest: vi.fn(),
    onUseElsewhere: vi.fn(),
    ...overrides,
  };
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <Row {...props} />
    </QueryClientProvider>,
  );
  return { props, row: screen.getByTestId(`lk-key-${KEY.id}`) };
}

/** 眼下打开的菜单里的项：名字和能不能点 */
const menuItems = () =>
  screen.getAllByRole("menuitem").map((item) => ({
    name: item.textContent,
    disabled: item.hasAttribute("data-disabled"),
  }));

/** 「⋯」菜单里的项，看完关上 */
async function moreMenuItems(row: HTMLElement) {
  const user = userEvent.setup();
  await user.click(within(row).getByRole("button", { name: "更多操作" }));
  const items = menuItems();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("menu")).not.toBeInTheDocument(),
  );
  return items;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe.each(ROWS)("%s right-click menu", (_name, Row) => {
  it("offers the same actions as the ⋯ menu", async () => {
    const { row } = renderRow(Row);
    const fromMore = await moreMenuItems(row);

    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });

    expect(screen.getByRole("menu", { name: KEY.name })).toBeInTheDocument();
    expect(menuItems()).toEqual(fromMore);
    expect(fromMore.map((item) => item.name)).toEqual([
      "编辑…",
      "用量…",
      "测试连接",
      "在其他软件中使用",
      "停用",
      "删除",
    ]);
  });

  it("hides busy actions instead of dimming them", async () => {
    const { row } = renderRow(Row, {
      toggling: true,
      testState: { phase: "running" },
    });
    const fromMore = await moreMenuItems(row);
    expect(fromMore).toContainEqual({ name: "停用", disabled: true });
    expect(fromMore).toContainEqual({ name: "测试连接", disabled: true });

    fireEvent.contextMenu(row);

    expect(menuItems()).toEqual(fromMore.filter((item) => !item.disabled));
  });

  it("runs the row's action and gives focus back to the row", async () => {
    const { props, row } = renderRow(Row);

    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole("menuitem", { name: "停用" }));

    expect(props.onToggleStatus).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(row).toHaveFocus());
  });

  it("opens from Shift+F10 on the copy button and returns there on Escape", async () => {
    const { row } = renderRow(Row);
    const copy = within(row).getByRole("button", { name: "复制 Key" });
    copy.focus();

    fireEvent.keyDown(copy, { key: "F10", shiftKey: true });
    const first = screen.getByRole("menuitem", { name: "编辑…" });
    await waitFor(() => expect(first).toHaveFocus());

    fireEvent.keyDown(first, { key: "Escape" });
    await waitFor(() => expect(copy).toHaveFocus());
  });
});
