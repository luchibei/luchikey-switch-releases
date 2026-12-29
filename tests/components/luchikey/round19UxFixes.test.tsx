import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { Dialog } from "@/components/ui/dialog";
import { localizeDeeplinkError } from "@/utils/deeplinkError";
import { createTestQueryClient } from "../../utils/testQueryClient";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

const deeplinkApi = vi.hoisted(() => ({
  peekPendingDeeplink: vi.fn().mockResolvedValue(null),
  ackPendingDeeplink: vi.fn().mockResolvedValue(undefined),
  mergeDeeplinkConfig: vi.fn(),
  fetchDeeplinkIcon: vi.fn().mockResolvedValue(null),
  importFromDeeplink: vi.fn(),
}));

const settingsApi = vi.hoisted(() => ({
  openExternal: vi.fn(),
}));

const providersApi = vi.hoisted(() => ({
  updateTrayMenu: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/api/deeplink", () => ({ deeplinkApi }));
vi.mock("@/lib/api", () => ({ settingsApi, providersApi }));
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn().mockResolvedValue("1.0.0"),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => undefined),
}));
vi.mock("@/contexts/UpdateContext", () => {
  const value = {
    hasUpdate: false,
    updateInfo: null,
    checkUpdate: vi.fn(),
    resetDismiss: vi.fn(),
    isChecking: false,
    autoUpdateSupported: false,
    autoUpdateDownloading: false,
    readyUpdate: null,
    refreshAutoUpdate: vi.fn(),
    startAutoDownload: vi.fn(),
  };
  return {
    useUpdate: () => value,
    useOptionalUpdate: () => value,
    useUpdateDownloadProgress: () => null,
    useUpdateActiveConnections: () => 0,
  };
});
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ signedIn: true }),
  useOptionalRelayAccount: () => ({ signedIn: true }),
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/luchikey/account/queries")
    >();
  return {
    ...actual,
    useGatewaySettings: () => ({ data: undefined }),
  };
});
vi.mock("@/components/luchikey/account/supportQueries", () => ({
  useAnnouncements: () => ({
    data: [
      {
        id: 1,
        title: "Hello",
        content: "World",
        readAt: null,
        createdAt: "2026-12-01T00:00:00Z",
      },
    ],
  }),
}));

import { DeepLinkImportModal } from "@/components/DeepLinkImportModal";
import { DeepLinkImportDialog } from "@/components/DeepLinkImportDialog";
import { NoticeBell } from "@/components/luchikey/notices/NoticeBell";
import { EditionAboutSection } from "@/components/luchikey/EditionAboutSection";

function renderWithQuery(ui: ReactNode) {
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
  i18n.addResourceBundle(
    "zh-TW",
    "translation",
    EDITION_MESSAGES["zh-TW"],
    true,
    true,
  );
});

beforeEach(() => {
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
  deeplinkApi.peekPendingDeeplink.mockReset().mockResolvedValue(null);
  deeplinkApi.ackPendingDeeplink.mockReset().mockResolvedValue(undefined);
  deeplinkApi.importFromDeeplink.mockReset();
  settingsApi.openExternal.mockReset();
});

describe("Round-19 UX fixes", () => {
  it("uses flex-auto scrollable body in DeepLinkImportModal and shows inline error with retry", async () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/DeepLinkImportModal.tsx"),
      "utf8",
    );
    expect(source).toContain("min-h-0 flex-auto");
    expect(source).not.toContain("max-h-[60vh]");

    deeplinkApi.importFromDeeplink
      .mockRejectedValueOnce(new Error("Invalid scheme: expected 'luchikey'"))
      .mockResolvedValueOnce({ type: "provider", id: "p1" });

    const user = userEvent.setup();
    const onImported = vi.fn();
    renderWithQuery(
      <Dialog open>
        <DeepLinkImportModal
          request={{
            version: "v1",
            resource: "provider",
            app: "claude",
            name: "Demo",
            endpoint: "https://sub2api.luchikey.com",
            apiKey: "sk-demo-123456",
          }}
          activateAfterImport={false}
          onActivateAfterImportChange={vi.fn()}
          isImporting={false}
          onImportingChange={vi.fn()}
          onImported={onImported}
          onCancel={vi.fn()}
        />
      </Dialog>,
    );

    await user.click(screen.getByRole("button", { name: "deeplink.import" }));

    const alert = await screen.findByTestId("deeplink-import-error");
    expect(alert).toHaveTextContent(
      "深链接协议不受支持，请使用 luchikey:// 或 ccswitch:// 开头的链接。",
    );
    expect(onImported).not.toHaveBeenCalled();

    const retryBtn = screen.getByRole("button", { name: /重试|common\.retry/ });
    await user.click(retryBtn);

    await waitFor(() => {
      expect(onImported).toHaveBeenCalledTimes(1);
    });
  });

  it("localizes Rust deeplink parser errors in DeepLinkImportDialog across zh/zh-TW/en", async () => {
    const tZh = i18n.getFixedT("zh");
    const tEn = i18n.getFixedT("en");
    const tTw = i18n.getFixedT("zh-TW");
    expect(localizeDeeplinkError(tZh, "Missing 'app' parameter")).toBe(
      "深链接缺少目标应用或当前版本不支持该应用。",
    );
    expect(localizeDeeplinkError(tTw, "Unsupported protocol version: v2")).toBe(
      "深層連結協定版本不受支援，請升級用戶端或重新產生連結。",
    );
    expect(localizeDeeplinkError(tEn, "Invalid path: expected '/import'")).toBe(
      "Invalid deep link path. Check the import link and try again.",
    );
    expect(localizeDeeplinkError(tZh, "Some custom backend error")).toBe(
      "Some custom backend error",
    );

    deeplinkApi.peekPendingDeeplink.mockResolvedValueOnce({
      id: 7,
      link: {
        kind: "error",
        url: "bad://url",
        error: "Unsupported resource type: foo",
      },
    });
    renderWithQuery(<DeepLinkImportDialog />);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("deeplink.parseError", {
        description: "深链接缺少资源类型或类型不受支持。",
      });
    });
  });

  it("uses danger badge tokens in NoticeBell", () => {
    renderWithQuery(<NoticeBell />);
    const badge = screen.getByTestId("lk-notice-badge");
    expect(badge.className).toContain("bg-[var(--lk-danger)]");
    expect(badge.className).toContain("text-[var(--lk-page)]");
    expect(badge.className).toContain("-top-1");
  });

  it("catches openExternal failure when clicking upstream link in EditionAboutSection", async () => {
    settingsApi.openExternal.mockRejectedValueOnce(
      new Error("Browser unavailable"),
    );
    const user = userEvent.setup();
    renderWithQuery(<EditionAboutSection isPortable={false} />);

    const upstreamBtn = screen.getByRole("button", {
      name: /GitHub|upstream|源码|开源|luchikey\.about\.viewUpstream/i,
    });
    await user.click(upstreamBtn);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
    });
  });
});
