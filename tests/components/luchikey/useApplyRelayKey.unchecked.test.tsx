import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const relay = vi.hoisted(() => ({
  checkRelayKey: vi.fn(),
  applyRelayKey: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }),
}));
vi.mock("@/lib/luchikey/relay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/luchikey/relay")>()),
  ...relay,
}));
vi.mock("@/lib/toast", () => ({
  toast,
  showScopedSuccess: (_app: string, msg: string, opts?: unknown) =>
    toast.success(msg, opts),
}));

import { useApplyRelayKey } from "@/components/luchikey/useRelayActions";

const UNCHECKED = "luchikey.relayFlows.uncheckedKey";

async function apply() {
  const client = new QueryClient();
  const { result } = renderHook(() => useApplyRelayKey(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return result.current({
    apiKey: "sk-test-fixture",
    apps: ["codex"],
    baseUrl: "https://sub2api.luchi.cc/v1",
  });
}

describe("useApplyRelayKey when the key could not be checked", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    relay.applyRelayKey.mockResolvedValue([{ appId: "codex", ok: true }]);
  });

  it("says the key was saved unchecked after a network failure", async () => {
    relay.checkRelayKey.mockResolvedValue({ status: "error", message: "dns" });
    await apply();
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.warning).toHaveBeenCalledWith(UNCHECKED, expect.anything());
  });

  it("stays quiet when the key was checked, or when nothing was saved", async () => {
    relay.checkRelayKey.mockResolvedValue({
      status: "ok",
      models: [],
      apps: ["codex"],
    });
    await apply();
    relay.checkRelayKey.mockResolvedValue({ status: "error", message: "dns" });
    relay.applyRelayKey.mockResolvedValue([
      { appId: "codex", ok: false, error: "disk full" },
    ]);
    await apply();
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
