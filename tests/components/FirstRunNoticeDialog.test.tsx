import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../msw/server";
import { FirstRunNoticeDialog } from "@/components/FirstRunNoticeDialog";

const { getVersion } = vi.hoisted(() => ({
  getVersion: vi.fn().mockResolvedValue("1.0.5"),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion,
}));

describe("FirstRunNoticeDialog", () => {
  it("displays an alert error and preserves retry when saving settings fails", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    server.use(
      http.post("http://tauri.local/get_settings", () =>
        HttpResponse.json({
          firstRunNoticeConfirmed: false,
          showInTray: true,
          minimizeToTrayOnClose: true,
        }),
      ),
      http.post("http://tauri.local/save_settings", () =>
        HttpResponse.json({ message: "disk read-only" }, { status: 500 }),
      ),
    );

    render(
      <QueryClientProvider client={client}>
        <FirstRunNoticeDialog />
      </QueryClientProvider>,
    );

    const confirmBtn = await screen.findByRole("button", {
      name: "firstRunNotice.confirm",
    });
    await user.click(confirmBtn);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("disk read-only");
    await waitFor(() => expect(confirmBtn).not.toBeDisabled());

    consoleError.mockRestore();
  });

  it("atomically sets codexAutoLocalRoutingPending and localRoutingNoticeConfirmed on fresh install when LuchiKey shell is enabled", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let savedPayload: Record<string, unknown> | undefined;

    server.use(
      http.post("http://tauri.local/get_settings", () =>
        HttpResponse.json({
          firstRunNoticeConfirmed: false,
          showInTray: true,
          minimizeToTrayOnClose: true,
        }),
      ),
      http.post("http://tauri.local/save_settings", async ({ request }) => {
        const body = (await request.json()) as {
          settings: Record<string, unknown>;
        };
        savedPayload = body.settings;
        return HttpResponse.json(true);
      }),
    );

    vi.resetModules();
    vi.doMock("@/config/edition", async () => {
      const actual =
        await vi.importActual<typeof import("@/config/edition")>(
          "@/config/edition",
        );
      return { ...actual, LUCHIKEY_SHELL_ENABLED: true };
    });

    try {
      const { FirstRunNoticeDialog: ShellFirstRunDialog } = await import(
        "@/components/FirstRunNoticeDialog"
      );
      render(
        <QueryClientProvider client={client}>
          <ShellFirstRunDialog />
        </QueryClientProvider>,
      );

      const confirmBtn = await screen.findByRole("button", {
        name: "firstRunNotice.confirm",
      });
      await user.click(confirmBtn);

      await waitFor(() => {
        expect(savedPayload).toBeDefined();
      });
      expect(savedPayload).toMatchObject({
        firstRunNoticeConfirmed: true,
        newLayoutNoticeConfirmed: true,
        codexAutoLocalRoutingPending: true,
        localRoutingNoticeConfirmed: true,
      });
    } finally {
      vi.doUnmock("@/config/edition");
      vi.resetModules();
    }
  });
});
