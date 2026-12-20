import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import type { ContactContext } from "@/components/luchikey/support/contact/contactTypes";
import { createTestQueryClient } from "../../../../utils/testQueryClient";
import { channel, contactSettings } from "./contactFixtures";

const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));
const account = vi.hoisted(() => ({
  signedIn: false,
  status: undefined as
    | { effectiveOrigin?: string; host?: string }
    | undefined,
}));
const support = vi.hoisted(() => ({ openTickets: vi.fn(), enabled: true }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/lib/api/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/settings")>()),
  settingsApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));

import {
  ContactCenterProvider,
  useContactSupport,
} from "@/components/luchikey/support/contact/ContactCenter";

/** 出错处的入口：点了带着上下文打开联系客服 */
function Opener({ context }: { context?: ContactContext }) {
  const contact = useContactSupport();
  return (
    <button type="button" onClick={() => contact.open(context)}>
      打开联系客服
    </button>
  );
}

function renderCenter(
  settings: GatewaySettings,
  children: ReactNode = <Opener />,
) {
  usageApi.publicSettings.mockResolvedValue(settings);
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ContactCenterProvider>{children}</ContactCenterProvider>
    </QueryClientProvider>,
  );
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "打开联系客服" }));
  return screen.findByRole("dialog");
}

const CHANNELS = [
  channel({ id: "mail", type: "email", value: "help@example.com" }),
  channel({
    id: "group",
    type: "qq_group",
    value: "10000001",
    url: "https://example.com/join",
    qrUrl: "https://example.com/qr.png",
    primary: true,
  }),
  channel({ id: "old", type: "link", url: "http://example.com/old" }),
  channel({
    id: "tg",
    type: "telegram",
    label: "电报客服",
    value: "@lk_help",
    url: "javascript:alert(1)",
    qrUrl: "data:image/png;base64,AAAA",
  }),
];

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  usageApi.publicSettings.mockReset();
  copyText.mockReset().mockResolvedValue(undefined);
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  support.openTickets.mockReset();
  support.enabled = true;
  account.signedIn = false;
  account.status = undefined;
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("ContactSupportDialog", () => {
  it("lists usable channels with the recommended one first", async () => {
    const user = userEvent.setup();
    renderCenter(
      contactSettings({
        contactChannels: CHANNELS,
        contactServiceHours: "每天 9:00-21:00",
      }),
    );
    const dialog = await openDialog(user);

    expect(
      await within(dialog).findByText("服务时间：每天 9:00-21:00"),
    ).toBeInTheDocument();
    const rows = within(dialog).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("QQ 群");
    expect(rows[0]).toHaveTextContent("推荐");
    expect(rows[1]).toHaveTextContent("邮箱");
    expect(rows[2]).toHaveTextContent("电报客服");
    // 只有一条 http 链接的渠道用不上，不列
    expect(within(dialog).queryByText("http://example.com/old")).toBeNull();
  });

  it("copies one channel and all channels with the hours", async () => {
    const user = userEvent.setup();
    renderCenter(
      contactSettings({
        contactChannels: CHANNELS,
        contactServiceHours: "每天 9:00-21:00",
      }),
    );
    const dialog = await openDialog(user);

    await user.click(
      await within(dialog).findByRole("button", { name: "复制邮箱" }),
    );
    expect(copyText).toHaveBeenLastCalledWith("help@example.com");

    await user.click(
      within(dialog).getByRole("button", { name: "复制全部联系方式" }),
    );
    expect(copyText).toHaveBeenLastCalledWith(
      [
        "QQ 群：10000001",
        "  https://example.com/join",
        "邮箱：help@example.com",
        "电报客服：@lk_help",
        "  https://t.me/lk_help",
        "服务时间：每天 9:00-21:00",
      ].join("\n"),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已复制全部联系方式"),
    );
  });

  it("opens and loads https only", async () => {
    const user = userEvent.setup();
    renderCenter(contactSettings({ contactChannels: CHANNELS }));
    const dialog = await openDialog(user);

    await user.click(
      await within(dialog).findByRole("button", { name: "打开QQ 群" }),
    );
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://example.com/join",
    );
    // Telegram @handle 转成 https://t.me/lk_help 打开；data: 二维码仍然拦截
    await user.click(
      within(dialog).getByRole("button", { name: "打开电报客服" }),
    );
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://t.me/lk_help",
    );
    expect(
      within(dialog).queryByRole("button", { name: "显示电报客服二维码" }),
    ).toBeNull();

    const qrButton = within(dialog).getByRole("button", {
      name: "显示QQ 群二维码",
    });
    expect(qrButton).toHaveAttribute("aria-expanded", "false");
    await user.click(qrButton);
    const image = within(dialog).getByRole("img", { name: "QQ 群二维码" });
    expect(image).toHaveAttribute("src", "https://example.com/qr.png");
    const hide = within(dialog).getByRole("button", {
      name: "收起QQ 群二维码",
    });
    expect(hide).toHaveAttribute("aria-expanded", "true");
    await user.click(hide);
    expect(within(dialog).queryByRole("img")).toBeNull();
    // 页面上的图片都只来自 https
    document.querySelectorAll("img").forEach((img) => {
      expect(img.getAttribute("src")?.startsWith("https://")).toBe(true);
    });
  });

  it("shows the problem and copies it for support", async () => {
    const user = userEvent.setup();
    renderCenter(
      contactSettings({ contactChannels: CHANNELS }),
      <Opener context={{ topic: "登录失败", detail: "网络连接失败" }} />,
    );
    const dialog = await openDialog(user);

    expect(within(dialog).getByText("登录失败")).toBeInTheDocument();
    expect(
      within(dialog).getByTestId("lk-contact-problem-detail"),
    ).toHaveTextContent("网络连接失败");
    await user.click(
      within(dialog).getByRole("button", { name: "复制问题描述" }),
    );
    expect(copyText).toHaveBeenLastCalledWith("登录失败\n网络连接失败");
  });

  it("hands the problem to a new ticket when signed in", async () => {
    const user = userEvent.setup();
    account.signedIn = true;
    renderCenter(
      contactSettings(),
      <Opener context={{ topic: "兑换码兑换失败", detail: "兑换码不存在" }} />,
    );
    const dialog = await openDialog(user);

    await user.click(within(dialog).getByRole("button", { name: "提交工单" }));
    expect(support.openTickets).toHaveBeenCalledWith({
      title: "兑换码兑换失败",
      body: "兑换码兑换失败\n兑换码不存在",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens the ticket list without a prefill when there is no problem", async () => {
    const user = userEvent.setup();
    account.signedIn = true;
    renderCenter(contactSettings());
    const dialog = await openDialog(user);

    expect(
      await within(dialog).findByText(
        "站点还没有填写联系方式。可以提交工单，或先看看帮助文档。",
      ),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "提交工单" }));
    expect(support.openTickets).toHaveBeenCalledWith(undefined);
  });

  it("offers only the docs when signed out and nothing is configured", async () => {
    const user = userEvent.setup();
    renderCenter(contactSettings({ docUrl: "javascript:alert(1)" }));
    const dialog = await openDialog(user);

    expect(
      await within(dialog).findByText(
        "站点还没有填写联系方式。可以先看看帮助文档。",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "提交工单" }),
    ).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "帮助文档" }));
    // 站长填的文档地址不是 https：退回应用自带的文档地址
    const opened = settingsApi.openExternal.mock.calls[0]?.[0] as string;
    expect(opened.startsWith("https://")).toBe(true);
    expect(opened).not.toContain("javascript");
  });

  it("hides the ticket button when tickets are off or it came from the tickets dialog", async () => {
    const user = userEvent.setup();
    account.signedIn = true;
    renderCenter(
      contactSettings({ contactChannels: CHANNELS }),
      <Opener context={{ topic: "工单之外的紧急问题", fromTickets: true }} />,
    );
    const dialog = await openDialog(user);
    await within(dialog).findByRole("button", { name: "复制邮箱" });
    expect(
      within(dialog).queryByRole("button", { name: "提交工单" }),
    ).toBeNull();
  });

  it("falls back to the owner's contact text when there are no channels", async () => {
    const user = userEvent.setup();
    renderCenter(
      contactSettings({ contactInfo: "客服 QQ：10000002\n工作日在线" }),
    );
    const dialog = await openDialog(user);

    expect(
      await within(dialog).findByTestId("lk-contact-text"),
    ).toHaveTextContent("客服 QQ：10000002");
    await user.click(
      within(dialog).getByRole("button", { name: "复制 10000002" }),
    );
    expect(copyText).toHaveBeenLastCalledWith("10000002");
  });

  it("can be opened from outside the provider (the tickets dialog)", async () => {
    const user = userEvent.setup();
    usageApi.publicSettings.mockResolvedValue(
      contactSettings({ contactChannels: CHANNELS }),
    );
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <Opener context={{ topic: "工单之外的紧急问题" }} />
        <ContactCenterProvider>
          <span />
        </ContactCenterProvider>
      </QueryClientProvider>,
    );
    const dialog = await openDialog(user);
    expect(within(dialog).getByText("工单之外的紧急问题")).toBeInTheDocument();
  });

  it("propagates mirror effectiveOrigin to default docsUrl", async () => {
    const user = userEvent.setup();
    account.status = { effectiveOrigin: "https://sub2api.luchikey.cn" };
    renderCenter(contactSettings({ docUrl: undefined }));
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "帮助文档" }));
    const opened = settingsApi.openExternal.mock.calls[0]?.[0] as string;
    expect(opened).toContain("luchikey.cn");
  });
});
