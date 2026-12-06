import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const relayConsoleApi = vi.hoisted(() => ({ open: vi.fn() }));
const toast = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  relayConsoleApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { ReferralField } from "@/components/luchikey/login/ReferralField";

function Harness() {
  const [value, setValue] = useState("");
  return <ReferralField value={value} onValueChange={setValue} />;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayConsoleApi.open.mockReset().mockResolvedValue("window");
  toast.info.mockReset();
  toast.error.mockReset();
});

describe("ReferralField", () => {
  it("renders expanded by default without taking focus or showing toggle button", () => {
    render(<Harness />);
    const input = screen.getByLabelText("推荐人的邀请码（可选）");
    expect(input).toBeInTheDocument();
    expect(input).not.toHaveFocus();
    expect(
      screen.queryByRole("button", { name: "有推荐人的邀请码？" }),
    ).toBeNull();
  });

  it("reads clipboard on Paste click and extracts code, handles errors and foreign links", async () => {
    const user = userEvent.setup();
    const readText = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      value: { readText },
      configurable: true,
    });

    readText.mockResolvedValueOnce(
      "https://sub2api.luchikey.com/register?aff=FRIEND42",
    );
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "粘贴" }));
    expect(
      await screen.findByText("已从邀请链接里取出推荐人的邀请码 FRIEND42"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("推荐人的邀请码（可选）")).toHaveValue(
      "FRIEND42",
    );

    // 再次输入时提示消失
    await user.type(screen.getByLabelText("推荐人的邀请码（可选）"), "X");
    expect(
      screen.queryByText("已从邀请链接里取出推荐人的邀请码 FRIEND42"),
    ).toBeNull();

    // 剪贴板拒绝：显示提示并聚焦输入框
    readText.mockRejectedValueOnce(
      new DOMException("denied", "NotAllowedError"),
    );
    await user.click(screen.getByRole("button", { name: "粘贴" }));
    expect(
      await screen.findByText("没读到剪贴板，请直接在输入框里粘贴"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("推荐人的邀请码（可选）")).toHaveFocus();

    // 外站链接
    readText.mockResolvedValueOnce(
      "https://other.example.com/register?aff=ABC",
    );
    await user.click(screen.getByRole("button", { name: "粘贴" }));
    expect(
      await screen.findByText("这不是 LuchiKey 的邀请链接"),
    ).toBeInTheDocument();

    // 本站无 aff
    readText.mockResolvedValueOnce("https://sub2api.luchikey.com/register");
    await user.click(screen.getByRole("button", { name: "粘贴" }));
    expect(
      await screen.findByText(
        "这条链接里没有推荐人的邀请码，请向朋友要邀请链接或邀请码",
      ),
    ).toBeInTheDocument();
  });

  it("opens console window for lottery_invite links", async () => {
    const user = userEvent.setup();
    const hex = "c".repeat(64);
    Object.defineProperty(navigator, "clipboard", {
      value: {
        readText: vi
          .fn()
          .mockResolvedValue(
            `https://sub2api.luchikey.com/register?aff=FRIEND42&lottery_invite=${hex}`,
          ),
      },
      configurable: true,
    });
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "粘贴" }));
    const openBtn = await screen.findByRole("button", {
      name: "在控制台窗口注册",
    });
    await user.click(openBtn);
    await waitFor(() =>
      expect(relayConsoleApi.open).toHaveBeenCalledWith(
        `/register?aff=FRIEND42&lottery_invite=${hex}`,
        "LuchiKey 控制台",
      ),
    );
  });
});
