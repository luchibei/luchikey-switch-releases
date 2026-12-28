const reportFrontendError = vi.hoisted(() => vi.fn());

vi.mock("@/lib/frontendLogger", () => ({
  reportFrontendError,
}));

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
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
  beforeEach(() => {
    localStorage.setItem("language", "zh");
  });

  afterEach(() => {
    localStorage.removeItem("language");
  });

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

  it('renders locale-aware non-empty recovery copy on surface="tray" before i18n is initialized (C4-VIS-P1-1)', async () => {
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

    const initializedDescriptor = Object.getOwnPropertyDescriptor(
      i18n,
      "isInitialized",
    );
    const originalT = i18n.t;
    const savedLanguage = localStorage.getItem("language");

    try {
      Object.defineProperty(i18n, "isInitialized", {
        configurable: true,
        get: () => false,
      });
      i18n.t = (() => undefined) as unknown as typeof i18n.t;

      // Chinese cold-boot tray crash
      localStorage.setItem("language", "zh");
      const { container, unmount } = render(
        <FrontendErrorBoundary surface="tray">
          <ThrowingChild />
        </FrontendErrorBoundary>,
      );

      const zhHeading = container.querySelector("h1");
      const zhParagraph = container.querySelector("p");
      expect(zhHeading?.textContent?.trim()).toBe("界面遇到了问题");
      expect(zhParagraph?.textContent?.trim().length).toBeGreaterThan(0);
      expect(
        screen.getByRole("button", { name: "重新加载界面" }),
      ).toBeInTheDocument();
      const zhCloseBtn = screen.getByRole("button", { name: "关闭" });
      expect(zhCloseBtn).toBeInTheDocument();
      await user.click(zhCloseBtn);
      await waitFor(() => expect(hideSpy).toHaveBeenCalledTimes(1));
      unmount();

      // English cold-boot tray crash
      localStorage.setItem("language", "en");
      const enRender = render(
        <FrontendErrorBoundary surface="tray">
          <ThrowingChild />
        </FrontendErrorBoundary>,
      );

      const enHeading = enRender.container.querySelector("h1");
      const enParagraph = enRender.container.querySelector("p");
      expect(enHeading?.textContent?.trim()).toBe(
        "Something went wrong in the interface",
      );
      expect(enParagraph?.textContent?.trim().length).toBeGreaterThan(0);
      expect(
        screen.getByRole("button", { name: "Reload interface" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
      enRender.unmount();

      // Empty localStorage falls back to navigator.language
      localStorage.removeItem("language");
      const navLangDescriptor = Object.getOwnPropertyDescriptor(
        Navigator.prototype,
        "language",
      );
      Object.defineProperty(navigator, "language", {
        configurable: true,
        get: () => "zh-TW",
      });
      try {
        const twRender = render(
          <FrontendErrorBoundary surface="tray">
            <ThrowingChild />
          </FrontendErrorBoundary>,
        );
        expect(
          twRender.container.querySelector("h1")?.textContent?.trim(),
        ).toBe("介面遇到了問題");
        expect(
          screen.getByRole("button", { name: "重新載入介面" }),
        ).toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: "關閉" }),
        ).toBeInTheDocument();
        twRender.unmount();
      } finally {
        delete (navigator as unknown as Record<string, unknown>).language;
        if (navLangDescriptor) {
          Object.defineProperty(
            Navigator.prototype,
            "language",
            navLangDescriptor,
          );
        }
      }

      // Defensive fallback even when i18n.isInitialized is true but t() returns empty/undefined
      Object.defineProperty(i18n, "isInitialized", {
        configurable: true,
        get: () => true,
      });
      const fallbackRender = render(
        <FrontendErrorBoundary surface="tray">
          <ThrowingChild />
        </FrontendErrorBoundary>,
      );
      expect(
        fallbackRender.container.querySelector("h1")?.textContent?.trim()
          .length,
      ).toBeGreaterThan(0);
      expect(
        fallbackRender.container.querySelector("p")?.textContent?.trim().length,
      ).toBeGreaterThan(0);
      expect(screen.getAllByRole("button")).toHaveLength(2);
      for (const button of screen.getAllByRole("button")) {
        expect(button.textContent?.trim().length).toBeGreaterThan(0);
      }
      fallbackRender.unmount();
    } finally {
      i18n.t = originalT;
      if (initializedDescriptor) {
        Object.defineProperty(i18n, "isInitialized", initializedDescriptor);
      } else {
        delete (i18n as unknown as Record<string, unknown>).isInitialized;
      }
      if (savedLanguage === null) {
        localStorage.removeItem("language");
      } else {
        localStorage.setItem("language", savedLanguage);
      }
      consoleError.mockRestore();
    }
  });
});
