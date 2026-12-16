import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { server } from "../msw/server";

vi.mock("@/config/edition", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/edition")>();
  return {
    ...actual,
    EDITION: {
      ...actual.EDITION,
      selfUpdateEnabled: true,
    },
  };
});

import { DatabaseUpgrade } from "@/components/DatabaseUpgrade";

describe("DatabaseUpgrade", () => {
  it("switches to manualUpgrade for portable builds without checking auto update", async () => {
    const checkUpdateSpy = vi.fn();
    server.use(
      http.post("http://tauri.local/is_portable_mode", () =>
        HttpResponse.json(true),
      ),
      http.post("http://tauri.local/check_app_update_available", () => {
        checkUpdateSpy();
        return HttpResponse.json("9.9.9");
      }),
    );

    render(
      <DatabaseUpgrade
        payload={{
          db_version: 99,
          supported_version: 10,
        }}
      />,
    );

    expect(
      await screen.findByText(/需要下载新版客户端|dbUpgrade\.manualTitle/),
    ).toBeInTheDocument();
    await waitFor(() => expect(checkUpdateSpy).not.toHaveBeenCalled());
  });
});
