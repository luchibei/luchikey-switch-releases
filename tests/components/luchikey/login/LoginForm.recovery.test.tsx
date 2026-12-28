import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  AGREEMENT,
  SIGNED_OUT,
  gatewaySettings,
  relayError,
} from "./authFixtures";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  loginAgreement: vi.fn(),
  captcha: vi.fn(),
  login: vi.fn(),
  setPreferredOrigin: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({
  publicSettings: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { LoginForm } from "@/components/luchikey/login/LoginForm";
import { relayQueryKeys } from "@/components/luchikey/account/queries";

function makeClient(preferredOrigin: string | null = null) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 60_000 } },
  });
  qc.setQueryData(relayQueryKeys.status, {
    ...SIGNED_OUT,
    preferredOrigin,
    effectiveOrigin: preferredOrigin ?? "https://luchikeyai.com",
    availableOrigins: [
      "https://luchikeyai.com",
      "https://sub2api.luchikey.com",
    ],
  });
  return qc;
}

function renderLoginForm(
  qc: QueryClient,
  { onOpenProxy }: { onOpenProxy?: () => void } = {},
) {
  return render(
    <QueryClientProvider client={qc}>
      <LoginForm
        onSignedIn={vi.fn()}
        onForgot={vi.fn()}
        onOpenProxy={onOpenProxy}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("luchikey-login-agreement", "r1");
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_OUT);
  relayAccountApi.loginAgreement.mockReset().mockResolvedValue(AGREEMENT);
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap_1",
    imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    expiresIn: 300,
  });
  relayAccountApi.login.mockReset();
  relayAccountApi.setPreferredOrigin.mockReset().mockResolvedValue({
    ...SIGNED_OUT,
    preferredOrigin: null,
    effectiveOrigin: "https://luchikeyai.com",
    availableOrigins: [
      "https://luchikeyai.com",
      "https://sub2api.luchikey.com",
    ],
  });
  usageApi.publicSettings.mockReset().mockResolvedValue(gatewaySettings());
});

describe("LoginForm mirror escape and synchronized prereq retries", () => {
  it("shows 1-click auto-mirror button on captcha error when pinned, and hides it when auto", async () => {
    const user = userEvent.setup();
    relayAccountApi.captcha.mockRejectedValue(relayError("network", "NETWORK"));

    const pinnedClient = makeClient("https://sub2api.luchikey.com");
    const { unmount } = renderLoginForm(pinnedClient, {
      onOpenProxy: vi.fn(),
    });

    const autoBtn = await screen.findByTestId("lk-login-captcha-auto-mirror");
    expect(autoBtn).toHaveTextContent("切回自动选线");
    expect(screen.getByRole("button", { name: "检查代理设置" })).toBeTruthy();

    await user.click(autoBtn);
    await waitFor(() =>
      expect(relayAccountApi.setPreferredOrigin).toHaveBeenCalledWith(null),
    );
    unmount();

    const autoClient = makeClient(null);
    renderLoginForm(autoClient, { onOpenProxy: vi.fn() });
    await screen.findByRole("button", { name: "检查代理设置" });
    expect(screen.queryByTestId("lk-login-captcha-auto-mirror")).toBeNull();
  });

  it("shows 1-click auto-mirror button on submit network error when pinned", async () => {
    const user = userEvent.setup();
    relayAccountApi.login.mockRejectedValue(relayError("timeout", "TIMEOUT"));

    const pinnedClient = makeClient("https://sub2api.luchikey.com");
    renderLoginForm(pinnedClient, { onOpenProxy: vi.fn() });

    await user.type(await screen.findByLabelText("邮箱"), "user@example.com");
    await user.type(screen.getByLabelText("密码"), "pw");
    await user.type(screen.getByLabelText("验证码"), "ab12");
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
    await user.click(screen.getByRole("button", { name: "登录" }));

    const autoBtn = await screen.findByTestId("lk-login-submit-auto-mirror");
    expect(autoBtn).toHaveTextContent("切回自动选线");
    expect(screen.getByRole("button", { name: "检查代理设置" })).toBeTruthy();

    await user.click(autoBtn);
    await waitFor(() =>
      expect(relayAccountApi.setPreferredOrigin).toHaveBeenCalledWith(null),
    );
  });

  it("refetches failed agreement and publicSettings when clicking captcha refresh", async () => {
    const user = userEvent.setup();
    relayAccountApi.captcha.mockRejectedValueOnce(
      relayError("network", "NETWORK"),
    );
    relayAccountApi.loginAgreement.mockRejectedValueOnce(
      relayError("timeout", "TIMEOUT"),
    );
    usageApi.publicSettings.mockRejectedValueOnce(
      relayError("timeout", "TIMEOUT"),
    );

    const qc = makeClient(null);
    renderLoginForm(qc);

    const captchaRetry = await screen.findByRole("button", {
      name: "验证码没加载出来，点这里重试",
    });
    await screen.findByRole("button", {
      name: "协议没加载出来，请检查网络后重试",
    });

    await waitFor(() => {
      expect(qc.getQueryState(relayQueryKeys.publicSettings)?.status).toBe(
        "error",
      );
    });

    relayAccountApi.captcha.mockResolvedValueOnce({
      captchaId: "cap_2",
      imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      expiresIn: 300,
    });
    relayAccountApi.loginAgreement.mockResolvedValueOnce(AGREEMENT);
    usageApi.publicSettings.mockResolvedValueOnce(gatewaySettings());

    await user.click(captchaRetry);

    await waitFor(() => {
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(2);
      expect(relayAccountApi.loginAgreement).toHaveBeenCalledTimes(2);
      expect(usageApi.publicSettings).toHaveBeenCalledTimes(2);
    });
  });

  it("refetches failed captcha and publicSettings when clicking agreement retry", async () => {
    const user = userEvent.setup();
    relayAccountApi.captcha.mockRejectedValueOnce(
      relayError("network", "NETWORK"),
    );
    relayAccountApi.loginAgreement.mockRejectedValueOnce(
      relayError("timeout", "TIMEOUT"),
    );
    usageApi.publicSettings.mockRejectedValueOnce(
      relayError("timeout", "TIMEOUT"),
    );

    const qc = makeClient(null);
    renderLoginForm(qc);

    const agreementRetry = await screen.findByRole("button", {
      name: "协议没加载出来，请检查网络后重试",
    });
    await screen.findByRole("button", {
      name: "验证码没加载出来，点这里重试",
    });

    await waitFor(() => {
      expect(qc.getQueryState(relayQueryKeys.publicSettings)?.status).toBe(
        "error",
      );
    });

    relayAccountApi.captcha.mockResolvedValueOnce({
      captchaId: "cap_2",
      imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      expiresIn: 300,
    });
    relayAccountApi.loginAgreement.mockResolvedValueOnce(AGREEMENT);
    usageApi.publicSettings.mockResolvedValueOnce(gatewaySettings());

    await user.click(agreementRetry);

    await waitFor(() => {
      expect(relayAccountApi.loginAgreement).toHaveBeenCalledTimes(2);
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(2);
      expect(usageApi.publicSettings).toHaveBeenCalledTimes(2);
    });
  });

  it("shows auto-mirror and proxy recovery actions when agreement fails to load", async () => {
    const user = userEvent.setup();
    const onOpenProxy = vi.fn();
    relayAccountApi.loginAgreement.mockRejectedValue(
      relayError("timeout", "TIMEOUT"),
    );

    const pinnedClient = makeClient("https://sub2api.luchikey.com");
    renderLoginForm(pinnedClient, { onOpenProxy });

    const autoBtn = await screen.findByTestId("lk-agreement-auto-mirror");
    expect(autoBtn).toHaveTextContent("切回自动选线");
    const proxyBtn = screen.getByTestId("lk-agreement-open-proxy");
    expect(proxyBtn).toHaveTextContent("检查代理设置");

    await user.click(proxyBtn);
    expect(onOpenProxy).toHaveBeenCalledTimes(1);

    await user.click(autoBtn);
    await waitFor(() =>
      expect(relayAccountApi.setPreferredOrigin).toHaveBeenCalledWith(null),
    );
  });
});
