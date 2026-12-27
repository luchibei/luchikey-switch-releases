/**
 * LuchiKey 版：把后端的 `RelayError` 换成给用户看的提示。不直接显示网关原文（多是英文、
 * 带内部细节）；只有本机错误带上原文，方便排查。
 */
import type { TFunction } from "i18next";
import { isRelayError, type RelayError } from "@/lib/api/relayAccount";
import { extractErrorMessage } from "@/utils/errorUtils";

/** 有专门提示的网关原因码 */
const REASON_KEYS: Record<string, string> = {
  // 回话的不是网关，是一张网页（后端判断，见 relay_account/client.rs 的 decode）
  ANSWERED_BY_WEB_PAGE: "luchikey.errors.webPage",
  REDEEM_CODE_USED: "luchikey.errors.redeemUsed",
  REDEEM_BATCH_USER_USED: "luchikey.errors.redeemUsed",
  REDEEM_CODE_ALREADY_REDEEMED_BY_SELF:
    "luchikey.errors.redeemAlreadyRedeemedBySelf",
  REDEEM_CODE_EXPIRED: "luchikey.errors.redeemExpired",
  REDEEM_CODE_NOT_FOUND: "luchikey.errors.redeemNotFound",
  REDEEM_CODE_INVALID: "luchikey.errors.redeemNotFound",
  REDEEM_CODE_LOCKED: "luchikey.errors.redeemLocked",
  API_KEY_CREATE_RATE_LIMITED: "luchikey.errors.keyCreateLimited",
  // 新建 Key：自定义 Key 重复、太短、有不认的字符，Key 数量到上限。API_KEY_RATE_LIMITED 是
  // 自定义 Key 和已有的 Key 重复满 20 次（只数重复，填错格式不算；24 小时窗口，每重复一次
  // 从头算），之后要等窗口过去才能再自定义
  API_KEY_EXISTS: "luchikey.errors.keyExists",
  API_KEY_TOO_SHORT: "luchikey.errors.keyTooShort",
  API_KEY_INVALID_CHARS: "luchikey.errors.keyInvalidChars",
  API_KEY_RATE_LIMITED: "luchikey.errors.keyRetryLimited",
  API_KEY_COUNT_EXCEEDED: "luchikey.errors.keyCountExceeded",
  // 启用一把额度用完、已过期的 Key（网关回 400，要先改额度或到期时间）
  API_KEY_QUOTA_EXHAUSTED: "luchikey.errors.keyQuotaExhausted",
  API_KEY_EXPIRED: "luchikey.errors.keyExpired",
  // 新建 Key 的限额和 IP 名单：后端在本机按网关的规则先拦下。INVALID_IP_PATTERN 网关的接口也会回
  // （新建、编辑都会）；限额的两个码只有应用在用，网关的接口对同样的输入回不带原因码的 400
  INVALID_IP_PATTERN: "luchikey.errors.keyIpInvalid",
  API_KEY_NAME_REQUIRED: "luchikey.errors.keyNameRequired",
  API_KEY_NAME_TOO_LONG: "luchikey.errors.keyNameTooLong",
  API_KEY_EXPIRY_INVALID: "luchikey.errors.keyExpiryInvalid",
  API_KEY_UNAVAILABLE: "luchikey.errors.keyUnavailable",
  INVALID_ALLOWED_MODELS: "luchikey.errors.keyModelsInvalid",
  INVALID_CONCURRENCY_LIMIT: "luchikey.errors.keyConcurrencyInvalid",
  API_KEY_LIMIT_INVALID: "luchikey.errors.keyLimitInvalid",
  // Key 的分组（新建、编辑）：停用或没权限的分组、分组列表不合规、站点关了一把 Key 用多个分组
  GROUP_NOT_ALLOWED: "luchikey.extraGroups.notAllowed",
  INVALID_API_KEY_GROUPS: "luchikey.extraGroups.invalid",
  API_KEY_MULTI_GROUP_DISABLED: "luchikey.errors.keyMultiGroupDisabled",
  API_KEY_PRIMARY_GROUP_REQUIRED: "luchikey.errors.keyPrimaryGroupRequired",
  // 保存的同时分组在变、分组规则一时读不到、验证 Key 太忙：都是等一下再试就好
  API_KEY_GROUP_CHANGED: "luchikey.errors.keyTryAgain",
  API_KEY_GROUP_POLICY_UNAVAILABLE: "luchikey.errors.keyTryAgain",
  API_KEY_AUTH_OVERLOADED: "luchikey.errors.keyTryAgain",
  MODEL_NOT_ALLOWED_FOR_KEY: "luchikey.errors.modelNotAllowedForKey",
  TOTP_TOO_MANY_ATTEMPTS: "luchikey.errors.twoFactorTooMany",
  // 账号被停用：网关回的是 401 / 刷新被拒，后端按登录失效处理，提示要说真实原因
  USER_NOT_ACTIVE: "luchikey.errors.accountDisabled",
  USER_INACTIVE: "luchikey.errors.accountDisabled",
  // 第 4 批：账号与安全、注册、找回密码
  PASSWORD_INCORRECT: "luchikey.accountErrors.passwordIncorrect",
  PASSWORD_REQUIRED: "luchikey.accountErrors.passwordRequired",
  PASSWORD_TOO_SHORT: "luchikey.accountErrors.passwordTooShort",
  EMAIL_EXISTS: "luchikey.accountErrors.emailExists",
  EMAIL_RESERVED: "luchikey.accountErrors.emailReserved",
  EMAIL_BLOCKED: "luchikey.accountErrors.emailBlocked",
  EMAIL_SUFFIX_NOT_ALLOWED: "luchikey.accountErrors.emailSuffixNotAllowed",
  INVALID_EMAIL: "luchikey.accountErrors.invalidEmail",
  INVALID_VERIFY_CODE: "luchikey.accountErrors.invalidVerifyCode",
  VERIFY_CODE_MAX_ATTEMPTS: "luchikey.accountErrors.verifyCodeMaxAttempts",
  VERIFY_CODE_REQUIRED: "luchikey.accountErrors.verifyCodeRequired",
  VERIFY_CODE_TOO_FREQUENT: "luchikey.accountErrors.verifyCodeTooFrequent",
  VERIFY_CODE_SUBNET_LIMIT: "luchikey.accountErrors.verifyCodeSubnetLimit",
  NOTIFY_CODE_USER_RATE_LIMIT: "luchikey.accountErrors.notifyCodeUserLimit",
  TOO_MANY_NOTIFY_EMAILS: "luchikey.accountErrors.tooManyNotifyEmails",
  EMAIL_NOT_FOUND: "luchikey.accountErrors.emailNotFound",
  TOTP_INVALID_CODE: "luchikey.accountErrors.totpInvalidCode",
  TOTP_SETUP_EXPIRED: "luchikey.accountErrors.totpSetupExpired",
  TOTP_ALREADY_ENABLED: "luchikey.accountErrors.totpAlreadyEnabled",
  TOTP_NOT_ENABLED: "luchikey.accountErrors.totpNotEnabled",
  TOTP_NOT_SETUP: "luchikey.accountErrors.totpNotSetup",
  TOTP_CACHE_UNAVAILABLE: "luchikey.accountErrors.totpCacheUnavailable",
  TOTP_VERIFY_ERROR: "luchikey.accountErrors.totpVerifyError",
  IDENTITY_UNBIND_LAST_METHOD:
    "luchikey.accountErrors.identityUnbindLastMethod",
  EMAIL_BINDING_REQUIRED: "luchikey.accountErrors.emailBindingRequired",
  EMAIL_VERIFY_NOT_ENABLED: "luchikey.accountErrors.emailVerifyNotEnabled",
  PASSKEY_DISABLED: "luchikey.accountErrors.passkeyDisabled",
  PASSKEY_NOT_FOUND: "luchikey.accountErrors.passkeyNotFound",
  AVATAR_INVALID: "luchikey.accountErrors.avatarInvalid",
  AVATAR_TOO_LARGE: "luchikey.accountErrors.avatarTooLarge",
  AVATAR_NOT_IMAGE: "luchikey.accountErrors.avatarNotImage",
  REGISTRATION_DISABLED: "luchikey.accountErrors.registrationDisabled",
  EMAIL_ALIAS_NOT_ALLOWED: "luchikey.accountErrors.emailAliasNotAllowed",
  EMAIL_DISPOSABLE_NOT_ALLOWED:
    "luchikey.accountErrors.emailDisposableNotAllowed",
  EMAIL_DOMAIN_REGISTRATION_LIMIT: "luchikey.accountErrors.emailDomainLimit",
  REGISTRATION_IP_LIMIT: "luchikey.accountErrors.registrationIpLimit",
  REGISTRATION_SUBNET_BLOCKED:
    "luchikey.accountErrors.registrationSubnetBlocked",
  REGISTRATION_SUBNET_LIMIT: "luchikey.accountErrors.registrationSubnetLimit",
  ADMIN_EMAIL_CODE_LOGIN_DISABLED:
    "luchikey.accountErrors.adminEmailCodeLoginDisabled",
  INVITATION_CODE_REQUIRED: "luchikey.accountErrors.invitationRequired",
  INVITATION_CODE_INVALID: "luchikey.accountErrors.invitationInvalid",
  INVITATION_CODE_NOT_FOUND: "luchikey.accountErrors.invitationInvalid",
  INVITATION_CODE_USED: "luchikey.accountErrors.invitationInvalid",
  INVITATION_CODE_DISABLED: "luchikey.accountErrors.invitationInvalid",
  EMAIL_VERIFY_REQUIRED: "luchikey.accountErrors.verifyCodeRequired",
  INVALID_RESET_TOKEN: "luchikey.accountErrors.invalidResetToken",
  PASSWORD_RESET_DISABLED: "luchikey.accountErrors.passwordResetDisabled",
  TURNSTILE_NOT_CONFIGURED: "luchikey.accountErrors.captchaNotConfigured",
  EMAIL_NOT_CONFIGURED: "luchikey.accountErrors.emailNotConfigured",
  // 第 5 批：价格、状态监控、订阅、支付余额、MCP 接入
  MODEL_PRICING_UNAVAILABLE: "luchikey.pricing.errors.unavailable",
  CHANNEL_MONITOR_DISABLED: "luchikey.status.errors.disabled",
  CHANNEL_MONITOR_MODE_MISMATCH: "luchikey.status.errors.modeMismatch",
  STUDIO_OPEN_FAILED: "luchikey.studio.errors.openFailed",
  // Cherry Studio 一键导入（命令 open_cherry_studio_import）：导入内容不合规、系统没打开
  CHERRY_IMPORT_INVALID: "luchikey.errors.cherryImportInvalid",
  CHERRY_IMPORT_OPEN_FAILED: "luchikey.errors.cherryImportOpenFailed",
  HTTP_CLIENT_INIT_FAILED: "luchikey.mcp.errors.httpInitFailed",
  // 本机出的错（后端 relay_account/error.rs、browser_auth.rs）：说清原因和下一步
  credential_store_transient: "luchikey.errors.credentialStoreBusy",
  GATEWAY_ADDRESS_INVALID: "luchikey.errors.gatewayAddressInvalid",
  LOGIN_CALLBACK_UNAVAILABLE: "luchikey.errors.loginCallbackUnavailable",
  BROWSER_OPEN_FAILED: "luchikey.errors.browserOpenFailed",
  BROWSER_AUTH_STATE_MISMATCH: "luchikey.errors.browserLoginMismatch",
  MCP_GRANT_LIMIT: "luchikey.mcp.errors.grantLimit",
  MCP_GRANT_NOT_FOUND: "luchikey.mcp.errors.grantNotFound",
  MCP_LINK_INVALID: "luchikey.mcp.errors.linkInvalid",
  MCP_REDIRECT_NOT_LOOPBACK: "luchikey.mcp.errors.redirectNotLoopback",
  MCP_CONSENT_EXPIRED: "luchikey.mcp.errors.consentExpired",
  SUBSCRIPTION_DISABLED: "luchikey.subscriptions.errors.disabled",
  SUBSCRIPTION_NOT_FOUND: "luchikey.subscriptions.errors.notFound",
  // 下单时网关才说关了：整个在线支付（403 PAYMENT_DISABLED）、只关余额直充
  // （403 BALANCE_PAYMENT_DISABLED）
  PAYMENT_DISABLED: "luchikey.pay.paymentDisabled",
  BALANCE_PAYMENT_DISABLED: "luchikey.subscriptions.errors.balanceDisabled",
  BACKEND_MODE_ADMIN_ONLY: "luchikey.pricing.errors.backendOnly",
  // 第 7 批：自助开票、商店订单代理、支付金额与待付限制
  INVOICE_DISABLED: "luchikey.invoices.errors.INVOICE_DISABLED",
  INVOICE_NOT_FOUND: "luchikey.invoices.errors.INVOICE_NOT_FOUND",
  INVOICE_FILE_NOT_FOUND: "luchikey.invoices.errors.INVOICE_FILE_NOT_FOUND",
  INVOICE_NO_ORDERS: "luchikey.invoices.errors.INVOICE_NO_ORDERS",
  INVOICE_TOO_MANY_ORDERS: "luchikey.invoices.errors.INVOICE_TOO_MANY_ORDERS",
  INVOICE_ORDER_UNAVAILABLE:
    "luchikey.invoices.errors.INVOICE_ORDER_UNAVAILABLE",
  INVOICE_ORDER_NOT_FOUND: "luchikey.invoices.errors.INVOICE_ORDER_NOT_FOUND",
  INVOICE_BELOW_MINIMUM: "luchikey.invoices.errors.INVOICE_BELOW_MINIMUM",
  INVOICE_QUOTE_CHANGED: "luchikey.invoices.errors.INVOICE_QUOTE_CHANGED",
  INVOICE_BALANCE_NOT_ENOUGH:
    "luchikey.invoices.errors.INVOICE_BALANCE_NOT_ENOUGH",
  INVOICE_INVALID_TYPE: "luchikey.invoices.errors.INVOICE_INVALID_TYPE",
  INVOICE_INVALID_ENTITY: "luchikey.invoices.errors.INVOICE_INVALID_ENTITY",
  INVOICE_INVALID_TAX_OPTION:
    "luchikey.invoices.errors.INVOICE_INVALID_TAX_OPTION",
  INVOICE_TAX_TYPE_MISMATCH:
    "luchikey.invoices.errors.INVOICE_TAX_TYPE_MISMATCH",
  INVOICE_TITLE_REQUIRED: "luchikey.invoices.errors.INVOICE_TITLE_REQUIRED",
  INVOICE_ITEM_REQUIRED: "luchikey.invoices.errors.INVOICE_ITEM_REQUIRED",
  INVOICE_TAX_NO_REQUIRED: "luchikey.invoices.errors.INVOICE_TAX_NO_REQUIRED",
  INVOICE_TAX_NO_INVALID: "luchikey.invoices.errors.INVOICE_TAX_NO_INVALID",
  INVOICE_TEXT_TOO_LONG: "luchikey.invoices.errors.INVOICE_TEXT_TOO_LONG",
  INVOICE_INVALID_STATUS: "luchikey.invoices.errors.INVOICE_INVALID_STATUS",
  INVOICE_HEADER_EDIT_DISALLOWED:
    "luchikey.invoices.errors.INVOICE_HEADER_EDIT_DISALLOWED",
  INVOICE_CROSS_SOURCE_MIXED:
    "luchikey.invoices.errors.INVOICE_CROSS_SOURCE_MIXED",
  INVOICE_INVALID_SOURCE_TYPE:
    "luchikey.invoices.errors.INVOICE_INVALID_SOURCE_TYPE",
  INVOICE_FEE_EXPIRED: "luchikey.invoices.errors.INVOICE_FEE_EXPIRED",
  INVOICE_FEE_PAYMENT_UNAVAILABLE:
    "luchikey.invoices.errors.INVOICE_FEE_PAYMENT_UNAVAILABLE",
  INVOICE_FEE_BELOW_MINIMUM:
    "luchikey.invoices.errors.INVOICE_FEE_BELOW_MINIMUM",
  INVOICE_FEE_ORDER_MANAGED_BY_INVOICE:
    "luchikey.invoices.errors.INVOICE_FEE_ORDER_MANAGED_BY_INVOICE",
  INVOICE_SETTINGS_UNAVAILABLE:
    "luchikey.invoices.errors.INVOICE_SETTINGS_UNAVAILABLE",
  INVOICE_INVALID_FILTER: "luchikey.invoices.errors.INVOICE_INVALID_FILTER",
  INVOICE_PROFILE_NOT_FOUND:
    "luchikey.invoices.errors.INVOICE_PROFILE_NOT_FOUND",
  INVOICE_PROFILE_LIMIT: "luchikey.invoices.errors.INVOICE_PROFILE_LIMIT",
  INVOICE_PROFILE_UNAVAILABLE:
    "luchikey.invoices.errors.INVOICE_PROFILE_UNAVAILABLE",
  SHOP_BRIDGE_UNAVAILABLE: "luchikey.invoices.errors.SHOP_BRIDGE_UNAVAILABLE",
  SHOP_BRIDGE_NOT_CONFIGURED:
    "luchikey.invoices.errors.SHOP_BRIDGE_NOT_CONFIGURED",
  SHOP_BRIDGE_FORBIDDEN: "luchikey.invoices.errors.SHOP_BRIDGE_FORBIDDEN",
  GUEST_ORDER_CLAIM_FAILED: "luchikey.relayErrors.guestOrderClaimFailed",
  GUEST_ORDER_ALREADY_OWNED: "luchikey.relayErrors.guestOrderAlreadyOwned",
  CAPTCHA_MISSING: "luchikey.relayErrors.captchaMissing",
  CAPTCHA_EXPIRED: "luchikey.relayErrors.captchaExpired",
  CAPTCHA_MISMATCH: "luchikey.relayErrors.captchaMismatch",
  AGREEMENT_REQUIRED: "luchikey.relayErrors.agreementRequired",
  EMAIL_NOT_VERIFIED: "luchikey.relayErrors.emailNotVerified",
  ORDER_INVOICED: "luchikey.invoices.errors.ORDER_INVOICED",
  INVOICE_FEE_ORDER_PENDING: "luchikey.relayErrors.invoiceFeeOrderPending",
  PAYMENT_REVIEW_CONFLICT: "luchikey.relayErrors.paymentReviewConflict",
  INVALID_RETURN_URL: "luchikey.relayErrors.invalidReturnUrl",
  INVALID_PAYMENT_TYPE: "luchikey.relayErrors.invalidPaymentType",
  GROUP_TYPE_MISMATCH: "luchikey.relayErrors.groupTypeMismatch",
  RELEASE_CAPABILITY_PENDING: "luchikey.relayErrors.releaseCapabilityPending",
  INVALID_AMOUNT: "luchikey.pay.reason.INVALID_AMOUNT",
  TOO_MANY_PENDING: "luchikey.pay.reason.TOO_MANY_PENDING",
  PAYMENT_METHOD_CURRENCY_CONFLICT:
    "luchikey.pay.reason.PAYMENT_METHOD_CURRENCY_CONFLICT",
  PAYMENT_SUBTYPE_REQUIRED: "luchikey.pay.reason.PAYMENT_SUBTYPE_REQUIRED",
  PAYMENT_PROVIDER_UNAVAILABLE:
    "luchikey.pay.reason.PAYMENT_PROVIDER_UNAVAILABLE",
  PAYMENT_TYPE_NOT_SUPPORTED: "luchikey.pay.reason.PAYMENT_TYPE_NOT_SUPPORTED",
  PAYMENT_ORDER_NOT_FOUND: "luchikey.pay.reason.PAYMENT_ORDER_NOT_FOUND",
  REFUND_DISABLED: "luchikey.pay.reason.REFUND_DISABLED",
  REFUND_AMOUNT_EXCEEDED: "luchikey.pay.reason.REFUND_AMOUNT_EXCEEDED",
  COUPON_REQUEST_CHANGED: "luchikey.pay.reason.COUPON_REQUEST_CHANGED",
  BINANCE_COUPON_UNSUPPORTED: "luchikey.pay.reason.BINANCE_COUPON_UNSUPPORTED",
  OKX_COUPON_UNSUPPORTED: "luchikey.pay.reason.OKX_COUPON_UNSUPPORTED",
  SUPPORT_TICKET_STATUS_INVALID: "luchikey.tickets.errors.statusInvalid",
  CHECKIN_ALREADY_COMPLETED: "luchikey.checkin.alreadyDone",
  CHECKIN_UNAVAILABLE: "luchikey.checkin.unavailable",
  CHECKIN_INACTIVITY_RESET: "luchikey.errors.checkinInactivityReset",
  // UX-08: 5 个原未映射的 Rust RelayError 原因码（不再透出英文或 OS 报错）
  SHOP_OPEN_FAILED: "luchikey.relayErrors.shopOpenFailed",
  FILE_OPEN_FAILED: "luchikey.relayErrors.fileOpenFailed",
  FILE_SAVE_FAILED: "luchikey.relayErrors.fileSaveFailed",
  INVOICE_FILE_INVALID_MAGIC: "luchikey.relayErrors.invoiceFileInvalidMagic",
  INVALID_RELAY_ORIGIN: "luchikey.relayErrors.invalidRelayOrigin",
  // Wave 1 / v2.30.5 取消与余额不足原因码
  CLIENT_CLOSED_REQUEST: "luchikey.relayErrors.clientCancelled",
  INSUFFICIENT_BALANCE: "luchikey.relayErrors.insufficientBalance",
  BALANCE_NOT_ENOUGH: "luchikey.relayErrors.insufficientBalance",
  // b1-money P1-13: 兑换 / 订阅 / 支付 / 币安 / OKX / 返利 / 开票 / 签到 / 分组与 Key 原因码
  REDEEM_RATE_LIMITED: "luchikey.relayErrors.redeemRateLimited",
  REDEEM_CODE_DISABLED: "luchikey.relayErrors.redeemCodeDisabled",
  REDEEM_CODE_UNSUPPORTED_TYPE:
    "luchikey.relayErrors.redeemCodeUnsupportedType",
  PLAN_NOT_AVAILABLE: "luchikey.relayErrors.planNotAvailable",
  PLAN_NOT_FOUND: "luchikey.relayErrors.planNotFound",
  WECHAT_MERCHANT_RESTRICTED: "luchikey.relayErrors.wechatMerchantRestricted",
  INVALID_PAYMENT_SUBTYPE: "luchikey.relayErrors.invalidPaymentSubtype",
  PAYMENT_PROVIDER_MISCONFIGURED:
    "luchikey.relayErrors.paymentProviderMisconfigured",
  PAYMENT_STATUS_VERIFY_FAILED:
    "luchikey.relayErrors.paymentStatusVerifyFailed",
  PAYMENT_REVIEW_REQUIRED: "luchikey.relayErrors.paymentReviewRequired",
  COUPON_REVIEW_REQUIRED: "luchikey.relayErrors.couponReviewRequired",
  COUPON_QUOTE_CHANGED: "luchikey.relayErrors.couponQuoteChanged",
  REFUND_FAILED: "luchikey.relayErrors.refundFailed",
  USER_REFUND_DISABLED: "luchikey.relayErrors.userRefundDisabled",
  INVALID_ORDER_TYPE: "luchikey.relayErrors.invalidOrderType",
  PAYMENT_NOT_CANCELLABLE: "luchikey.relayErrors.paymentNotCancellable",
  PAYMENT_GATEWAY_ERROR: "luchikey.relayErrors.paymentGatewayError",
  CANCEL_RATE_LIMITED: "luchikey.relayErrors.cancelRateLimited",
  TRANSACTION_HASH_RATE_LIMITED: "luchikey.relayErrors.txHashRateLimited",
  TRANSACTION_HASH_REJECTED: "luchikey.relayErrors.txHashRejected",
  INVALID_TRANSACTION_HASH: "luchikey.relayErrors.txHashInvalid",
  ORDER_NOT_FOUND: "luchikey.relayErrors.orderNotFound",
  BINANCE_RATE_UNAVAILABLE: "luchikey.relayErrors.binanceRateUnavailable",
  BINANCE_AMOUNT_BUSY: "luchikey.relayErrors.binanceAmountBusy",
  BINANCE_PAYMENT_AMBIGUOUS: "luchikey.relayErrors.binancePaymentAmbiguous",
  BINANCE_RECEIPT_INVALID: "luchikey.relayErrors.binanceReceiptInvalid",
  BINANCE_ORDER_REQUIRED: "luchikey.relayErrors.binanceOrderRequired",
  BINANCE_CHECK_UNAVAILABLE: "luchikey.relayErrors.binanceCheckUnavailable",
  BINANCE_RECEIPT_NOT_MATCHED: "luchikey.relayErrors.binanceReceiptNotMatched",
  BINANCE_PENDING_ORDER: "luchikey.relayErrors.binancePendingOrder",
  BINANCE_ORDER_PREPARING: "luchikey.relayErrors.binanceOrderPreparing",
  BINANCE_CREATE_RATE_LIMITED: "luchikey.relayErrors.binanceCreateRateLimited",
  BINANCE_INSTANCE_CHANGED: "luchikey.relayErrors.binanceInstanceChanged",
  OKX_RATE_UNAVAILABLE: "luchikey.relayErrors.okxRateUnavailable",
  OKX_AMOUNT_BUSY: "luchikey.relayErrors.okxAmountBusy",
  OKX_PAYMENT_AMBIGUOUS: "luchikey.relayErrors.okxPaymentAmbiguous",
  OKX_PENDING_ORDER: "luchikey.relayErrors.okxPendingOrder",
  OKX_ORDER_PREPARING: "luchikey.relayErrors.okxOrderPreparing",
  OKX_CREATE_RATE_LIMITED: "luchikey.relayErrors.okxCreateRateLimited",
  OKX_INSTANCE_CHANGED: "luchikey.relayErrors.okxInstanceChanged",
  AFFILIATE_DISABLED: "luchikey.relayErrors.affiliateDisabled",
  AFFILIATE_CODE_INVALID: "luchikey.relayErrors.affiliateCodeInvalid",
  AFFILIATE_CODE_TAKEN: "luchikey.relayErrors.affiliateCodeTaken",
  AFFILIATE_ALREADY_BOUND: "luchikey.relayErrors.affiliateAlreadyBound",
  AFFILIATE_INVITE_SELF: "luchikey.relayErrors.affiliateInviteSelf",
  AFFILIATE_INVITE_CYCLE: "luchikey.relayErrors.affiliateInviteCycle",
  AFFILIATE_QUOTA_INSUFFICIENT:
    "luchikey.relayErrors.affiliateQuotaInsufficient",
  AFFILIATE_QUOTA_EMPTY: "luchikey.relayErrors.affiliateQuotaInsufficient",
  AGENT_PRICING_UNAVAILABLE: "luchikey.relayErrors.agentPricingUnavailable",
  INVOICE_REASON_REQUIRED: "luchikey.relayErrors.invoiceReasonRequired",
  INVOICE_FILE_INVALID: "luchikey.relayErrors.invoiceFileInvalid",
  INVOICE_FILE_TOO_LARGE: "luchikey.relayErrors.invoiceFileTooLarge",
  CHECKIN_POLICY_INVALID: "luchikey.relayErrors.checkinPolicyInvalid",
  GROUP_DISABLED: "luchikey.relayErrors.groupDisabled",
  GROUP_DELETED: "luchikey.relayErrors.groupDeleted",
  GROUP_NOT_FOUND: "luchikey.relayErrors.groupNotFound",
  NO_ELIGIBLE_API_KEY_GROUP: "luchikey.relayErrors.noEligibleApiKeyGroup",
  NO_AVAILABLE_API_KEY_GROUP: "luchikey.relayErrors.noAvailableApiKeyGroup",
  MODEL_LISTING_UNAVAILABLE: "luchikey.relayErrors.modelListingUnavailable",
  USER_NOT_FOUND: "luchikey.relayErrors.userNotFound",
  API_KEY_DISABLED: "luchikey.relayErrors.apiKeyDisabled",
  API_KEY_INACTIVE: "luchikey.relayErrors.apiKeyInactive",
  API_KEY_NOT_FOUND: "luchikey.relayErrors.apiKeyNotFound",
  API_KEY_REQUIRED: "luchikey.relayErrors.apiKeyRequired",
  MODEL_NOT_ALLOWED: "luchikey.relayErrors.modelNotAllowed",
  AUTO_CREDIT_UNAVAILABLE: "luchikey.relayErrors.autoCreditUnavailable",
};

const INVOICE_FIELD_LABELS: Record<string, { key: string; fallback: string }> =
  {
    title: { key: "luchikey.invoices.detail.titleField", fallback: "发票抬头" },
    tax_no: { key: "luchikey.invoices.detail.taxNo", fallback: "纳税人识别号" },
    item_name: {
      key: "luchikey.invoices.detail.itemName",
      fallback: "开票类目",
    },
    spec: { key: "luchikey.invoices.detail.spec", fallback: "规格型号" },
    unit: { key: "luchikey.invoices.detail.unit", fallback: "单位" },
    remark: { key: "luchikey.invoices.detail.remark", fallback: "备注" },
    entity: { key: "luchikey.invoices.detail.entity", fallback: "开票主体" },
    tax_label: { key: "luchikey.invoices.apply.taxTier", fallback: "税率档位" },
  };

const INVOICE_STATUS_DEFAULTS: Record<string, string> = {
  awaiting_fee_payment: "待支付手续费",
  pending: "待审核",
  processing: "开票中",
  issued: "已开具",
  rejected: "已驳回",
  cancelled: "已取消",
  voided: "已作废",
};

const INVOICE_BLOCKED_DEFAULTS: Record<string, string> = {
  invoiced: "已开票或申请中",
  already_invoiced: "已开票或申请中",
  locked: "开票锁定中",
  not_completed: "订单未完成或已退款",
  status_not_completed: "订单未完成",
  unsupported_payment: "该支付方式或订单类型不支持自助开票",
  currency_not_cny: "仅支持人民币（CNY）订单开票",
  currency_unsupported: "仅支持人民币（CNY）订单开票",
  before_start: "订单支付时间早于自助开票起始日期",
  paid_at_before_cutoff: "订单支付时间早于自助开票起始日期",
  paid_at_after_cutoff: "订单支付时间晚于自助开票截止日期",
  missing_paid_at: "缺少订单支付时间",
  has_refund: "订单存在退款记录，不可开票",
  refunded: "订单已退款，不可开票",
  order_not_found: "未找到该订单",
  child_order: "子订单请随主订单一起开票",
  order_ownership: "该订单不属于当前账号",
  shop_user_disabled: "官方代充商店账号已被停用，暂不可开票",
  invalid_order_no: "订单号格式无效",
  invalid_amount: "订单金额无效，不可开票",
};

function localizeInvoiceField(t: TFunction, rawField: string): string {
  const key = rawField.trim().toLowerCase();
  const entry = Object.prototype.hasOwnProperty.call(INVOICE_FIELD_LABELS, key)
    ? INVOICE_FIELD_LABELS[key]
    : undefined;
  return entry ? t(entry.key, { defaultValue: entry.fallback }) : rawField;
}

function localizeInvoiceStatus(t: TFunction, rawStatus: string): string {
  const key = rawStatus.trim().toLowerCase();
  const fallback = Object.prototype.hasOwnProperty.call(
    INVOICE_STATUS_DEFAULTS,
    key,
  )
    ? INVOICE_STATUS_DEFAULTS[key]
    : undefined;
  return fallback
    ? t(`luchikey.invoices.status.${key}`, { defaultValue: fallback })
    : rawStatus;
}

function localizeInvoiceBlockedDetail(t: TFunction, rawDetail: string): string {
  const key = rawDetail.trim().toLowerCase();
  const fallback = Object.prototype.hasOwnProperty.call(
    INVOICE_BLOCKED_DEFAULTS,
    key,
  )
    ? INVOICE_BLOCKED_DEFAULTS[key]
    : undefined;
  return fallback
    ? t(`luchikey.invoices.blocked.${key}`, { defaultValue: fallback })
    : rawDetail;
}

/** 带有 metadata 插值的精细原因码：元数据齐全时优先用更具体的文案 */
function resolveMetadataReason(
  t: TFunction,
  reason: string,
  metadata?: Record<string, string>,
): string | null {
  if (!metadata) return null;
  const order = metadata.order || metadata.order_no || "";
  const amount = metadata.amount || "";
  const fee = metadata.fee || "";
  const field = metadata.field || "";
  const min = metadata.min || "";
  const max = metadata.max || "";
  const currency = metadata.currency || "CNY";
  const invoiceNo = metadata.invoice_no || metadata.invoiceNo || "";
  const status = metadata.status || "";
  const detail =
    metadata.reason || metadata.detail || metadata.error_code || "";

  if (reason === "INVALID_AMOUNT" && (min || max)) {
    const unit =
      currency === "USD" ? "$" : currency === "CNY" ? "¥" : `${currency} `;
    if (min && max) {
      return t("luchikey.invoices.errors.INVALID_AMOUNT_RANGE", {
        min: `${unit}${min}`,
        max: `${unit}${max}`,
        currency,
        defaultValue: `金额需在 ${unit}${min} 至 ${unit}${max} 之间`,
      });
    }
    if (min) {
      return t("luchikey.invoices.errors.INVALID_AMOUNT_MIN", {
        min: `${unit}${min}`,
        currency,
        defaultValue: `金额不能低于 ${unit}${min}`,
      });
    }
    return t("luchikey.invoices.errors.INVALID_AMOUNT_MAX", {
      max: `${unit}${max}`,
      currency,
      defaultValue: `金额不能高于 ${unit}${max}`,
    });
  }
  if (reason === "TOO_MANY_PENDING" && max) {
    return t("luchikey.invoices.errors.TOO_MANY_PENDING_MAX", {
      max,
      defaultValue: `待支付订单已达上限（最多 ${max} 笔），请先支付或取消后再试`,
    });
  }
  if (reason === "INVOICE_QUOTE_CHANGED" && (amount || fee)) {
    return t("luchikey.invoices.errors.INVOICE_QUOTE_CHANGED_DETAIL", {
      amount,
      fee,
      defaultValue: `开票报价已更新（票面 ¥${amount}，手续费 ¥${fee}），请确认后重试`,
    });
  }
  if (reason === "INVOICE_BALANCE_NOT_ENOUGH" && fee) {
    return t("luchikey.invoices.errors.INVOICE_BALANCE_NOT_ENOUGH_FEE", {
      fee,
      defaultValue: `可用余额不足以支付 ¥${fee}（按 ¥1 = $1 扣减站内余额）开票手续费，请先充值`,
    });
  }
  if (reason === "INVOICE_ORDER_UNAVAILABLE" && order) {
    const localizedDetail = detail
      ? localizeInvoiceBlockedDetail(t, detail)
      : "";
    if (localizedDetail) {
      return t(
        "luchikey.invoices.errors.INVOICE_ORDER_UNAVAILABLE_ORDER_REASON",
        {
          order,
          reason: localizedDetail,
          defaultValue: `订单 ${order} 暂不可开票（${localizedDetail}）`,
        },
      );
    }
    return t("luchikey.invoices.errors.INVOICE_ORDER_UNAVAILABLE_ORDER", {
      order,
      defaultValue: `订单 ${order} 暂不可开票，请刷新列表后重试`,
    });
  }
  if (reason === "INVOICE_TEXT_TOO_LONG" && field) {
    const localizedField = localizeInvoiceField(t, field);
    return t("luchikey.invoices.errors.INVOICE_TEXT_TOO_LONG_FIELD", {
      field: localizedField,
      defaultValue: `字段「${localizedField}」超出字数上限，请精简后重试`,
    });
  }
  if (reason === "ORDER_INVOICED" && invoiceNo) {
    return t("luchikey.invoices.errors.ORDER_INVOICED_NO", {
      invoiceNo,
      order: invoiceNo,
      defaultValue: `该订单已关联发票 ${invoiceNo}，不可直接退款`,
    });
  }
  if (reason === "INVOICE_INVALID_STATUS" && status) {
    const localizedStatus = localizeInvoiceStatus(t, status);
    return t("luchikey.invoices.errors.INVOICE_INVALID_STATUS_DETAIL", {
      status: localizedStatus,
      defaultValue: `当前发票状态（${localizedStatus}）不支持此操作`,
    });
  }
  return null;
}

/** 未经 brand.ts 合并前的兜底中文提示，避免裸露出 luchikey.invoices.errors.* 键名 */
const INVOICE_ERROR_DEFAULTS: Record<string, string> = {
  INVOICE_DISABLED: "自助开票暂未开放，历史发票仍可查看和下载",
  INVOICE_NOT_FOUND: "未找到该发票记录",
  INVOICE_FILE_NOT_FOUND: "发票文件暂不可下载（仅已开具的发票提供下载）",
  INVOICE_NO_ORDERS: "请至少选择一笔可开票订单",
  INVOICE_TOO_MANY_ORDERS: "单次合并开票超出最大订单数量限制",
  INVOICE_ORDER_UNAVAILABLE: "所选订单暂不可开票，请刷新列表后重试",
  INVOICE_ORDER_NOT_FOUND: "未找到所选订单，请刷新后重试",
  INVOICE_BELOW_MINIMUM: "所选订单合计金额未达到最低开票门槛",
  INVOICE_QUOTE_CHANGED: "开票金额或手续费已变动，请刷新后重新确认",
  INVOICE_BALANCE_NOT_ENOUGH: "可用余额不足以支付开票手续费，请先充值",
  INVOICE_INVALID_TYPE: "当前不支持所选发票类型",
  INVOICE_INVALID_ENTITY: "所选开票主体不可用，请重新选择",
  INVOICE_INVALID_TAX_OPTION: "所选税率档位不可用，请重新选择",
  INVOICE_TAX_TYPE_MISMATCH: "所选税率档位与发票类型不匹配",
  INVOICE_TITLE_REQUIRED: "请填写发票抬头",
  INVOICE_ITEM_REQUIRED: "请填写开票类目",
  INVOICE_TAX_NO_REQUIRED: "专用发票必须填写纳税人识别号",
  INVOICE_TAX_NO_INVALID:
    "纳税人识别号格式不正确（应为 15–20 位数字或大写字母）",
  INVOICE_TEXT_TOO_LONG: "填写的内容超出字数限制，请精简后重试",
  INVOICE_INVALID_STATUS: "当前发票状态不支持此操作",
  INVOICE_HEADER_EDIT_DISALLOWED: "仅待支付手续费或待审核状态的发票可修改抬头",
  INVOICE_CROSS_SOURCE_MIXED: "中转站充值订单与官方代充订单不能合并开票",
  INVOICE_INVALID_SOURCE_TYPE: "不支持的订单来源类型",
  INVOICE_FEE_EXPIRED: "手续费支付已超时，申请已自动关闭，请重新提交",
  INVOICE_FEE_PAYMENT_UNAVAILABLE: "手续费支付通道暂不可用，请稍后重试",
  INVOICE_FEE_BELOW_MINIMUM:
    "单次开票手续费低于最低支付门槛（¥1.00），请合并更多订单",
  INVOICE_FEE_ORDER_MANAGED_BY_INVOICE:
    "开票服务费订单由发票流程统一管理，请在自助开票页面处理",
  INVOICE_SETTINGS_UNAVAILABLE: "开票配置暂不可用，请稍后再试",
  INVOICE_INVALID_FILTER: "筛选条件无效，请刷新页面重试",
  INVOICE_PROFILE_NOT_FOUND: "未找到该常用抬头",
  INVOICE_PROFILE_LIMIT: "常用抬头数量已达上限（最多 20 条）",
  INVOICE_PROFILE_UNAVAILABLE: "常用抬头服务暂不可用，请稍后再试",
  SHOP_BRIDGE_UNAVAILABLE: "官方代充商店服务暂时不可用，请稍后再试",
  SHOP_BRIDGE_NOT_CONFIGURED: "当前站点尚未配置官方代充商店服务",
  SHOP_BRIDGE_FORBIDDEN: "暂无权限访问官方代充商店订单",
  GUEST_ORDER_CLAIM_FAILED:
    "订单号、下单邮箱或查单密码不正确，或该订单暂不符合认领条件",
  GUEST_ORDER_ALREADY_OWNED: "该游客订单已在当前账号名下，无需重复认领",
  CAPTCHA_MISSING: "请输入图形验证码",
  CAPTCHA_EXPIRED: "图形验证码已过期，请刷新后重新输入",
  CAPTCHA_MISMATCH: "图形验证码不正确，请重新输入",
  AGREEMENT_REQUIRED: "请先阅读并勾选同意用户协议与隐私政策",
  EMAIL_NOT_VERIFIED: "当前账号邮箱尚未完成验证，请先验证邮箱后再操作",
  INVOICE_FEE_ORDER_PENDING: "您有一笔待支付的开票手续费订单，请先完成或取消",
  PAYMENT_REVIEW_CONFLICT: "该订单存在审核冲突，请联系客服处理",
  INVALID_RETURN_URL: "支付回调地址无效，请刷新页面或更新客户端后重试",
  INVALID_PAYMENT_TYPE: "暂不支持所选支付方式，请更换其他方式",
  GROUP_TYPE_MISMATCH: "所选分组类型不匹配，请刷新后重新选择",
  RELEASE_CAPABILITY_PENDING: "该功能正在上线中，请稍后再试",
  ORDER_INVOICED: "该订单已开具或正在申请发票，暂不可退款",
  PAYMENT_METHOD_CURRENCY_CONFLICT:
    "所选支付方式不支持当前结算币种，请更换支付方式",
  PAYMENT_SUBTYPE_REQUIRED: "请选择具体的支付渠道子方式后重试",
  PAYMENT_PROVIDER_UNAVAILABLE:
    "当前支付通道暂时不可用，请更换其他支付方式或稍后再试",
  PAYMENT_TYPE_NOT_SUPPORTED: "暂不支持所选支付方式，请更换其他方式",
  PAYMENT_ORDER_NOT_FOUND: "未找到该支付订单，请刷新订单列表后重试",
  REFUND_DISABLED: "当前未开放自助退款，如有需要请提交工单联系客服",
  REFUND_AMOUNT_EXCEEDED: "申请退款金额超过可退上限，请核对后重试",
  COUPON_REQUEST_CHANGED: "订单金额或支付方式已变化，请重新确认优惠券后再提交",
  BINANCE_COUPON_UNSUPPORTED: "币安支付暂不支持叠加使用优惠券",
  OKX_COUPON_UNSUPPORTED: "OKX 支付暂不支持叠加使用优惠券",
  SUPPORT_TICKET_STATUS_INVALID: "当前工单状态不支持此操作，请刷新后重试",
  CHECKIN_INACTIVITY_RESET:
    "连续签到期间未调用 API，签到临时余额和连续天数已清零，请先调用一次 API 再来签到",
  IDENTITY_UNBIND_LAST_METHOD:
    "无法解绑唯一的登录方式，请先绑定邮箱或其他第三方账号",
  EMAIL_BINDING_REQUIRED: "请先绑定并验证登录邮箱后再进行此操作",
  TOTP_CACHE_UNAVAILABLE: "两步验证服务暂时不可用，请稍后再试",
  TOTP_VERIFY_ERROR: "两步验证校验失败，请稍后重试",
};

/** 要等多久：一分半以内按秒，再长按分钟（向上取整）。 */
export function formatWait(t: TFunction, seconds: number): string {
  return seconds < 90
    ? t("luchikey.errors.waitSeconds", { count: seconds })
    : t("luchikey.errors.waitMinutes", { count: Math.ceil(seconds / 60) });
}

export function relayErrorMessage(t: TFunction, error: unknown): string {
  if (!isRelayError(error)) {
    return t("luchikey.errors.unknown", {
      message: extractErrorMessage(error) || String(error),
    });
  }
  if (error.reason) {
    const withMetadata = resolveMetadataReason(t, error.reason, error.metadata);
    if (withMetadata) return withMetadata;
  }
  // 只认表里自己的键：原因码碰巧是 `constructor` 这类原型上的名字时不能取到函数
  const byReason =
    error.reason &&
    Object.prototype.hasOwnProperty.call(REASON_KEYS, error.reason)
      ? REASON_KEYS[error.reason]
      : undefined;
  if (byReason) {
    const fallback =
      error.reason &&
      Object.prototype.hasOwnProperty.call(INVOICE_ERROR_DEFAULTS, error.reason)
        ? INVOICE_ERROR_DEFAULTS[error.reason]
        : undefined;
    const params: Record<string, string> = {
      ...(error.metadata ?? {}),
      ...(error.metadata?.order_no && !error.metadata?.order
        ? { order: error.metadata.order_no }
        : {}),
      ...(error.metadata?.invoice_no && !error.metadata?.invoiceNo
        ? { invoiceNo: error.metadata.invoice_no }
        : {}),
    };
    return fallback
      ? t(byReason, { ...params, defaultValue: fallback })
      : t(byReason, params);
  }
  switch (error.kind) {
    case "clientCancelled":
      return t("luchikey.relayErrors.clientCancelled", {
        defaultValue: "请求已取消，请需要时重试",
      });
    case "paymentRequired":
      return t("luchikey.relayErrors.paymentRequired", {
        defaultValue: "账户余额不足，请先充值后再试",
      });
    case "rateLimited":
      return error.retryAfter
        ? t("luchikey.errors.rateLimited", {
            wait: formatWait(t, error.retryAfter),
          })
        : t("luchikey.errors.rateLimitedSoon");
    // 网关发布新版的几分钟里，个别按钮会回 503 并说明等多久
    case "server":
      return error.retryAfter
        ? t("luchikey.errors.serverBusy", {
            wait: formatWait(t, error.retryAfter),
          })
        : t("luchikey.errors.server");
    case "local":
      return t("luchikey.errors.local", { message: error.message });
    default:
      return t(`luchikey.errors.${error.kind}`);
  }
}

/** 登录没了（过期或根本没登录）：界面回到未登录状态，不当普通错误提示。 */
export function isSignedOutError(error: unknown): error is RelayError {
  return (
    isRelayError(error) &&
    (error.kind === "sessionExpired" || error.kind === "notSignedIn")
  );
}

/** 连不上网关这类暂时的错误：保留上次的数据，变灰显示。 */
export function isTransientError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.kind === "network" ||
      error.kind === "timeout" ||
      error.kind === "server" ||
      error.kind === "rateLimited")
  );
}
