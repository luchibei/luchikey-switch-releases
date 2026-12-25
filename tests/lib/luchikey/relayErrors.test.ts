import { beforeAll, describe, expect, it } from "vitest";
import i18n, { type TFunction } from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { CLIENT_MESSAGES } from "@/i18n/luchikeyClient";
import {
  formatWait,
  isSignedOutError,
  isTransientError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";

const t = i18n.t.bind(i18n);

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("relayErrorMessage", () => {
  it("maps each kind to a localized message", () => {
    expect(
      relayErrorMessage(t, { kind: "invalidCredentials", message: "x" }),
    ).toBe("邮箱或密码不对");
    expect(relayErrorMessage(t, { kind: "captchaInvalid", message: "x" })).toBe(
      "验证码不对或已过期，已换一张新的",
    );
  });

  it("prefers a specific message for known gateway reasons", () => {
    expect(
      relayErrorMessage(t, {
        kind: "conflict",
        reason: "REDEEM_CODE_USED",
        message: "redeem code already used",
      }),
    ).toBe("这个兑换码已经用过了");
    expect(
      relayErrorMessage(t, {
        kind: "conflict",
        reason: "REDEEM_CODE_ALREADY_REDEEMED_BY_SELF",
        message: "already redeemed by self",
      }),
    ).toBe("你已经兑换过这个兑换码了");
    expect(
      relayErrorMessage(t, {
        kind: "forbidden",
        reason: "MODEL_NOT_ALLOWED_FOR_KEY",
        message: "model not allowed",
      }),
    ).toBe("这把 Key 的分组权限不支持所选模型");
  });

  it("says what is wrong with a key instead of a generic refusal", () => {
    const reasons = {
      API_KEY_NAME_REQUIRED: "请给 Key 起个名字",
      API_KEY_NAME_TOO_LONG: "Key 的名字最多 100 个字",
      API_KEY_EXPIRY_INVALID:
        "到期时间不对：请选一个以后的日期，或改成永不过期",
      API_KEY_UNAVAILABLE: "这个自定义 Key 用不了，请换一个",
      INVALID_ALLOWED_MODELS: "可用模型里有不认识的写法：请重新选择模型",
      API_KEY_PRIMARY_GROUP_REQUIRED: "请先给这把 Key 选一个能用的主分组",
      API_KEY_GROUP_CHANGED: "Key 的设置正在更新，请稍等几秒再试",
      API_KEY_GROUP_POLICY_UNAVAILABLE: "Key 的设置正在更新，请稍等几秒再试",
      API_KEY_AUTH_OVERLOADED: "Key 的设置正在更新，请稍等几秒再试",
    };
    for (const [reason, text] of Object.entries(reasons)) {
      expect(
        relayErrorMessage(t, { kind: "invalidRequest", reason, message: "x" }),
      ).toBe(text);
    }
  });

  it("says how long an update of the gateway still takes", () => {
    const error = { kind: "server", status: 503, message: "x" } as const;
    expect(relayErrorMessage(t, { ...error, retryAfter: 60 })).toBe(
      "LuchiKey 正在升级，请 60 秒 后再试",
    );
    expect(relayErrorMessage(t, error)).toBe(
      "LuchiKey 服务暂时出错，请稍后再试",
    );
  });

  it("blames the Wi-Fi, not the app version, when a web page answers", () => {
    const error = {
      kind: "network",
      reason: "ANSWERED_BY_WEB_PAGE",
      status: 200,
      message: "HTTP 200 with a web page",
    } as const;
    expect(relayErrorMessage(t, error)).toContain("请用浏览器登录后再试");
    expect(isTransientError(error)).toBe(true);
  });

  it("names a disabled account even when it arrives as an expired session", () => {
    expect(
      relayErrorMessage(t, {
        kind: "sessionExpired",
        reason: "USER_NOT_ACTIVE",
        status: 403,
        message: "user is not active",
      }),
    ).toBe("账号已停用，请联系客服");
  });

  it("says which payment switch the gateway turned off", () => {
    expect(
      relayErrorMessage(t, {
        kind: "forbidden",
        reason: "PAYMENT_DISABLED",
        status: 403,
        message: "payment is disabled",
      }),
    ).toBe("在线支付暂时关闭了，可以改用兑换码");
    expect(
      relayErrorMessage(t, {
        kind: "forbidden",
        reason: "BALANCE_PAYMENT_DISABLED",
        status: 403,
        message: "balance payment is disabled",
      }),
    ).toBe("站点当前仅开放购买订阅套餐，已关闭余额直充");
  });

  it("has no special text for the stale PAYMENT_BALANCE_DISABLED code", () => {
    const stale = (kind: "forbidden" | "invalidRequest") =>
      relayErrorMessage(t, {
        kind,
        reason: "PAYMENT_BALANCE_DISABLED",
        message: "balance payment is disabled",
      });
    expect(stale("forbidden")).toBe("没有权限做这个操作");
    expect(stale("invalidRequest")).toBe("填写的内容有误，请检查后重试");
  });

  it("says how long to wait when rate limited", () => {
    expect(
      relayErrorMessage(t, {
        kind: "rateLimited",
        retryAfter: 120,
        message: "x",
      }),
    ).toBe("操作太频繁，请 2 分钟 后再试");
    expect(relayErrorMessage(t, { kind: "rateLimited", message: "x" })).toBe(
      "操作太频繁，请稍后再试",
    );
    expect(formatWait(t, 30)).toBe("30 秒");
  });

  it("shows local details and unknown errors", () => {
    expect(
      relayErrorMessage(t, { kind: "local", message: "disk full" }),
    ).toContain("disk full");
    expect(relayErrorMessage(t, new Error("boom"))).toContain("boom");
  });

  it("explains failures on this computer in every written language", () => {
    const reasons = [
      "credential_store_transient",
      "GATEWAY_ADDRESS_INVALID",
      "LOGIN_CALLBACK_UNAVAILABLE",
      "BROWSER_OPEN_FAILED",
    ];
    const raw = "failed to bind loopback callback listener: os error 10013";
    for (const language of ["zh", "zh-TW", "en"] as const) {
      const local = i18n.getFixedT(language) as TFunction;
      i18n.addResourceBundle(
        language,
        "translation",
        EDITION_MESSAGES[language],
        true,
        true,
      );
      const seen = new Set<string>();
      for (const reason of reasons) {
        const msg = relayErrorMessage(local, {
          kind: "local",
          reason,
          message: raw,
        });
        expect(msg, `${language} ${reason}`).not.toContain(raw);
        expect(msg, `${language} ${reason}`).not.toContain("luchikey.errors");
        // 光说出错没用，还要说下一步
        expect(msg, `${language} ${reason}`).toMatch(
          /请|請|try again|restart|update/i,
        );
        seen.add(msg);
      }
      expect(seen.size).toBe(reasons.length);
    }
  });

  it("maps MCP, status monitor, studio, and http init reason codes", () => {
    const reasons = [
      "MCP_GRANT_LIMIT",
      "MCP_GRANT_NOT_FOUND",
      "MCP_LINK_INVALID",
      "MCP_REDIRECT_NOT_LOOPBACK",
      "MCP_CONSENT_EXPIRED",
      "CHANNEL_MONITOR_MODE_MISMATCH",
      "STUDIO_OPEN_FAILED",
      "HTTP_CLIENT_INIT_FAILED",
    ];
    for (const reason of reasons) {
      const msg = relayErrorMessage(t, {
        kind: "unknown",
        reason,
        message: "raw-fallback",
      });
      expect(msg).not.toBe("raw-fallback");
      expect(msg.trim().length).toBeGreaterThan(0);
    }
  });

  it("explains the key reason codes in plain words", () => {
    const cases = [
      ["conflict", "API_KEY_EXISTS", "这个 Key 已被占用，换一个再试"],
      ["invalidRequest", "API_KEY_TOO_SHORT", "自定义 Key 至少要 16 个字符"],
      [
        "invalidRequest",
        "API_KEY_INVALID_CHARS",
        "自定义 Key 只能用字母、数字、下划线（_）和连字符（-）",
      ],
      [
        "rateLimited",
        "API_KEY_RATE_LIMITED",
        "自定义 Key 和已有的 Key 重复太多次，暂时不能再自定义（最长 24 小时）。可以留空让系统生成",
      ],
      [
        "forbidden",
        "API_KEY_COUNT_EXCEEDED",
        "Key 的数量到上限了：先删掉不用的 Key 再新建",
      ],
      [
        "invalidRequest",
        "API_KEY_QUOTA_EXHAUSTED",
        "这把 Key 的额度已用完：先提高额度上限或清零已用额度",
      ],
      [
        "invalidRequest",
        "API_KEY_EXPIRED",
        "这把 Key 已过期：先延长到期时间或改成永不过期",
      ],
      [
        "invalidRequest",
        "INVALID_IP_PATTERN",
        "IP 名单里有一行不像 IP 或网段（例如 203.0.113.8、10.0.0.0/24）",
      ],
      [
        "invalidRequest",
        "INVALID_CONCURRENCY_LIMIT",
        "并发上限要填 0 到 1,000,000 的整数（0 是不限）",
      ],
      [
        "invalidRequest",
        "API_KEY_LIMIT_INVALID",
        "额度和花费上限要填 0 到 1,000,000 的数字（0 是不限）",
      ],
      [
        "invalidRequest",
        "API_KEY_MULTI_GROUP_DISABLED",
        "这个站点不允许一把 Key 用多个分组：只留主分组再试",
      ],
    ] as const;
    for (const [kind, reason, text] of cases) {
      expect(
        relayErrorMessage(t, { kind, reason, message: "raw-fallback" }),
        reason,
      ).toBe(text);
    }
    // 分组的两个原因码沿用「同时使用其他分组」的提示，不落到笼统的类别提示
    for (const reason of ["GROUP_NOT_ALLOWED", "INVALID_API_KEY_GROUPS"]) {
      const msg = relayErrorMessage(t, {
        kind: "forbidden",
        reason,
        message: "raw-fallback",
      });
      expect(msg, reason).not.toMatch(/^luchikey\./);
      expect(msg, reason).not.toBe(t("luchikey.errors.forbidden"));
    }
  });

  it("names the accepted range for limits in every written language", () => {
    // 后端还挡超过 1,000,000 的数（MAX_QUOTA_USD、MAX_CONCURRENCY_LIMIT）：提示里要写明范围，
    // 不能只说「不小于 0」，否则填 2000000 的人看不懂为什么被拒
    for (const language of ["zh", "zh-TW", "en"] as const) {
      const errors = CLIENT_MESSAGES[language].errors as Record<string, string>;
      for (const key of ["keyConcurrencyInvalid", "keyLimitInvalid"]) {
        expect(errors[key], `${language} ${key}`).toMatch(/\b0\b.*1,000,000/);
      }
    }
  });

  it("explains Cherry Studio import failures instead of showing the raw error", () => {
    const cases = [
      [
        "invalidRequest",
        "CHERRY_IMPORT_INVALID",
        "Cherry Studio 的导入信息不对（API 地址要用 https，Key 里不能有空格），可以按下面的参数手动填写",
      ],
      [
        "local",
        "CHERRY_IMPORT_OPEN_FAILED",
        "系统没能打开 Cherry Studio：请确认已经安装，或按下面的参数手动填写",
      ],
    ] as const;
    for (const [kind, reason, text] of cases) {
      const msg = relayErrorMessage(t, {
        kind,
        reason,
        message: "failed to open the cherry studio import link: [REDACTED]",
      });
      expect(msg, reason).toBe(text);
    }
  });

  it("preserves localized {{reason}} and metadata.error_code / tax_label on invoice errors across all 3 locales (P2-2)", () => {
    for (const language of ["zh", "zh-TW", "en"] as const) {
      i18n.addResourceBundle(
        language,
        "translation",
        EDITION_MESSAGES[language],
        true,
        true,
      );
      const local = i18n.getFixedT(language) as TFunction;

      const withReason = relayErrorMessage(local, {
        kind: "invalidRequest",
        reason: "INVOICE_ORDER_UNAVAILABLE",
        metadata: { order: "ORD-1001", reason: "has_refund" },
        message: "order unavailable",
      });
      expect(withReason).toContain("ORD-1001");
      expect(withReason).not.toContain("{{");
      if (language === "zh") {
        expect(withReason).toContain("订单存在退款记录，不可开票");
      } else if (language === "zh-TW") {
        expect(withReason).toContain("訂單存在退款紀錄，不可開票");
      } else {
        expect(withReason).toContain("Order has refund records");
      }

      const withErrorCode = relayErrorMessage(local, {
        kind: "invalidRequest",
        reason: "INVOICE_ORDER_UNAVAILABLE",
        metadata: { order: "SHOP-9", error_code: "order_ownership" },
        message: "order unavailable",
      });
      expect(withErrorCode).toContain("SHOP-9");
      expect(withErrorCode).not.toContain("order_ownership");

      const taxLabelErr = relayErrorMessage(local, {
        kind: "invalidRequest",
        reason: "INVOICE_TEXT_TOO_LONG",
        metadata: { field: "tax_label" },
        message: "too long",
      });
      expect(taxLabelErr).not.toContain("tax_label");
    }
  });

  it("localizes all 5 UX-08 Rust reason codes and new clientCancelled/paymentRequired kinds across zh, zh-TW, and en", () => {
    const ux08Reasons = [
      { kind: "local", reason: "SHOP_OPEN_FAILED" },
      { kind: "local", reason: "FILE_OPEN_FAILED" },
      { kind: "local", reason: "FILE_SAVE_FAILED" },
      { kind: "unexpectedResponse", reason: "INVOICE_FILE_INVALID_MAGIC" },
      { kind: "invalidRequest", reason: "INVALID_RELAY_ORIGIN" },
    ] as const;
    const rawDetail = "failed to write file: os error 5 (Access is denied)";

    for (const language of ["zh", "zh-TW", "en"] as const) {
      i18n.addResourceBundle(
        language,
        "translation",
        EDITION_MESSAGES[language],
        true,
        true,
      );
      const local = i18n.getFixedT(language) as TFunction;

      for (const { kind, reason } of ux08Reasons) {
        const msg = relayErrorMessage(local, {
          kind,
          reason,
          message: rawDetail,
        });
        expect(msg, `${language} ${reason}`).not.toContain(rawDetail);
        expect(msg, `${language} ${reason}`).not.toContain("luchikey.");
        expect(msg, `${language} ${reason}`).toMatch(
          /请|請|try again|check|open|pick|retry|contact/i,
        );
      }

      const cancelled = relayErrorMessage(local, {
        kind: "clientCancelled" as never,
        status: 499,
        message: "client closed request",
      });
      expect(cancelled).not.toContain("luchikey.");
      expect(cancelled).not.toContain("client closed request");

      const paymentRequired = relayErrorMessage(local, {
        kind: "paymentRequired" as never,
        status: 402,
        message: "payment required",
      });
      expect(paymentRequired).not.toContain("luchikey.");
      expect(paymentRequired).not.toContain("payment required");
    }
  });

  it("maps live money/payment/binance/okx/invoice/checkin/key backend reason codes across all 3 locales (P1-13)", () => {
    const moneyAndKeyReasons = [
      "REDEEM_RATE_LIMITED",
      "REDEEM_CODE_DISABLED",
      "PLAN_NOT_AVAILABLE",
      "WECHAT_MERCHANT_RESTRICTED",
      "INVALID_PAYMENT_SUBTYPE",
      "PAYMENT_PROVIDER_MISCONFIGURED",
      "PAYMENT_STATUS_VERIFY_FAILED",
      "PAYMENT_REVIEW_REQUIRED",
      "COUPON_REVIEW_REQUIRED",
      "REFUND_FAILED",
      "INVALID_ORDER_TYPE",
      "AFFILIATE_DISABLED",
      "INVOICE_REASON_REQUIRED",
      "BINANCE_RATE_UNAVAILABLE",
      "BINANCE_AMOUNT_BUSY",
      "BINANCE_PAYMENT_AMBIGUOUS",
      "BINANCE_RECEIPT_INVALID",
      "BINANCE_ORDER_REQUIRED",
      "BINANCE_CHECK_UNAVAILABLE",
      "BINANCE_RECEIPT_NOT_MATCHED",
      "BINANCE_PENDING_ORDER",
      "BINANCE_ORDER_PREPARING",
      "BINANCE_CREATE_RATE_LIMITED",
      "BINANCE_INSTANCE_CHANGED",
      "OKX_RATE_UNAVAILABLE",
      "OKX_AMOUNT_BUSY",
      "OKX_PAYMENT_AMBIGUOUS",
      "OKX_PENDING_ORDER",
      "OKX_ORDER_PREPARING",
      "OKX_CREATE_RATE_LIMITED",
      "OKX_INSTANCE_CHANGED",
      "GROUP_DISABLED",
      "GROUP_DELETED",
      "NO_ELIGIBLE_API_KEY_GROUP",
      "MODEL_LISTING_UNAVAILABLE",
      "USER_NOT_FOUND",
      "INSUFFICIENT_BALANCE",
      "CLIENT_CLOSED_REQUEST",
      "CHECKIN_POLICY_INVALID",
      "GUEST_ORDER_CLAIM_FAILED",
      "EMAIL_NOT_VERIFIED",
      "INVOICE_FEE_ORDER_PENDING",
      "PAYMENT_REVIEW_CONFLICT",
      "INVALID_RETURN_URL",
      "INVALID_PAYMENT_TYPE",
      "GROUP_TYPE_MISMATCH",
      "RELEASE_CAPABILITY_PENDING",
    ];

    for (const language of ["zh", "zh-TW", "en"] as const) {
      i18n.addResourceBundle(
        language,
        "translation",
        EDITION_MESSAGES[language],
        true,
        true,
      );
      const local = i18n.getFixedT(language) as TFunction;
      const genericInvalid = local("luchikey.errors.invalidRequest");

      for (const reason of moneyAndKeyReasons) {
        const msg = relayErrorMessage(local, {
          kind: "invalidRequest",
          reason,
          message: `raw-${reason}`,
        });
        expect(msg, `${language} ${reason}`).not.toContain(`raw-${reason}`);
        expect(msg, `${language} ${reason}`).not.toMatch(/^luchikey\./);
        expect(msg, `${language} ${reason}`).not.toBe(genericInvalid);
      }
    }
  });

  it("localizes paid_at_after_cutoff in INVOICE_ORDER_UNAVAILABLE metadata", () => {
    const msg = relayErrorMessage(t, {
      kind: "invalidRequest",
      reason: "INVOICE_ORDER_UNAVAILABLE",
      metadata: { order_no: "DJ-100", reason: "paid_at_after_cutoff" },
      message: "paid_at_after_cutoff",
    });
    expect(msg).not.toContain("paid_at_after_cutoff");
    expect(msg).toContain("DJ-100");
    expect(msg).toContain("截止");
  });

  it("maps Round 5 account/unbind/totp error codes to localized messages", () => {
    const cases = [
      ["invalidRequest", "IDENTITY_UNBIND_LAST_METHOD", "唯一"],
      ["invalidRequest", "EMAIL_BINDING_REQUIRED", "登录邮箱"],
      ["server", "TOTP_CACHE_UNAVAILABLE", "两步验证"],
      ["server", "TOTP_VERIFY_ERROR", "两步验证"],
    ] as const;
    for (const [kind, reason, fragment] of cases) {
      const msg = relayErrorMessage(t, {
        kind,
        reason,
        message: `raw-${reason}`,
      });
      expect(msg, reason).not.toContain(`raw-${reason}`);
      expect(msg, reason).not.toMatch(/^luchikey\./);
      expect(msg, reason).toContain(fragment);
    }
  });

  it("maps Round 9 #766 P2-8 and relayErrors reason codes across all 3 locales", () => {
    const reasons = [
      "EMAIL_DISPOSABLE_NOT_ALLOWED",
      "ADMIN_EMAIL_CODE_LOGIN_DISABLED",
      "REGISTRATION_SUBNET_BLOCKED",
      "REGISTRATION_SUBNET_LIMIT",
      "VERIFY_CODE_SUBNET_LIMIT",
      "GUEST_ORDER_CLAIM_FAILED",
      "EMAIL_NOT_VERIFIED",
      "INVOICE_FEE_ORDER_PENDING",
      "PAYMENT_REVIEW_CONFLICT",
      "INVALID_RETURN_URL",
      "INVALID_PAYMENT_TYPE",
      "GROUP_TYPE_MISMATCH",
      "RELEASE_CAPABILITY_PENDING",
    ] as const;
    for (const language of ["zh", "zh-TW", "en"] as const) {
      i18n.addResourceBundle(
        language,
        "translation",
        EDITION_MESSAGES[language],
        true,
        true,
      );
      const local = i18n.getFixedT(language) as TFunction;
      const genericInvalid = local("luchikey.errors.invalidRequest");
      for (const reason of reasons) {
        const msg = relayErrorMessage(local, {
          kind: "invalidRequest",
          reason,
          message: `raw-${reason}`,
        });
        expect(msg, `${language} ${reason}`).not.toContain(`raw-${reason}`);
        expect(msg, `${language} ${reason}`).not.toMatch(/^luchikey\./);
        expect(msg, `${language} ${reason}`).not.toBe(genericInvalid);
      }
    }
  });
});

describe("error classes", () => {
  it("tells sign-out and transient errors apart", () => {
    expect(isSignedOutError({ kind: "sessionExpired", message: "" })).toBe(
      true,
    );
    expect(isSignedOutError({ kind: "notSignedIn", message: "" })).toBe(true);
    expect(isSignedOutError({ kind: "network", message: "" })).toBe(false);
    expect(isTransientError({ kind: "network", message: "" })).toBe(true);
    expect(isTransientError({ kind: "server", message: "" })).toBe(true);
    expect(isTransientError({ kind: "conflict", message: "" })).toBe(false);
    expect(isTransientError("text")).toBe(false);
  });
});
