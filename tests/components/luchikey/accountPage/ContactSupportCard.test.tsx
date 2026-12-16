import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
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
vi.mock("@/lib/toast", () => ({ toast }));

import { ContactSupportCard } from "@/components/luchikey/accountPage/ContactSupportCard";

/** 站长写的联系方式：网址后面紧跟句号，号码前后是汉字，还混着像 HTML 的字 */
const CONTACT =
  "客服 QQ 群：123456789（加群请备注邮箱）\n官网 https://luchikey.com/help。邮箱 support@luchikey.com\n<b>周末</b>也在，订单号 2026 不用发";

function renderCard(contactInfo: string) {
  usageApi.publicSettings.mockResolvedValue({ contactInfo });
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <ContactSupportCard />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

/** 公开设置已经取到了（「不显示」要在取到之后才算数） */
async function settingsLoaded(client: QueryClient) {
  await waitFor(() =>
    expect(client.getQueryState(relayQueryKeys.publicSettings)?.status).toBe(
      "success",
    ),
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  usageApi.publicSettings.mockReset();
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("ContactSupportCard", () => {
  it("shows nothing when the site has no contact details", async () => {
    const { container, client } = renderCard("");
    await settingsLoaded(client);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("heading", { name: "联系客服" })).toBeNull();
  });

  it("shows the owner's text as plain text and keeps the line breaks", async () => {
    const { container } = renderCard(CONTACT);

    expect(
      await screen.findByRole("heading", { name: "联系客服" }),
    ).toBeInTheDocument();
    const text = screen.getByTestId("lk-contact-text");
    // 一字不差（换行也在），样式上保留换行
    expect(text.textContent).toBe(CONTACT);
    expect(text).toHaveClass("whitespace-pre-wrap");
    // 像 HTML 的字照原样显示，不当标签
    expect(container.querySelector("b")).toBeNull();
    expect(text).toHaveTextContent("<b>周末</b>也在");
    // 不自动变成链接
    expect(container.querySelector("a")).toBeNull();
  });

  it("copies a number, a link or an address as a whole", async () => {
    const user = userEvent.setup();
    renderCard(CONTACT);

    await user.click(
      await screen.findByRole("button", { name: "复制 123456789" }),
    );
    expect(copyText).toHaveBeenLastCalledWith("123456789");
    // 网址后面的句号不算网址
    await user.click(
      screen.getByRole("button", { name: "复制 https://luchikey.com/help" }),
    );
    expect(copyText).toHaveBeenLastCalledWith("https://luchikey.com/help");
    await user.click(
      screen.getByRole("button", { name: "复制 support@luchikey.com" }),
    );
    expect(copyText).toHaveBeenLastCalledWith("support@luchikey.com");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已复制"));
    // 太短的数字不单独复制
    expect(screen.queryByRole("button", { name: "复制 2026" })).toBeNull();
  });

  it("copies the whole text with the copy button", async () => {
    const user = userEvent.setup();
    renderCard(CONTACT);

    await user.click(
      await screen.findByRole("button", { name: "复制联系方式" }),
    );
    expect(copyText).toHaveBeenCalledWith(CONTACT);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("联系方式已复制"),
    );
  });

  it("says so when the clipboard refuses", async () => {
    const user = userEvent.setup();
    copyText.mockRejectedValue(new Error("clipboard denied"));
    renderCard("微信 luchikey_kf");

    await user.click(
      await screen.findByRole("button", { name: "复制联系方式" }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("没复制上，请手动选中后复制"),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });
});
