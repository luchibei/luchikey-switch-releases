import { useState } from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import "@testing-library/jest-dom";

import EndpointSpeedTest from "@/components/providers/forms/EndpointSpeedTest";
import { useSpeedTestEndpoints } from "@/components/providers/forms/hooks/useSpeedTestEndpoints";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts?.url ? `${key}:${String(opts.url)}` : key,
  }),
}));

const { vscodeApiMock } = vi.hoisted(() => ({
  vscodeApiMock: {
    getCustomEndpoints: vi.fn(),
    addCustomEndpoint: vi.fn(),
    removeCustomEndpoint: vi.fn(),
    testApiEndpoints: vi.fn(),
  },
}));

vi.mock("@/lib/api/vscode", () => ({
  vscodeApi: vscodeApiMock,
}));

vi.mock("@/components/common/FullScreenPanel", () => ({
  FullScreenPanel: ({
    isOpen,
    title,
    onClose,
    footer,
    children,
  }: {
    isOpen: boolean;
    title: string;
    onClose: () => void;
    footer: React.ReactNode;
    children: React.ReactNode;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        <button type="button" onClick={onClose}>
          panel-close
        </button>
        {children}
        <div>{footer}</div>
      </div>
    ) : null,
}));

describe("EndpointSpeedTest", () => {
  beforeEach(() => {
    vscodeApiMock.getCustomEndpoints.mockReset();
    vscodeApiMock.addCustomEndpoint.mockReset();
    vscodeApiMock.removeCustomEndpoint.mockReset();
    vscodeApiMock.testApiEndpoints.mockReset();

    vscodeApiMock.getCustomEndpoints.mockResolvedValue([]);
    vscodeApiMock.addCustomEndpoint.mockResolvedValue(undefined);
    vscodeApiMock.removeCustomEndpoint.mockResolvedValue(undefined);
    vscodeApiMock.testApiEndpoints.mockResolvedValue([]);
  });

  it("does not re-fetch or resurrect deleted custom endpoints in edit mode when selecting another endpoint or when initialEndpoints updates", async () => {
    vscodeApiMock.getCustomEndpoints.mockResolvedValue([
      { url: "https://a.example.com", addedAt: 1 },
      { url: "https://b.example.com", addedAt: 2 },
    ]);

    const onCommittedChange = vi.fn();
    const onClose = vi.fn();

    function EditModeHarness() {
      const [baseUrl, setBaseUrl] = useState("https://a.example.com");
      const [autoSelect, setAutoSelect] = useState(true);
      const initialEndpoints = useSpeedTestEndpoints({
        appId: "claude",
        selectedPresetId: null,
        presetEntries: [],
        baseUrl,
        codexBaseUrl: "",
        initialData: {
          settingsConfig: {
            env: { ANTHROPIC_BASE_URL: "https://preset.example.com" },
          },
        },
      });

      return (
        <EndpointSpeedTest
          appId="claude"
          providerId="prov-1"
          value={baseUrl}
          onChange={(url) => {
            setBaseUrl(url);
            onCommittedChange(url);
          }}
          // Pass a fresh array identity on every render to verify loadCustomEndpoints stays decoupled
          initialEndpoints={[...initialEndpoints]}
          visible
          onClose={onClose}
          autoSelect={autoSelect}
          onAutoSelectChange={setAutoSelect}
        />
      );
    }

    render(<EditModeHarness />);

    await screen.findByText("https://b.example.com");
    expect(vscodeApiMock.getCustomEndpoints).toHaveBeenCalledTimes(1);

    // Delete saved custom endpoint B
    fireEvent.click(
      screen.getByRole("button", {
        name: "endpointTest.removeEndpoint:https://b.example.com",
      }),
    );
    expect(screen.queryByText("https://b.example.com")).not.toBeInTheDocument();

    // Select another endpoint and force parent re-render with a fresh initialEndpoints array
    fireEvent.click(screen.getByText("https://preset.example.com"));
    fireEvent.click(screen.getByRole("checkbox"));

    // Must not re-fetch DB endpoints, resurrect B, or eagerly mutate parent baseUrl before Save
    expect(vscodeApiMock.getCustomEndpoints).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("https://b.example.com")).not.toBeInTheDocument();
    expect(onCommittedChange).not.toHaveBeenCalled();

    // Save persists the deletion and commits the selected URL
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => {
      expect(vscodeApiMock.removeCustomEndpoint).toHaveBeenCalledWith(
        "claude",
        "prov-1",
        "https://b.example.com",
      );
    });
    expect(vscodeApiMock.addCustomEndpoint).not.toHaveBeenCalled();
    expect(onCommittedChange).toHaveBeenCalledWith(
      "https://preset.example.com",
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cleanly reverts selection and deletions when clicking Cancel in edit mode", async () => {
    vscodeApiMock.getCustomEndpoints.mockResolvedValue([
      { url: "https://a.example.com", addedAt: 1 },
      { url: "https://b.example.com", addedAt: 2 },
    ]);

    const onChange = vi.fn();
    const onClose = vi.fn();

    render(
      <EndpointSpeedTest
        appId="claude"
        providerId="prov-1"
        value="https://a.example.com"
        onChange={onChange}
        initialEndpoints={[{ url: "https://a.example.com", isCustom: false }]}
        visible
        onClose={onClose}
        autoSelect={false}
        onAutoSelectChange={vi.fn()}
      />,
    );

    await screen.findByText("https://b.example.com");
    expect(vscodeApiMock.getCustomEndpoints).toHaveBeenCalledTimes(1);

    // Delete the currently selected endpoint A (local selection falls back to B)
    fireEvent.click(
      screen.getByRole("button", {
        name: "endpointTest.removeEndpoint:https://a.example.com",
      }),
    );
    expect(screen.queryByText("https://a.example.com")).not.toBeInTheDocument();
    expect(vscodeApiMock.getCustomEndpoints).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();

    // Cancel must not call onChange or touch DB
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));

    expect(onChange).not.toHaveBeenCalled();
    expect(vscodeApiMock.removeCustomEndpoint).not.toHaveBeenCalled();
    expect(vscodeApiMock.addCustomEndpoint).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("buffers autoSelect speed-test selection until Save so Cancel reverts it", async () => {
    vscodeApiMock.testApiEndpoints.mockResolvedValue([
      { url: "https://a.example.com", latency: 420 },
      { url: "https://fast.example.com", latency: 45 },
    ]);

    const onChange = vi.fn();
    const onClose = vi.fn();

    render(
      <EndpointSpeedTest
        appId="claude"
        value="https://a.example.com"
        onChange={onChange}
        initialEndpoints={[
          { url: "https://a.example.com", isCustom: false },
          { url: "https://fast.example.com", isCustom: false },
        ]}
        visible
        onClose={onClose}
        autoSelect
        onAutoSelectChange={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "endpointTest.testSpeed" }),
    );
    await screen.findByText("45ms");

    // autoSelect must not mutate parent before Save
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("buffers create-mode custom endpoints and selection until Save", () => {
    const onChange = vi.fn();
    const onCustomEndpointsChange = vi.fn();
    const onClose = vi.fn();

    const { unmount } = render(
      <EndpointSpeedTest
        appId="claude"
        value="https://a.example.com"
        onChange={onChange}
        initialEndpoints={[{ url: "https://a.example.com", isCustom: false }]}
        visible
        onClose={onClose}
        autoSelect={false}
        onAutoSelectChange={vi.fn()}
        onCustomEndpointsChange={onCustomEndpointsChange}
      />,
    );

    fireEvent.change(
      screen.getByPlaceholderText("endpointTest.addEndpointPlaceholder"),
      { target: { value: "https://new.example.com" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "common.add" }));
    fireEvent.click(screen.getByText("https://new.example.com"));

    // Cancel must not leak draft endpoints or URL selection
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(onCustomEndpointsChange).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();

    // Save commits both custom endpoints and selected URL
    render(
      <EndpointSpeedTest
        appId="claude"
        value="https://a.example.com"
        onChange={onChange}
        initialEndpoints={[{ url: "https://a.example.com", isCustom: false }]}
        visible
        onClose={onClose}
        autoSelect={false}
        onAutoSelectChange={vi.fn()}
        onCustomEndpointsChange={onCustomEndpointsChange}
      />,
    );

    fireEvent.change(
      screen.getByPlaceholderText("endpointTest.addEndpointPlaceholder"),
      { target: { value: "https://new.example.com" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "common.add" }));
    fireEvent.click(screen.getByText("https://new.example.com"));
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    expect(onCustomEndpointsChange).toHaveBeenCalledWith([
      "https://new.example.com",
    ]);
    expect(onChange).toHaveBeenCalledWith("https://new.example.com");
  });

  it("does not autoSelect an endpoint removed mid-test when speed test resolves (C4-FE-P2-2)", async () => {
    let resolveTest!: (
      value: Array<{ url: string; latency: number | null }>,
    ) => void;
    vscodeApiMock.testApiEndpoints.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTest = resolve;
        }),
    );

    const onChange = vi.fn();
    const onClose = vi.fn();

    render(
      <EndpointSpeedTest
        appId="claude"
        value="https://initial.example.com"
        onChange={onChange}
        initialEndpoints={[
          { url: "https://initial.example.com", isCustom: false },
          { url: "https://fast.example.com", isCustom: true },
          { url: "https://second.example.com", isCustom: false },
        ]}
        visible
        onClose={onClose}
        autoSelect
        onAutoSelectChange={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "endpointTest.testSpeed" }),
    );
    expect(vscodeApiMock.testApiEndpoints).toHaveBeenCalledTimes(1);

    // Delete the fastest endpoint while the speed test is still in flight
    fireEvent.click(
      screen.getByRole("button", {
        name: "endpointTest.removeEndpoint:https://fast.example.com",
      }),
    );
    expect(
      screen.queryByText("https://fast.example.com"),
    ).not.toBeInTheDocument();

    // Resolve test where the deleted endpoint would have been the fastest
    resolveTest([
      { url: "https://fast.example.com", latency: 40 },
      { url: "https://second.example.com", latency: 120 },
      { url: "https://initial.example.com", latency: 300 },
    ]);

    await screen.findByText("120ms");
    expect(
      screen.queryByText("https://fast.example.com"),
    ).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();

    // Save must commit the fastest remaining endpoint, never the deleted URL
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    expect(onChange).toHaveBeenCalledWith("https://second.example.com");
    expect(onChange).not.toHaveBeenCalledWith("https://fast.example.com");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps fallback selection when the only successful endpoint was removed mid-test (C4-FE-P2-2)", async () => {
    let resolveTest!: (
      value: Array<{ url: string; latency: number | null; error?: string }>,
    ) => void;
    vscodeApiMock.testApiEndpoints.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTest = resolve;
        }),
    );

    const onChange = vi.fn();
    const onClose = vi.fn();

    render(
      <EndpointSpeedTest
        appId="claude"
        value="https://fast.example.com"
        onChange={onChange}
        initialEndpoints={[
          { url: "https://fast.example.com", isCustom: true },
          { url: "https://fallback.example.com", isCustom: false },
        ]}
        visible
        onClose={onClose}
        autoSelect
        onAutoSelectChange={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "endpointTest.testSpeed" }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "endpointTest.removeEndpoint:https://fast.example.com",
      }),
    );

    // Only the deleted endpoint succeeds; remaining endpoint fails
    resolveTest([
      { url: "https://fast.example.com", latency: 35 },
      { url: "https://fallback.example.com", latency: null, error: "timeout" },
    ]);

    await screen.findByText("endpointTest.failed");
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    expect(onChange).toHaveBeenCalledWith("https://fallback.example.com");
    expect(onChange).not.toHaveBeenCalledWith("https://fast.example.com");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("displays localized speedtest error details and dead-proxy direct bypass hint (M3-03)", async () => {
    vscodeApiMock.testApiEndpoints.mockResolvedValueOnce([
      {
        url: "https://ok.example.com",
        latency: 48,
        status: 200,
        bypassedDeadProxy: true,
      },
      {
        url: "https://broken.example.com",
        latency: null,
        error: "DNS 解析失败：无法解析域名 broken.example.com",
      },
    ]);

    render(
      <EndpointSpeedTest
        appId="claude"
        value="https://ok.example.com"
        onChange={vi.fn()}
        initialEndpoints={[
          { url: "https://ok.example.com", isCustom: false },
          { url: "https://broken.example.com", isCustom: false },
        ]}
        visible
        onClose={vi.fn()}
        autoSelect={false}
        onAutoSelectChange={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "endpointTest.testSpeed" }),
    );

    expect(
      await screen.findByTestId("endpoint-speedtest-dead-proxy-hint"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("endpoint-speedtest-direct-badge"),
    ).toBeInTheDocument();
    const errorBox = screen.getByTestId("endpoint-speedtest-error");
    expect(errorBox).toHaveAttribute(
      "title",
      "DNS 解析失败：无法解析域名 broken.example.com",
    );
    expect(errorBox).toHaveTextContent(
      "DNS 解析失败：无法解析域名 broken.example.com",
    );
  });

  it("passes the form's provider proxy to the speed test", async () => {
    vscodeApiMock.testApiEndpoints.mockReset();
    vscodeApiMock.testApiEndpoints.mockResolvedValue([
      { url: "https://api.example.com", latency: 42, status: 200 },
    ]);

    render(
      <EndpointSpeedTest
        appId="claude"
        value="https://api.example.com"
        onChange={vi.fn()}
        initialEndpoints={[{ url: "https://api.example.com" }]}
        visible
        onClose={vi.fn()}
        autoSelect={false}
        onAutoSelectChange={vi.fn()}
        proxyUrl=" socks5://127.0.0.1:1080 "
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "endpointTest.testSpeed" }),
    );

    await waitFor(() =>
      expect(vscodeApiMock.testApiEndpoints).toHaveBeenCalled(),
    );
    expect(vscodeApiMock.testApiEndpoints).toHaveBeenCalledWith(
      ["https://api.example.com"],
      expect.objectContaining({ proxyUrl: "socks5://127.0.0.1:1080" }),
    );
  });

  it("omits a blank provider proxy", async () => {
    vscodeApiMock.testApiEndpoints.mockReset();
    vscodeApiMock.testApiEndpoints.mockResolvedValue([
      { url: "https://api.example.com", latency: 42, status: 200 },
    ]);

    render(
      <EndpointSpeedTest
        appId="claude"
        value="https://api.example.com"
        onChange={vi.fn()}
        initialEndpoints={[{ url: "https://api.example.com" }]}
        visible
        onClose={vi.fn()}
        autoSelect={false}
        onAutoSelectChange={vi.fn()}
        proxyUrl="   "
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "endpointTest.testSpeed" }),
    );

    await waitFor(() =>
      expect(vscodeApiMock.testApiEndpoints).toHaveBeenCalled(),
    );
    expect(
      vscodeApiMock.testApiEndpoints.mock.calls[0][1].proxyUrl,
    ).toBeUndefined();
  });
});
