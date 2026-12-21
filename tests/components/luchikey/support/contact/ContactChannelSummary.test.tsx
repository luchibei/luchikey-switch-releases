import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import { createTestQueryClient } from "../../../../utils/testQueryClient";
import { channel, contactSettings } from "./contactFixtures";

const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));
const contact = vi.hoisted(() => ({ open: vi.fn(), hasChannels: true }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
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
vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => contact,
}));

import { ContactSupportCard } from "@/components/luchikey/accountPage/ContactSupportCard";

function renderCard(settings: GatewaySettings) {
  usageApi.publicSettings.mockResolvedValue(settings);
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ContactSupportCard />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  usageApi.publicSettings.mockReset();
  copyText.mockReset().mockResolvedValue(undefined);
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  contact.open.mockReset();
  toast.success.mockReset();
});

describe("ContactSupportCard with channels", () => {
  it("shows the first two channels and opens the dialog for the rest", async () => {
    const user = userEvent.setup();
    renderCard(
      contactSettings({
        contactServiceHours: "工作日 10-18 点",
        contactInfo: "旧的联系方式文字",
        contactChannels: [
          channel({ id: "mail", type: "email", value: "help@example.com" }),
          channel({
            id: "wx",
            type: "wechat",
            value: "lk-help",
            primary: true,
          }),
          channel({ id: "qq", type: "qq", value: "10000003" }),
        ],
      }),
    );

    const card = await screen.findByRole("region", { name: "联系客服" });
    const rows = within(card).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("微信");
    expect(rows[1]).toHaveTextContent("邮箱");
    expect(within(card).getByText("服务时间：工作日 10-18 点")).toBeTruthy();
    // 配了渠道就不再显示旧的文字
    expect(screen.queryByText("旧的联系方式文字")).toBeNull();

    await user.click(within(card).getByRole("button", { name: "复制微信" }));
    expect(copyText).toHaveBeenLastCalledWith("lk-help");

    await user.click(
      within(card).getByRole("button", { name: "查看全部（还有 1 个）" }),
    );
    expect(contact.open).toHaveBeenCalledTimes(1);
  });

  it("keeps the legacy text card when there are no usable channels", async () => {
    renderCard(
      contactSettings({
        contactInfo: "客服邮箱 help@example.com",
        contactChannels: [channel({ url: "http://example.com" })],
      }),
    );

    expect(await screen.findByTestId("lk-contact-text")).toHaveTextContent(
      "客服邮箱 help@example.com",
    );
    expect(screen.queryByRole("button", { name: /查看全部/ })).toBeNull();
  });

  it("renders open-link and view-QR triggers for link-only and QR-only primary channels", async () => {
    const user = userEvent.setup();
    renderCard(
      contactSettings({
        contactChannels: [
          channel({
            id: "doc",
            type: "link",
            label: "在线客服",
            value: "",
            url: "https://help.example.com/chat",
            primary: true,
          }),
          channel({
            id: "wx-qr",
            type: "wechat",
            label: "微信二维码",
            value: "",
            qrUrl: "https://help.example.com/qr.png",
            primary: true,
          }),
        ],
      }),
    );

    const card = await screen.findByRole("region", { name: "联系客服" });
    await user.click(
      within(card).getByRole("button", { name: "打开在线客服" }),
    );
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://help.example.com/chat",
    );

    await user.click(
      within(card).getByRole("button", { name: "显示微信二维码二维码" }),
    );
    expect(contact.open).toHaveBeenCalledTimes(1);
  });
});
