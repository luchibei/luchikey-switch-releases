import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { HomeStudioSection } from "@/components/luchikey/studio/HomeStudioSection";
import { StudioMenu } from "@/components/luchikey/studio/StudioMenu";
import { resetStudioLaunchState } from "@/components/luchikey/studio/useOpenStudio";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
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
    expect(screen.getByTestId("lk-studio-image-visual")).toBeInTheDocument();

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

describe("StudioMenu", () => {
  beforeEach(() => {
    resetStudioLaunchState();
    accountState.signedIn = true;
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue({ outcome: "signedIn", fallbackKind: null });
    openExternal.mockReset().mockResolvedValue(undefined);
  });

  it("renders a labeled 工作台 pill trigger and launches image studio", async () => {
    const user = userEvent.setup();
    render(<StudioMenu />);
    const trigger = screen.getByTestId("studio-menu-trigger");
    expect(trigger).toHaveTextContent("工作台");

    await user.click(trigger);

    const imageItem = await screen.findByText("创作工作台");
    await user.click(imageItem);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("relay_open_studio", {
        target: "image",
      });
    });
  });

  it("launches chat studio from the 工作台 menu", async () => {
    const user = userEvent.setup();
    render(<StudioMenu />);
    const trigger = screen.getByTestId("studio-menu-trigger");
    await user.click(trigger);
    const chatItem = await screen.findByText("对话工作台");
    await user.click(chatItem);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("relay_open_studio", {
        target: "chat",
      });
    });
  });

  it("opens studio webpage directly when signed out", async () => {
    const user = userEvent.setup();
    accountState.signedIn = false;
    render(<StudioMenu />);
    const trigger = screen.getByTestId("studio-menu-trigger");
    await user.click(trigger);
    const imageItem = await screen.findByText("创作工作台");
    await user.click(imageItem);
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(1));
  });

  it("shows aria-busy and opening feedback while a studio launch is in flight", async () => {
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

    const user = userEvent.setup();
    render(<StudioMenu />);
    const trigger = screen.getByTestId("studio-menu-trigger");
    expect(trigger).not.toHaveAttribute("aria-busy");

    await user.click(trigger);
    await user.click(await screen.findByText("创作工作台"));
    await waitFor(() => expect(trigger).toHaveAttribute("aria-busy", "true"));

    // Wait past DropdownMenu's 200ms overlay transition guard before reopening
    await new Promise((resolve) => setTimeout(resolve, 250));
    await user.click(trigger);
    expect(await screen.findByText("正在准备免密入口…")).toBeInTheDocument();

    resolveLaunch({ outcome: "signedIn", fallbackKind: null });
    await waitFor(() => expect(trigger).not.toHaveAttribute("aria-busy"));
  });

  it("drops stale signed-out openPlain completion after resetStudioLaunchState", async () => {
    let resolveExternal!: () => void;
    openExternal.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveExternal = resolve;
        }),
    );

    const user = userEvent.setup();
    accountState.signedIn = false;
    render(<StudioMenu />);
    const trigger = screen.getByTestId("studio-menu-trigger");
    await user.click(trigger);
    await user.click(await screen.findByText("创作工作台"));
    await waitFor(() => expect(trigger).toHaveAttribute("aria-busy", "true"));

    resetStudioLaunchState();
    await waitFor(() => expect(trigger).not.toHaveAttribute("aria-busy"));

    // Stale completion must not set cooldown for the new epoch
    resolveExternal();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 250));
    await user.click(trigger);
    await user.click(await screen.findByText("创作工作台"));
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));
  });

  it("collapses to a 36x36 icon circle below 960px while preserving its accessible name (B-09)", () => {
    render(<StudioMenu />);
    const trigger = screen.getByTestId("studio-menu-trigger");
    expect(trigger).toHaveAccessibleName("工作台");
    expect(trigger.className).toContain("h-9 w-9");
    expect(trigger.className).toContain("px-0");
    expect(trigger.className).toContain("min-[960px]:w-auto");
    expect(trigger.className).toContain("min-[960px]:px-3");
    const labelSpan = trigger.querySelector("span");
    expect(labelSpan?.className).toContain("hidden min-[960px]:inline");
  });
});
