import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { HomeStudioSection } from "@/components/luchikey/studio/HomeStudioSection";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    status: { user: { email: "alice@example.com" } },
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
}));

describe("HomeStudioSection", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue({ outcome: "signedIn", fallbackKind: null });
  });

  it("opens image and chat studio via typed handoff command", async () => {
    render(<HomeStudioSection />);

    const buttons = screen.getAllByRole("button", { name: /打开|Open/ });
    expect(buttons).toHaveLength(2);

    fireEvent.click(buttons[0]);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("relay_open_studio", {
        target: "image",
      });
    });

    fireEvent.click(buttons[1]);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("relay_open_studio", {
        target: "chat",
      });
    });
  });
});
