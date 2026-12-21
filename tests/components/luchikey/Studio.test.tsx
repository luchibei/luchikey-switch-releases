import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { HomeStudioSection } from "@/components/luchikey/studio/HomeStudioSection";
import { resetStudioLaunchState } from "@/components/luchikey/studio/useOpenStudio";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke, accountState, openExternal } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  accountState: { signedIn: true },
  openExternal: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@/lib/api/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/settings")>();
  return {
    ...actual,
    settingsApi: { ...actual.settingsApi, openExternal },
  };
});

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: accountState.signedIn,
    status: { user: { email: "alice@example.com" } },
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
}));

describe("HomeStudioSection", () => {
  beforeEach(() => {
    resetStudioLaunchState();
    accountState.signedIn = true;
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue({ outcome: "signedIn", fallbackKind: null });
    openExternal.mockReset().mockResolvedValue(undefined);
  });

  it("opens image and chat studio via typed handoff command and displays v85 creative studio copy (P2-5)", async () => {
    render(<HomeStudioSection />);

    expect(screen.getByText("创作工作台")).toBeInTheDocument();
    expect(
      screen.getByText("画布创作、AI 生图与 Agent 协作"),
    ).toBeInTheDocument();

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

  it("locks targets independently and throttles signed-out plain launches", async () => {
    let resolveImage!: (value: { outcome: string; fallbackKind: null }) => void;
    mockInvoke.mockImplementation((cmd: string, args?: { target?: string }) => {
      if (cmd === "relay_open_studio" && args?.target === "image") {
        return new Promise((resolve) => {
          resolveImage = resolve;
        });
      }
      return Promise.resolve({ outcome: "signedIn", fallbackKind: null });
    });

    const { unmount } = render(<HomeStudioSection />);
    const buttons = screen.getAllByRole("button", { name: /打开|Open/ });
    fireEvent.click(buttons[0]);
    expect(buttons[0]).toBeDisabled();
    expect(buttons[1]).not.toBeDisabled();

    fireEvent.click(buttons[1]);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("relay_open_studio", {
        target: "chat",
      });
    });
    resolveImage({ outcome: "signedIn", fallbackKind: null });
    await waitFor(() => expect(buttons[0]).not.toBeDisabled());
    unmount();

    resetStudioLaunchState();
    accountState.signedIn = false;
    render(<HomeStudioSection />);
    const plainButtons = screen.getAllByRole("button", { name: /打开|Open/ });
    fireEvent.click(plainButtons[0]);
    fireEvent.click(plainButtons[0]);
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(1));
  });

  it("drops stale studio launch completion after resetStudioLaunchState", async () => {
    let resolveLaunch!: (value: {
      outcome: string;
      fallbackKind: null;
    }) => void;
    mockInvoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLaunch = resolve;
        }),
    );

    render(<HomeStudioSection />);
    const buttons = screen.getAllByRole("button", { name: /打开|Open/ });
    fireEvent.click(buttons[0]);
    expect(buttons[0]).toBeDisabled();

    resetStudioLaunchState();
    await waitFor(() => expect(buttons[0]).not.toBeDisabled());

    resolveLaunch({ outcome: "notSignedIn", fallbackKind: null });
    await Promise.resolve();
    expect(openExternal).not.toHaveBeenCalled();
  });
});
