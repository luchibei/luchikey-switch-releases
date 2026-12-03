import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../../utils/testQueryClient";
import { channel, contactSettings } from "./contactFixtures";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  redeem: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({ signedIn: true, reportError: vi.fn() }));
const support = vi.hoisted(() => ({ openTickets: vi.fn(), enabled: true }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { ContactCenterProvider } from "@/components/luchikey/support/contact/ContactCenter";
import { RedeemBox } from "@/components/luchikey/wallet/RedeemBox";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.redeem.mockReset();
  usageApi.publicSettings.mockReset().mockResolvedValue(
    contactSettings({
      contactChannels: [channel({ type: "qq", value: "10000004" })],
    }),
  );
  support.openTickets.mockReset();
  account.reportError.mockReset();
});

describe("RedeemBox contact link", () => {
  it("hands the last four characters of the code and the error to support", async () => {
    const user = userEvent.setup();
    relayAccountApi.redeem.mockRejectedValue({
      kind: "notFound",
      reason: "REDEEM_CODE_NOT_FOUND",
      status: 404,
      message: "redeem code not found",
    });
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ContactCenterProvider>
          <RedeemBox />
        </ContactCenterProvider>
      </QueryClientProvider>,
    );

    await user.type(screen.getByLabelText("兑换码"), "TEST-CODE-9876");
    await user.click(screen.getByRole("button", { name: "兑换" }));
    const alert = await screen.findByRole("alert");
    const message = alert.textContent ?? "";

    await user.click(screen.getByRole("button", { name: "联系客服" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("兑换码兑换失败")).toBeInTheDocument();
    const detail = within(dialog).getByTestId("lk-contact-problem-detail");
    expect(detail).toHaveTextContent(`兑换码尾号 9876：${message}`);
    // 整个兑换码不外传
    expect(detail).not.toHaveTextContent("TEST-CODE");

    // 登录了、开了工单：转去提交工单时带上同样的内容
    await user.click(within(dialog).getByRole("button", { name: "提交工单" }));
    expect(support.openTickets).toHaveBeenCalledWith({
      title: "兑换码兑换失败",
      body: `兑换码兑换失败\n兑换码尾号 9876：${message}`,
    });
  });

  it("drops the link once the code is edited", async () => {
    const user = userEvent.setup();
    relayAccountApi.redeem.mockRejectedValue({
      kind: "server",
      status: 500,
      message: "boom",
    });
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ContactCenterProvider>
          <RedeemBox />
        </ContactCenterProvider>
      </QueryClientProvider>,
    );

    const input = screen.getByLabelText("兑换码");
    await user.type(input, "ABCD");
    await user.click(screen.getByRole("button", { name: "兑换" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "联系客服" })).toBeTruthy();

    await user.type(input, "E");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "联系客服" })).toBeNull();
  });
});
