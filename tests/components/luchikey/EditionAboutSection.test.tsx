import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { EDITION } from "@/config/edition";

const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
}));
const publicSettingsState = vi.hoisted(() => ({
  docUrl: null as string | null,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  settingsApi,
  relayConsoleApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("@/components/luchikey/account/queries", () => ({
  useGatewaySettings: () => ({
    data: publicSettingsState.docUrl
      ? { docUrl: publicSettingsState.docUrl }
      : undefined,
  }),
  usePublicSettings: () => ({
    data: publicSettingsState.docUrl
      ? { docUrl: publicSettingsState.docUrl }
      : undefined,
  }),
}));

import {
  EditionAboutSection,
  safeDocUrl,
} from "@/components/luchikey/EditionAboutSection";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  publicSettingsState.docUrl = null;
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("EditionAboutSection", () => {
  it("shows this edition's name and version", async () => {
    render(<EditionAboutSection isPortable={false} />);

    expect(screen.getByText("LuchiKey")).toBeInTheDocument();
    expect(await screen.findByText(/v1\.0\.0/)).toBeInTheDocument();
    expect(
      screen.getByText("本版本不自动更新，新版本请从官网获取。"),
    ).toBeInTheDocument();
    expect(screen.queryByText("settings.portableMode")).not.toBeInTheDocument();
  });

  it("marks the portable build", () => {
    render(<EditionAboutSection isPortable />);

    expect(screen.getByText("settings.portableMode")).toBeInTheDocument();
  });

  it("credits the open-source project it is built on", async () => {
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    // 上游的名字从常量取：这行不写字面量，品牌改写脚本就不会动它
    expect(
      screen.getByText(
        `基于开源项目 ${EDITION.upstreamName}（MIT License，© Jason Young）构建，感谢原作者与社区。`,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "查看开源项目" }));

    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://github.com/farion1231/cc-switch",
    );
  });

  it.each([
    ["获取新版本", "https://sub2api.luchikey.com"],
    ["接口文档", "https://sub2api.luchikey.com/api-docs"],
  ])("opens %s at %s, never an upstream download", async (name, url) => {
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(screen.getByRole("button", { name }));

    expect(settingsApi.openExternal).toHaveBeenCalledWith(url);
  });

  it.each([
    ["控制台", "/dashboard"],
    ["去控制台获取 Key", "/keys"],
    ["使用教程", "/tutorial"],
  ])("opens %s in the app's console window at %s", async (name, path) => {
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(screen.getByRole("button", { name }));

    expect(relayConsoleApi.open).toHaveBeenCalledWith(path, "LuchiKey 控制台");
    expect(settingsApi.openExternal).not.toHaveBeenCalled();
  });

  it("uses publicSettings.docUrl when valid https and falls back otherwise", async () => {
    expect(safeDocUrl("https://docs.luchikey.com/guide")).toBe(
      "https://docs.luchikey.com/guide",
    );
    expect(safeDocUrl("http://evil.example/guide")).toBe(EDITION.docsUrl);
    expect(safeDocUrl("javascript:alert(1)")).toBe(EDITION.docsUrl);
    expect(safeDocUrl("not a url")).toBe(EDITION.docsUrl);

    publicSettingsState.docUrl = "https://docs.luchikey.com/guide";
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(screen.getByRole("button", { name: "接口文档" }));
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://docs.luchikey.com/guide",
    );
  });

  it("shows an error toast instead of leaking rejection when external launch fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    settingsApi.openExternal.mockRejectedValue(new Error("no browser found"));
    const user = userEvent.setup();
    try {
      render(<EditionAboutSection isPortable={false} />);
      await user.click(screen.getByRole("button", { name: "接口文档" }));
      expect(toast.error).toHaveBeenCalledWith("no browser found");
    } finally {
      spy.mockRestore();
    }
  });
});
