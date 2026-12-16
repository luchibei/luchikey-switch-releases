import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/settings")>()),
  settingsApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { TopUpHelp } from "@/components/luchikey/wallet/payment/TopUpHelp";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  toast.error.mockReset();
});

afterEach(() => {
  localStorage.clear();
});

describe("TopUpHelp", () => {
  it("renders nothing when both helpText and helpImage are empty", () => {
    const { container } = render(
      <TopUpHelp helpText={null} helpImage={null} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("starts collapsed with first line preview, remembers open state, and renders markdown", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <TopUpHelp helpText={"**重要说明**\n第二行详情"} helpImage={null} />,
    );

    const toggle = screen.getByRole("button", { name: /充值说明/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("重要说明")).toBeInTheDocument();
    expect(screen.queryByText("第二行详情")).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("第二行详情")).toBeInTheDocument();
    expect(localStorage.getItem("luchikey-topup-help-open")).toBe("1");

    unmount();
    render(
      <TopUpHelp helpText={"**重要说明**\n第二行详情"} helpImage={null} />,
    );
    expect(screen.getByRole("button", { name: /充值说明/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("opens inline image preview dialog and opens external image via openExternal", async () => {
    const user = userEvent.setup();
    localStorage.setItem("luchikey-topup-help-open", "1");
    const { rerender } = render(
      <TopUpHelp
        helpText={null}
        helpImage={{
          kind: "inline",
          src: "data:image/png;base64,iVBORw0KGgo=",
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "充值说明图片" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "关闭" }),
      ).not.toBeInTheDocument(),
    );

    rerender(
      <TopUpHelp
        helpText={null}
        helpImage={{ kind: "external", url: "https://evil.example/guide.png" }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "查看说明图片" }));
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://evil.example/guide.png",
    );
  });
});
