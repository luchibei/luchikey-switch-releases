import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { num, optionalStr, relayCall, str } from "./relayGateway";
import { checkinApi } from "./relayCheckin";
import { keyEditApi } from "./relayKeyEdit";
import {
  getPaymentReturnUrl,
  PAYMENT_RETURN_URL,
  paymentApi,
} from "./relayPayment";
import { parseResetLink } from "./relayAuthPublic";
import { mapEditionUrlForHost } from "@/config/edition";
import { usageApi } from "./relayUsage";

beforeEach(() => invoke.mockReset());

describe("relayCall", () => {
  it("passes the endpoint and arguments, and reads the answer with the schema", async () => {
    invoke.mockResolvedValueOnce({ a: "2.5", b: null, c: "" });
    const value = await relayCall(
      "payment.order",
      z.object({ a: num(), b: str("x"), c: optionalStr() }),
      { path: { id: "7" } },
    );
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.order",
      args: { path: { id: "7" } },
    });
    expect(value).toEqual({ a: 2.5, b: "x", c: null });
  });

  it("reports an answer it cannot read as unexpectedResponse", async () => {
    invoke.mockResolvedValueOnce({ a: "abc" });
    await expect(
      relayCall("payment.order", z.object({ a: num() })),
    ).rejects.toMatchObject({ kind: "unexpectedResponse" });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.order",
      args: null,
    });
  });

  it("passes the gateway's errors through", async () => {
    const error = {
      kind: "rateLimited",
      reason: "TOO_MANY_PENDING",
      status: 429,
      message: "too many pending orders",
    };
    invoke.mockRejectedValueOnce(error);
    await expect(
      paymentApi.createTopUp({ amount: 50, paymentType: "alipay" }),
    ).rejects.toEqual(error);
  });
});

describe("typed console calls", () => {
  it("reads the check-in status in the app's terms", async () => {
    invoke.mockResolvedValueOnce({
      current_date: "2026-11-24T00:00:00+08:00",
      wheel: [{ reward: 0.1, weight: 50 }],
      today: null,
      total_days: 3,
      next_milestone_days: 7,
      week_records: null,
      temporary_expires_at: "2026-11-30T16:00:00Z",
    });
    expect(await checkinApi.status()).toEqual({
      currentDate: "2026-11-24",
      wheel: [{ reward: 0.1, weight: 50 }],
      today: null,
      totalDays: 3,
      nextMilestoneDays: 7,
      weekRecords: [],
      temporaryExpiresAt: "2026-11-30T16:00:00Z",
      // 老网关不带清零字段：按最近有调用、没锁处理（细节见 relayCheckin.test.ts）
      inactivity: {
        consecutiveDays: 0,
        hasRecentApiUsage: true,
        daysUntilReset: 0,
        locked: false,
        streakLimit: 7,
      },
    });
  });

  it("takes today's result from a check-in answer", async () => {
    const record = {
      id: 9,
      signed_date: "2026-11-24",
      daily_reward: 0.3,
      milestone_days: 7,
      milestone_reward: 2,
      total_reward: 2.3,
      expires_at: "2026-11-30T16:00:00Z",
    };
    invoke.mockResolvedValueOnce({
      current_date: "2026-11-24",
      wheel: [],
      today: null,
      total_days: 6,
      next_milestone_days: 7,
      week_records: [record],
      temporary_expires_at: "2026-11-30T16:00:00Z",
      result: { record, total_days: 7 },
    });
    const status = await checkinApi.checkIn();
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "checkin.do",
      args: null,
    });
    expect(status.today).toMatchObject({
      dailyReward: 0.3,
      milestoneReward: 2,
    });
    expect(status.totalDays).toBe(7);
  });

  it("orders a top-up as a desktop client with the gateway's result page", async () => {
    invoke.mockResolvedValueOnce({
      order_id: 1,
      out_trade_no: "LK1",
      amount: 7,
      pay_amount: 50.5,
      fee_rate: 1,
      bonus_amount: 0,
      status: "PENDING",
      payment_type: "alipay",
      qr_code: "https://qr.alipay.com/x",
      expires_at: "2026-11-24T12:30:00Z",
      client_secret: "",
    });
    const order = await paymentApi.createTopUp({
      amount: 50,
      paymentType: "alipay",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.createOrder",
      args: {
        body: {
          amount: 50,
          payment_type: "alipay",
          order_type: "balance",
          is_mobile: false,
          payment_source: "hosted_redirect",
          return_url: PAYMENT_RETURN_URL,
        },
      },
    });
    expect(order).toMatchObject({
      orderId: 1,
      qrCode: "https://qr.alipay.com/x",
      hasCardSecret: false,
      cryptoAddress: null,
      payUrl: null,
    });
  });

  it("treats already_paid on cancel as paid", async () => {
    invoke.mockResolvedValueOnce({ message: "already_paid" });
    expect(await paymentApi.cancel(3)).toEqual({ alreadyPaid: true });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.cancel",
      args: { path: { id: "3" } },
    });
    invoke.mockResolvedValueOnce({ message: "cancelled" });
    expect(await paymentApi.cancel(3)).toEqual({ alreadyPaid: false });
  });

  it("pages through my orders, filtered by status", async () => {
    invoke.mockResolvedValueOnce({
      items: [
        {
          id: 4,
          out_trade_no: "LK4",
          amount: 7,
          pay_amount: 50.5,
          fee_rate: 1,
          bonus_amount: 0,
          payment_type: "wxpay",
          order_type: "balance",
          status: "COMPLETED",
          created_at: "2026-11-24T10:00:00Z",
          provider_instance_id: 12,
        },
      ],
      total: 21,
      page: 2,
      page_size: 20,
      pages: 2,
    });
    const page = await paymentApi.myOrders({
      page: 2,
      pageSize: 20,
      status: "COMPLETED",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.myOrders",
      args: { query: { page: "2", page_size: "20", status: "COMPLETED" } },
    });
    expect(page).toMatchObject({ total: 21, page: 2, pageSize: 20, pages: 2 });
    expect(page.items[0]).toMatchObject({
      id: 4,
      providerInstanceId: "12",
      orderType: "balance",
    });
  });

  it("updates a key with only the given fields", async () => {
    invoke.mockResolvedValueOnce({ id: 5 });
    await keyEditApi.update(5, { status: "inactive", expiresAt: null });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "keys.update",
      args: { path: { id: "5" }, body: { status: "inactive", expires_at: "" } },
    });
  });
});

describe("usage calls", () => {
  const query = {
    startDate: "2026-11-18",
    endDate: "2026-11-24",
    timezone: "Asia/Shanghai",
    apiKeyId: 5,
    groupId: null,
    model: "claude-sonnet-4-5",
    requestType: null,
    billingMode: null,
    nativeCompaction: false,
  };

  it("pages through usage records with the filters", async () => {
    invoke.mockResolvedValueOnce({
      items: [
        {
          id: 1,
          request_id: "req-1",
          api_key: { id: 5, name: "我的电脑" },
          model: "claude-sonnet-4-5",
          input_tokens: 1200,
          output_tokens: 340,
          actual_cost: 0.009,
          total_cost: 0.009,
          net_actual_cost: null,
          refund_status: null,
          duration_ms: 2100,
          first_token_ms: null,
          created_at: "2026-11-24T07:30:00Z",
        },
      ],
      total: 1,
      page: 1,
      page_size: 50,
      pages: 1,
    });
    const page = await usageApi.list(query, 1);
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "usage.list",
      args: {
        query: {
          start_date: "2026-11-18",
          end_date: "2026-11-24",
          timezone: "Asia/Shanghai",
          api_key_id: "5",
          model: "claude-sonnet-4-5",
          page: "1",
          page_size: "50",
          sort_by: "created_at",
          sort_order: "desc",
        },
      },
    });
    expect(page.items[0]).toMatchObject({
      id: 1,
      apiKeyName: "我的电脑",
      inputTokens: 1200,
      durationMs: 2100,
      firstTokenMs: null,
      rateMultiplier: 1,
    });
  });

  it("asks for the trend, models and groups in one call", async () => {
    invoke.mockResolvedValueOnce({
      trend: [{ date: "2026-11-24", requests: 3, actual_cost: 0.5 }],
      models: [
        { model: "gpt-5", requests: 3, total_tokens: 900, actual_cost: 0.5 },
      ],
      groups: null,
    });
    const snapshot = await usageApi.snapshot(
      { ...query, apiKeyId: null, model: null },
      "day",
    );
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "usage.snapshot",
      args: {
        query: {
          start_date: "2026-11-18",
          end_date: "2026-11-24",
          timezone: "Asia/Shanghai",
          granularity: "day",
          include_trend: "true",
          include_model_stats: "true",
          include_group_stats: "true",
        },
      },
    });
    expect(snapshot.trend[0]).toMatchObject({
      bucket: "2026-11-24",
      actualCost: 0.5,
    });
    expect(snapshot.models[0]).toMatchObject({
      name: "gpt-5",
      totalTokens: 900,
    });
    expect(snapshot.groups).toEqual([]);
  });

  it("filters failed requests and reads their details", async () => {
    invoke.mockResolvedValueOnce({
      items: [],
      total: 0,
      page: 1,
      page_size: 50,
      pages: 0,
    });
    await usageApi.errors(
      {
        startDate: "2026-11-18",
        endDate: "2026-11-24",
        timezone: "UTC",
        apiKeyId: null,
        model: "gpt",
        category: "rate_limit",
        statusCode: 429,
      },
      1,
    );
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "usage.errors",
      args: {
        query: {
          start_date: "2026-11-18",
          end_date: "2026-11-24",
          timezone: "UTC",
          model: "gpt",
          category: "rate_limit",
          status_code: "429",
          page: "1",
          page_size: "50",
          sort_by: "created_at",
          sort_order: "desc",
        },
      },
    });
    invoke.mockResolvedValueOnce({
      id: 77,
      created_at: "2026-11-24T07:30:00Z",
      model: "gpt-5",
      status_code: 429,
      category: "rate_limit",
      message: "slow down",
      key_name: "old",
      key_deleted: true,
      request_id: "req-77",
      upstream_status_code: 429,
      error_body: "{}",
    });
    const detail = await usageApi.errorDetail(77);
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "usage.errorDetail",
      args: { path: { id: "77" } },
    });
    expect(detail).toMatchObject({
      statusCode: 429,
      keyDeleted: true,
      requestId: "req-77",
      upstreamStatusCode: 429,
      errorBody: "{}",
    });
  });

  it("reads one key's daily usage and the error-view switch", async () => {
    invoke.mockResolvedValueOnce({
      items: [
        { date: "2026-11-24", requests: 2, total_tokens: 10, actual_cost: 0.1 },
      ],
      days: 30,
      start_date: "2026-10-26",
      end_date: "2026-11-24",
    });
    const daily = await usageApi.keyDaily(5, "UTC");
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "keys.dailyUsage",
      args: { path: { id: "5" }, query: { days: "30", timezone: "UTC" } },
    });
    expect(daily).toEqual({
      days: [
        { date: "2026-11-24", requests: 2, totalTokens: 10, actualCost: 0.1 },
      ],
      startDate: "2026-10-26",
      endDate: "2026-11-24",
    });
    invoke.mockResolvedValueOnce({
      allow_user_view_error_requests: true,
      support_ticket_enabled: true,
      site_name: "x",
    });
    await expect(usageApi.publicSettings()).resolves.toEqual({
      errorRequestsVisible: true,
      supportTicketsEnabled: true,
      // 没给的开关当没开
      affiliateEnabled: false,
      registrationEnabled: false,
      emailVerifyEnabled: false,
      invitationCodeEnabled: false,
      promoCodeEnabled: false,
      passwordResetEnabled: false,
      emailSuffixWhitelist: [],
      emailDomainQuotaEnabled: false,
      lotteryAffiliateCompatEnabled: false,
      totpEnabled: false,
      passkeyEnabled: false,
      externalCaptcha: false,
      balanceLowNotifyEnabled: false,
      balanceLowNotifyThreshold: 0,
      contactInfo: "",
      docUrl: "",
      customEndpoints: [],
      channelMonitorEnabled: false,
      catfkEnabled: false,
      channelMonitorMode: "v1",
      // 吞吐缺省隐藏（与网关一致），用户排行缺省显示
      channelMonitorHideThroughput: true,
      channelMonitorHideUserRanking: false,
      subscriptionEnabled: false,
      modelPlazaEnabled: false,
      modelPlazaRequireAuth: false,
      pelicanShowcaseEnabled: false,
      mcpEnabled: false,
      paymentEnabled: false,
      paymentBalanceDisabled: false,
      serverTimezone: "",
      serverUtcOffset: "",
      lotteryEnabled: false,
      contactChannels: [],
      contactServiceHours: "",
      apiBaseUrl: "",
      githubOAuthEnabled: false,
      googleOAuthEnabled: false,
      qqOAuthEnabled: false,
      otherOAuthProviders: [],
      oidcProviderName: "OIDC",
      codexImageFallbackEnabled: false,
      codexImageFallbackGroupName: null,
      codexImageFallbackPrice: null,
      invoiceEnabled: false,
      availableChannelsEnabled: false,
      modelPlazaMode: "v1",
      apiKeyMultiGroupEnabled: true,
      agentResellerEnabled: false,
      videoTasksEnabled: false,
    });
  });

  it("parses OAuth switches, excludes them in backend mode, and normalizes OIDC provider name", async () => {
    invoke.mockResolvedValueOnce({
      github_oauth_enabled: true,
      google_oauth_enabled: true,
      qq_oauth_enabled: true,
      wechat_oauth_mp_enabled: true,
      oidc_oauth_enabled: true,
      oidc_oauth_provider_name: "  Corp   SSO ",
    });
    const enabled = await usageApi.publicSettings();
    expect(enabled.githubOAuthEnabled).toBe(true);
    expect(enabled.googleOAuthEnabled).toBe(true);
    expect(enabled.qqOAuthEnabled).toBe(true);
    expect(enabled.otherOAuthProviders).toEqual(["wechat", "oidc"]);
    expect(enabled.oidcProviderName).toBe("Corp SSO");

    invoke.mockResolvedValueOnce({
      backend_mode_enabled: true,
      github_oauth_enabled: true,
      google_oauth_enabled: true,
      qq_oauth_enabled: true,
      linuxdo_oauth_enabled: true,
      oidc_oauth_provider_name: "A".repeat(40),
    });
    const backend = await usageApi.publicSettings();
    expect(backend.githubOAuthEnabled).toBe(false);
    expect(backend.qqOAuthEnabled).toBe(false);
    expect(backend.googleOAuthEnabled).toBe(false);
    expect(backend.otherOAuthProviders).toEqual([]);
    expect(backend.oidcProviderName).toBe("A".repeat(32));
  });

  it("reads contact channels leniently, hides disabled or empty ones and puts the primary first", async () => {
    invoke.mockResolvedValueOnce({
      lottery_enabled: true,
      contact_service_hours: " 每天 9:00-23:00 ",
      api_base_url: "https://sub2api.example.com",
      contact_channels: [
        {
          id: "qq",
          type: "qq_group",
          label: "QQ 群",
          value: "123456",
          sort_order: 2,
        },
        "not-an-object",
        {
          id: "off",
          type: "wechat",
          label: "旧微信",
          value: "old",
          enabled: false,
        },
        { id: "empty", type: "link", label: "空链接", value: "", url: "" },
        {
          id: "wx",
          type: "wechat",
          label: "微信",
          value: "lk-help",
          primary: true,
          sort_order: 9,
          qr_url: "https://x.example/qr.png",
        },
        {
          id: "tg",
          type: "telegram",
          label: "Telegram",
          value: "@lk",
          url: "https://t.me/lk",
          sort_order: 1,
        },
      ],
    });
    const settings = await usageApi.publicSettings();
    expect(settings.lotteryEnabled).toBe(true);
    expect(settings.contactServiceHours).toBe("每天 9:00-23:00");
    expect(settings.apiBaseUrl).toBe("https://sub2api.example.com");
    expect(settings.contactChannels.map((c) => c.id)).toEqual([
      "wx",
      "tg",
      "qq",
    ]);
    expect(settings.contactChannels[0]).toMatchObject({
      type: "wechat",
      label: "微信",
      value: "lk-help",
      qrUrl: "https://x.example/qr.png",
      primary: true,
      enabled: true,
    });
  });

  it("reads the sign-up, reset and alert switches (API-only sites never offer sign-up)", async () => {
    invoke.mockResolvedValueOnce({
      registration_enabled: true,
      backend_mode_enabled: true,
      email_verify_enabled: true,
      password_reset_enabled: true,
      registration_email_suffix_whitelist: ["@qq.com"],
      tencent_captcha_enabled: true,
      balance_low_notify_enabled: true,
      balance_low_notify_threshold: "5",
    });
    const settings = await usageApi.publicSettings();
    expect(settings.registrationEnabled).toBe(false);
    expect(settings.passwordResetEnabled).toBe(false);
    expect(settings.emailSuffixWhitelist).toEqual(["@qq.com"]);
    expect(settings.externalCaptcha).toBe(true);
    expect(settings.balanceLowNotifyThreshold).toBe(5);

    invoke.mockResolvedValueOnce({
      backend_mode_enabled: false,
      email_verify_enabled: true,
      password_reset_enabled: true,
    });
    const nonBackend = await usageApi.publicSettings();
    expect(nonBackend.passwordResetEnabled).toBe(true);
  });

  it("saves a CSV through the app's own save dialog", async () => {
    invoke.mockResolvedValueOnce("C:/Users/me/usage.csv");
    await expect(usageApi.saveCsv("usage.csv", "a,b")).resolves.toBe(
      "C:/Users/me/usage.csv",
    );
    expect(invoke).toHaveBeenLastCalledWith("relay_save_csv", {
      defaultName: "usage.csv",
      content: "a,b",
    });
  });

  it("derives same-origin payment return_url and accepts dual-domain .com/.cn links", async () => {
    expect(getPaymentReturnUrl()).toBe(PAYMENT_RETURN_URL);
    expect(getPaymentReturnUrl("https://sub2api.luchikey.cn/v1")).toBe(
      "https://sub2api.luchikey.cn/payment/result",
    );
    expect(getPaymentReturnUrl("sub2api.luchikey.cn")).toBe(
      "https://sub2api.luchikey.cn/payment/result",
    );

    invoke.mockResolvedValueOnce({
      order_id: 2,
      out_trade_no: "ORD-CN-2",
      amount: 20,
      payment_type: "alipay",
      qr_code: "https://qr.alipay.com/cn",
      expires_at: "2026-12-06T12:30:00Z",
    });
    await paymentApi.createTopUp({
      amount: 20,
      paymentType: "alipay",
      relayBaseUrl: "https://sub2api.luchikey.cn",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.createOrder",
      args: {
        body: {
          amount: 20,
          payment_type: "alipay",
          order_type: "balance",
          is_mobile: false,
          payment_source: "hosted_redirect",
          return_url: "https://sub2api.luchikey.cn/payment/result",
        },
      },
    });

    const token = "a".repeat(64);
    expect(
      parseResetLink(
        `https://sub2api.luchikey.cn/reset-password?email=u@example.com&token=${token}`,
        "sub2api.luchikey.com",
      ),
    ).toEqual({ email: "u@example.com", token });
    expect(
      parseResetLink(
        `https://sub2api.luchikey.com/reset-password?email=u@example.com&token=${token}`,
        "sub2api.luchikey.cn",
      ),
    ).toEqual({ email: "u@example.com", token });
    expect(
      parseResetLink(
        `https://evil.example.com/reset-password?email=u@example.com&token=${token}`,
        "sub2api.luchikey.cn",
      ),
    ).toBeNull();

    expect(
      mapEditionUrlForHost("https://shop.luchikey.com/", "sub2api.luchikey.cn"),
    ).toBe("https://shop.luchikey.cn/");
    expect(
      mapEditionUrlForHost("https://shop.luchikey.cn/", "sub2api.luchikey.com"),
    ).toBe("https://shop.luchikey.com/");
    expect(mapEditionUrlForHost("https://shop.luchikey.cn/", "")).toBe(
      "https://shop.luchikey.cn/",
    );
    expect(mapEditionUrlForHost("https://shop.luchikey.cn/")).toBe(
      "https://shop.luchikey.cn/",
    );
    expect(
      mapEditionUrlForHost(
        "https://static.luchikey.cn/luchikey-switch/",
        "https://sub2api.luchikey.com",
      ),
    ).toBe("https://static.luchikey.com/luchikey-switch/");
  });
});
