const reportFrontendError = vi.hoisted(() => vi.fn());

vi.mock("@/lib/frontendLogger", () => ({
  reportFrontendError,
}));

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { FrontendErrorBoundary } from "@/components/FrontendErrorBoundary";
import { server } from "../msw/server";

function ThrowingChild({
  shouldThrow = true,
}: {
  shouldThrow?: boolean;
}): React.ReactNode {
  if (shouldThrow) {
    throw new Error("sensitive render failure");
  }
  return <div>ok</div>;
}

describe("FrontendErrorBoundary", () => {
  it("reports render failures and replaces the broken tree", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    render(
      <FrontendErrorBoundary>
        <ThrowingChild />
      </FrontendErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "重新加载界面" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "导出诊断包" }),
    ).toBeInTheDocument();
    expect(reportFrontendError).toHaveBeenCalledWith(
      "react.error_boundary",
      expect.objectContaining({ message: "sensitive render failure" }),
      expect.any(String),
    );

    consoleError.mockRestore();
  });

  it("exports diagnostic bundle from the crash recovery card", async () => {
    const user = userEvent.setup();
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const spy = vi.fn();
    server.use(
      http.post("http://tauri.local/export_diagnostic_bundle", () => {
        spy();
        return HttpResponse.json("C:\\tmp\\luchikey-diag.zip");
      }),
    );

    render(
      <FrontendErrorBoundary>
        <ThrowingChild />
      </FrontendErrorBoundary>,
    );

    await user.click(screen.getByRole("button", { name: "导出诊断包" }));

    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText(/C:\\tmp\\luchikey-diag\.zip/),
    ).toBeInTheDocument();

    consoleError.mockRestore();
  });

  it('omits WindowControls and export_diagnostic_bundle on surface="tray" and hides via tray_panel_hide (C3-BLD-05)', async () => {
    const user = userEvent.setup();
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const hideSpy = vi.fn();
    server.use(
      http.post("http://tauri.local/tray_panel_hide", () => {
        hideSpy();
        return HttpResponse.json(null);
      }),
    );

    const { container } = render(
      <FrontendErrorBoundary surface="tray">
        <ThrowingChild />
      </FrontendErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "重新加载界面" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "导出诊断包" }),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector('[data-tauri-drag-region="true"]'),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(hideSpy).toHaveBeenCalledTimes(1));

    consoleError.mockRestore();
  });
});
