import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { RoutingSection } from "@/components/settings/sections/RoutingSection";
import type { GlobalProxyConfig } from "@/types/proxy";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

const { proxyApiMock } = vi.hoisted(() => ({
  proxyApiMock: {
    getProxyStatus: vi.fn(),
    getGlobalProxyConfig: vi.fn(),
    updateGlobalProxyConfig: vi.fn(),
    startProxyServer: vi.fn(),
    getProxyClientHost: vi.fn(),
    setProxyClientHost: vi.fn(),
    getAppMode: vi.fn(),
  },
}));

vi.mock("@/lib/api/proxy", () => ({
  proxyApi: proxyApiMock,
}));

vi.mock("@/hooks/useProxyStatus", () => ({
  useProxyStatus: () => ({
    startProxyServer: vi.fn(),
    stopProxyServer: vi.fn(),
    stopWithRestore: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/components/proxy/AutoFailoverConfigPanel", () => ({
  AutoFailoverConfigPanel: () => <div data-testid="auto-failover-panel" />,
}));

vi.mock("@/components/settings/RectifierConfigPanel", () => ({
  RectifierConfigPanel: () => <div data-testid="rectifier-panel" />,
}));

function renderRoutingSection() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <RoutingSection onOpenApp={vi.fn()} />
    </QueryClientProvider>,
  );
}

describe("RoutingSection", () => {
  let currentConfig: GlobalProxyConfig;

  beforeEach(() => {
    currentConfig = {
      proxyEnabled: false,
      listenAddress: "127.0.0.2",
      listenPort: 16000,
      enableLogging: false,
    };

    proxyApiMock.getProxyStatus.mockReset();
    proxyApiMock.getGlobalProxyConfig.mockReset();
    proxyApiMock.updateGlobalProxyConfig.mockReset();
    proxyApiMock.startProxyServer.mockReset();
    proxyApiMock.getProxyClientHost.mockReset();
    proxyApiMock.setProxyClientHost.mockReset();
    proxyApiMock.getAppMode.mockReset();

    proxyApiMock.getProxyStatus.mockResolvedValue({
      running: false,
      address: "127.0.0.1",
      port: 15721,
      active_connections: 0,
      total_requests: 0,
      success_requests: 0,
      failed_requests: 0,
      success_rate: 0,
      uptime_seconds: 0,
      current_provider: null,
      current_provider_id: null,
      last_request_at: null,
      last_error: null,
      failover_count: 0,
      active_targets: [],
    });
    proxyApiMock.getGlobalProxyConfig.mockImplementation(async () => ({
      ...currentConfig,
    }));
    proxyApiMock.getProxyClientHost.mockResolvedValue("");
    proxyApiMock.getAppMode.mockResolvedValue({
      mode: "direct",
      routeProviderId: null,
    });
  });

  it("preserves unsaved listen address/port edits and does not spin Save & Restart while toggling request logging", async () => {
    let resolveLoggingSave!: () => void;
    let resolveListenSave!: () => void;

    proxyApiMock.updateGlobalProxyConfig
      .mockImplementationOnce(
        (next: GlobalProxyConfig) =>
          new Promise<void>((resolve) => {
            resolveLoggingSave = () => {
              currentConfig = { ...next };
              resolve();
            };
          }),
      )
      .mockImplementationOnce(
        (next: GlobalProxyConfig) =>
          new Promise<void>((resolve) => {
            resolveListenSave = () => {
              currentConfig = { ...next };
              resolve();
            };
          }),
      );

    renderRoutingSection();

    const addressInput = (await screen.findByDisplayValue(
      "127.0.0.2",
    )) as HTMLInputElement;
    const portInput = screen.getByDisplayValue("16000") as HTMLInputElement;
    const saveButton = screen.getByRole("button", {
      name: "routingSettings.saveAndRestart",
    });
    const loggingSwitch = screen.getByRole("switch", {
      name: "routingSettings.logging",
    });
    await waitFor(() => {
      expect(loggingSwitch).not.toBeDisabled();
    });

    // Make unsaved edits to listen address & port
    fireEvent.change(addressInput, { target: { value: "0.0.0.0" } });
    fireEvent.change(portInput, { target: { value: "18080" } });
    expect(saveButton).not.toBeDisabled();

    // Flip request logging switch while listen edits remain unsaved
    fireEvent.click(loggingSwitch);

    await waitFor(() => {
      expect(proxyApiMock.updateGlobalProxyConfig).toHaveBeenCalledTimes(1);
    });

    // While logging mutation is in flight:
    // 1. Logging switch is disabled
    expect(loggingSwitch).toBeDisabled();
    // 2. Save & Restart button does NOT spin or disable
    expect(saveButton).not.toBeDisabled();
    expect(saveButton.querySelector("svg")).toBeNull();
    // 3. Logging payload keeps server's saved listen address/port and only flips enableLogging
    expect(proxyApiMock.updateGlobalProxyConfig).toHaveBeenCalledWith({
      proxyEnabled: false,
      listenAddress: "127.0.0.2",
      listenPort: 16000,
      enableLogging: true,
    });

    // Complete logging save -> React Query invalidates & refetches config with new object reference
    resolveLoggingSave();

    await waitFor(() => {
      expect(loggingSwitch).toHaveAttribute("aria-checked", "true");
      expect(loggingSwitch).not.toBeDisabled();
    });

    // Unsaved listen address & port edits must still be intact
    expect(addressInput.value).toBe("0.0.0.0");
    expect(portInput.value).toBe("18080");
    expect(saveButton).not.toBeDisabled();

    // Now clicking Save & Restart spins only the Save & Restart button and persists the edited listen values
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(saveButton).toBeDisabled();
      expect(saveButton.querySelector("svg")).not.toBeNull();
    });
    expect(loggingSwitch).not.toBeDisabled();
    expect(proxyApiMock.updateGlobalProxyConfig).toHaveBeenLastCalledWith({
      proxyEnabled: false,
      listenAddress: "0.0.0.0",
      listenPort: 18080,
      enableLogging: true,
    });

    resolveListenSave();

    await waitFor(() => {
      expect(saveButton.querySelector("svg")).toBeNull();
      expect(saveButton).toBeDisabled();
    });
  });

  it("displays translated status.last_error and offers one-click free-port switch on port bind errors", async () => {
    proxyApiMock.getProxyStatus.mockResolvedValue({
      running: false,
      address: "127.0.0.1",
      port: 15721,
      active_connections: 0,
      total_requests: 0,
      success_requests: 0,
      failed_requests: 0,
      success_rate: 0,
      uptime_seconds: 0,
      current_provider: null,
      current_provider_id: null,
      last_request_at: null,
      last_error: "BindFailed: 127.0.0.1:15721 (os error 10048)",
      failover_count: 0,
      active_targets: [],
    });
    currentConfig.listenPort = 15721;
    proxyApiMock.updateGlobalProxyConfig.mockResolvedValue(undefined);
    proxyApiMock.startProxyServer.mockResolvedValue({
      address: "127.0.0.1",
      port: 15722,
      started_at: "2026-12-29T00:00:00Z",
    });

    renderRoutingSection();
    const errorBox = await screen.findByTestId("routing-last-error");
    expect(errorBox).toHaveTextContent("15721");
    expect(errorBox).toHaveTextContent("占用");

    const switchBtn = screen.getByTestId("routing-switch-free-port");
    fireEvent.click(switchBtn);

    await waitFor(() =>
      expect(proxyApiMock.updateGlobalProxyConfig).toHaveBeenCalledWith(
        expect.objectContaining({ listenPort: 15722 }),
      ),
    );
    expect(proxyApiMock.startProxyServer).toHaveBeenCalledTimes(1);
  });
});
