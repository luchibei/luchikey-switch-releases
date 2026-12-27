import { invoke } from "@tauri-apps/api/core";

/**
 * LuchiKey 版：应用里的中转站账号（后端见 `src-tauri/src/relay_account`）。
 *
 * 会话由后端管：访问令牌只在内存，刷新令牌在系统凭据库；前端拿不到任何令牌。
 * 出错时 Promise 以 {@link RelayError} 拒绝，按 `kind` 提示（文案见 `src/lib/luchikey/relayErrors.ts`）。
 */

export type RelayErrorKind =
  | "network"
  | "timeout"
  | "rateLimited"
  | "captchaInvalid"
  | "invalidCredentials"
  | "twoFactorInvalid"
  | "twoFactorExpired"
  | "notSignedIn"
  | "sessionExpired"
  | "accountDisabled"
  | "paymentRequired"
  | "forbidden"
  | "invalidRequest"
  | "notFound"
  | "conflict"
  | "clientCancelled"
  | "server"
  | "unexpectedResponse"
  | "local";

export interface RelayError {
  kind: RelayErrorKind;
  /** 网关的原因码，如 `REDEEM_CODE_USED` */
  reason?: string;
  status?: number;
  /** 限流时要等的秒数 */
  retryAfter?: number;
  /** 网关附加的结构化参数（如 `{ min, max, currency }`、`{ amount, fee }`、`{ order }`） */
  metadata?: Record<string, string>;
  message: string;
}

export function isRelayError(value: unknown): value is RelayError {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === "string" &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

export interface RelayAccountUser {
  id: number;
  email: string;
  username: string;
}

export interface RelayAccountStatus {
  signedIn: boolean;
  user: RelayAccountUser | null;
  /** 登录记在系统凭据库里，重启后仍是登录状态 */
  remembered: boolean;
  /** 密码已通过，正等两步验证码 */
  twoFactorPending: boolean;
  host: string;
  /** 当前实际命中的网关 origin（主域不可达回退 `.cn` 时为 `.cn` origin） */
  effectiveOrigin?: string;
  /** 用户手动固定的网关站点 origin；null/undefined 表示自动选优 */
  preferredOrigin?: string | null;
  /** 所有可用的候选网关站点 origin 列表 */
  availableOrigins?: string[];
  /** 凭据库瞬时错误回退快照（仅含镜像 origin 变更，前端勿据此覆盖 signedIn/user） */
  transientSnapshot?: boolean;
}

export interface RelayAgreementDocument {
  id: string;
  title: string;
  /** Markdown 原文：用 NoticeMarkdown 安全渲染（丢弃 HTML、不加载远程图片），不当 HTML 插入 */
  contentMd: string;
}

/** 登录前要勾选同意的协议（和网页版登录页同一份，按 `revision` 记住同意过哪一版） */
export interface RelayLoginAgreement {
  enabled: boolean;
  mode: string;
  revision: string;
  updatedAt: string;
  documents: RelayAgreementDocument[];
}

export interface RelayCaptcha {
  captchaId: string;
  /** `data:image/png;base64,...` */
  imageDataUrl: string;
  /** 秒 */
  expiresIn: number;
}

export interface RelayLoginInput {
  email: string;
  password: string;
  captchaId: string;
  captchaAnswer: string;
}

export type RelayLoginOutcome =
  | { status: "signedIn"; account: RelayAccountStatus }
  | { status: "twoFactorRequired"; emailMasked: string };

export interface RelayEmailCodeLoginInput {
  email: string;
  code: string;
  confirmCreate?: boolean;
  agreementAccepted?: boolean;
  affCode?: string;
  ref?: string;
  inviteCode?: string;
}

export type RelayEmailCodeLoginOutcome =
  | { status: "signedIn"; account: RelayAccountStatus; createdAccount: boolean }
  | { status: "twoFactorRequired"; emailMasked: string }
  | {
      status: "needsCreateConfirmation";
      email: string;
      suggestedEmail?: string;
    };

export interface SavedFileResult {
  saved: boolean;
  path?: string;
  filename: string;
}

export interface RelayLogoutOutcome {
  /** 网关那边的会话也注销了（失败不影响本机退出） */
  serverSignedOut: boolean;
}

export interface RelayDashboardStats {
  balance: number;
  availableBalance: number;
  /** 还没过期的签到赠送余额 */
  activeTemporaryBalance: number;
  temporaryBalanceExpiresAt: string | null;
  totalApiKeys: number;
  activeApiKeys: number;
  todayRequests: number;
  todayActualCost: number;
  totalActualCost: number;
  // 以下和网页控制台首页对齐；后端总会给（旧网关不给的是 0 / 空列表）
  totalRequests?: number;
  /** 按标准价算的花费（`*ActualCost` 是实际扣的） */
  todayCost?: number;
  totalCost?: number;
  todayInputTokens?: number;
  todayOutputTokens?: number;
  todayCacheCreationTokens?: number;
  todayCacheReadTokens?: number;
  todayTokens?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalCacheCreationTokens?: number;
  totalCacheReadTokens?: number;
  totalTokens?: number;
  averageDurationMs?: number;
  /** 近 5 分钟平均每分钟请求数 */
  rpm?: number;
  /** 近 5 分钟平均每分钟 Token 数 */
  tpm?: number;
  /** 按平台拆分（没有用量的平台网关不给） */
  byPlatform?: RelayPlatformStats[];
  /** 昨日阶梯用量折扣排名（仅已发布快照时网关返回） */
  usageDiscountRanks?: RelayPrivateUsageRank[];
  /** 昨日个人全站消费排名（仅已发布快照时网关返回） */
  yesterdaySiteRank?: RelayPersonalSiteRank | null;
}

/** 阶梯用量折扣排名迷你分布图（对齐后端 `PrivateRankChart`） */
export interface RelayPrivateRankChart {
  topPercent: number;
  ownBin: number;
  bars: number[];
  points: number[];
}

/** 单个分组的昨日用量折扣排名（对齐后端 `PrivateUsageRank`） */
export interface RelayPrivateUsageRank {
  chart?: RelayPrivateRankChart | null;
  groupId: number;
  day: string;
  rank: number;
}

/** 昨日个人全站消费排名（对齐后端 `PersonalSiteRank`） */
export interface RelayPersonalSiteRank {
  day: string;
  rank: number;
}

/** 首页统计里一个平台的用量 */
export interface RelayPlatformStats {
  /** `anthropic`、`openai`、`gemini`…… */
  platform: string;
  totalRequests: number;
  totalTokens: number;
  totalActualCost: number;
  todayRequests: number;
  todayTokens: number;
  todayActualCost: number;
}

/** 一天的花费（首页「近 7 天花费」图） */
export interface RelayUsageTrendDay {
  /** `YYYY-MM-DD`，按网关的时区（和「今日花费」的「今日」一致） */
  date: string;
  requests: number;
  actualCost: number;
}

/** 近几天按天的花费；没有用量的日子网关不给 */
export interface RelayUsageTrend {
  days: RelayUsageTrendDay[];
  /** 网关的「今天」（`YYYY-MM-DD`） */
  endDate: string;
}

export interface RelayGroup {
  id: number;
  name: string;
  description: string;
  /** `anthropic`、`openai`、`gemini`、`antigravity`…… */
  platform: string;
  rateMultiplier: number;
  subscriptionType: string;
  claudeCodeOnly: boolean;
  allowMessagesDispatch: boolean;
  // 以下和网页控制台的分组卡片对齐；后端总会给（旧网关不给的按「没有这个限制」算）
  /**
   * 高峰时段倍率开没开：开了的话每天 `peakStart`–`peakEnd`（`HH:MM`，含头不含尾，网关的时区）
   * 在 `rateMultiplier` 上再乘 `peakRateMultiplier`
   */
  peakRateEnabled?: boolean;
  peakStart?: string;
  peakEnd?: string;
  peakRateMultiplier?: number;
  allowImageGeneration?: boolean;
  imageCountBilling?: boolean;
  imagePrice1k?: number | null;
  /** 快速模式的倍率；网关没配时是 null */
  fastMultiplier?: number | null;
  /** 每分钟请求数上限，0 = 不限 */
  rpmLimit?: number;
  /** 思考强度上限（`low`、`medium`、`high`……），空串 = 不限 */
  maxReasoningEffort?: string;
}

export interface RelayApiKey {
  id: number;
  /** 完整的 Key：写进工具配置用，界面上只显示打码的 */
  key: string;
  name: string;
  groupId: number | null;
  groupIds: number[] | null;
  /** `active`、`inactive`、`quota_exhausted`、`expired`…… */
  status: string;
  quota: number;
  quotaUsed: number;
  expiresAt: string | null;
  rateLimit5h: number;
  usage5h: number;
  reset5hAt: string | null;
  rateLimit1d: number;
  usage1d: number;
  rateLimit7d: number;
  usage7d: number;
  /** 按 Key 的 OpenAI 默认档位：网关已退役（处理请求时不看），只为读得出老 Key 才留着 */
  openaiDefaultServiceTier?: "default" | "priority" | "ultrafast" | null;
  openaiDefaultFastMode?: boolean;
  group: RelayGroup | null;
  // 以下和网页控制台的 Key 列表对齐（ISO 时间）；旧网关不给的是 null
  createdAt?: string | null;
  /** 没用过是 null */
  lastUsedAt?: string | null;
  lastUsedIp?: string | null;
  /** 1 天、7 天限额窗口什么时候重置（窗口还没开始时是 null） */
  reset1dAt?: string | null;
  reset7dAt?: string | null;
  /** IP 白名单 / 黑名单（IP 或网段）：没设是空列表（后端总会给，可选只是为了旧的测试数据） */
  ipWhitelist?: string[];
  ipBlacklist?: string[];
  /** 这把 Key 的并发上限，0 = 不额外限制 */
  concurrencyLimit?: number;
}

export interface RelayKeyUsage {
  apiKeyId: number;
  todayActualCost: number;
  /** 近 30 天 */
  totalActualCost: number;
}

export interface RelayCreateKeyInput {
  name: string;
  groupId?: number | null;
  /** 「同时使用其他分组」：全部分组，主分组排第一 */
  groupIds?: number[] | null;
  /** 额度上限（美元），不填是不限 */
  quota?: number | null;
  /** 多少天后过期，不填是长期有效 */
  expiresInDays?: number | null;
  /** 精确到期时间（RFC3339 UTC，优先级高于 expiresInDays） */
  expiresAt?: string | null;
  /** 这一次新建的幂等键（UUID）：同一份表单重试时给同一个，不会建出两把 */
  requestId?: string | null;
  /**
   * 自己定的 Key 值：16–128 位，只能有字母、数字、`_`、`-`。不合规在本机就拒绝，原因码和网关
   * 一样：太短回 `API_KEY_TOO_SHORT`，有别的字符回 `API_KEY_INVALID_CHARS`；超过 128 位网关
   * 没有对应的码，回不带原因码的 `invalidRequest`。不给或空串是让网关生成。重复时网关回
   * `conflict` / `API_KEY_EXISTS`。
   */
  customKey?: string | null;
  /** 并发上限：0 到 1,000,000 的整数，0 或不给 = 不额外限制；不在范围内回 `INVALID_CONCURRENCY_LIMIT` */
  concurrencyLimit?: number | null;
  /** 5 小时 / 1 天 / 7 天花费上限（美元）：0 到 1,000,000，0 或不给 = 不限；不合规回 `API_KEY_LIMIT_INVALID` */
  rateLimit5h?: number | null;
  rateLimit1d?: number | null;
  rateLimit7d?: number | null;
  /**
   * IP 白名单 / 黑名单：一条一个 IP 或网段（如 `203.0.113.8`、`10.0.0.0/24`），最多 100 条。
   * 首尾空白、空行、重复的后端会去掉；不给或空列表 = 不限。写错回 `INVALID_IP_PATTERN`。
   */
  ipWhitelist?: string[] | null;
  ipBlacklist?: string[] | null;
  /** 允许调用的模型白名单；空或不给表示不限模型 */
  allowedModels?: string[] | null;
}

/** 新建 Key 的数：NaN、Infinity 经 JSON 会变成 null（被当成「不限」），并发上限得是整数，都在本机先拦下 */
function invalidKeyLimits(input: RelayCreateKeyInput): RelayError | null {
  const spend = [
    input.quota,
    input.rateLimit5h,
    input.rateLimit1d,
    input.rateLimit7d,
  ];
  if (spend.some((value) => value != null && !Number.isFinite(value))) {
    return {
      kind: "invalidRequest",
      reason: "API_KEY_LIMIT_INVALID",
      message: "relay_key_create: invalid limit",
    };
  }
  const concurrency = input.concurrencyLimit;
  if (concurrency != null && !Number.isSafeInteger(concurrency)) {
    return {
      kind: "invalidRequest",
      reason: "INVALID_CONCURRENCY_LIMIT",
      message: "relay_key_create: invalid concurrency limit",
    };
  }
  return null;
}

/** 交给 `relay_key_create` 的参数：没给的限额、名单不带（后端也只把设了的转给网关） */
function createKeyArgs(input: RelayCreateKeyInput) {
  const optional = {
    expiresAt: input.expiresAt,
    customKey: input.customKey,
    concurrencyLimit: input.concurrencyLimit,
    rateLimit5h: input.rateLimit5h,
    rateLimit1d: input.rateLimit1d,
    rateLimit7d: input.rateLimit7d,
    ipWhitelist: input.ipWhitelist,
    ipBlacklist: input.ipBlacklist,
    allowedModels:
      input.allowedModels && input.allowedModels.length > 0
        ? input.allowedModels
        : undefined,
  };
  return {
    name: input.name,
    groupId: input.groupId ?? null,
    groupIds: input.groupIds ?? null,
    quota: input.quota ?? null,
    expiresInDays: input.expiresInDays ?? null,
    requestId: input.requestId ?? null,
    // 给了才带：不给时让网关生成 Key、不设限
    ...Object.fromEntries(
      Object.entries(optional).filter(
        ([, value]) => value !== undefined && value !== null && value !== "",
      ),
    ),
  };
}

export type RelayKeyTestErrorKind =
  | "network"
  | "timeout"
  /** 401：Key 不对、已停用，或账号有问题 */
  | "unauthorized"
  /** 402：余额不足或需要付费 */
  | "paymentRequired"
  /** 403：Key 过期、分组不让用、IP 不在白名单……（看 `reason`） */
  | "forbidden"
  /** 429：被限流 */
  | "rateLimited"
  /** 499：客户端取消请求（`CLIENT_CLOSED_REQUEST`） */
  | "clientCancelled"
  | "server"
  | "unexpectedResponse";

/** 一把 Key 连不连得通（{@link relayAccountApi.testKey}）：只有结果，不带 Key */
export interface RelayKeyTestResult {
  /** 网关认这把 Key，并回了模型列表。不代表余额、额度够用：要模型列表时网关不查这两样 */
  ok: boolean;
  /** HTTP 状态码（连上了网关才有） */
  status?: number;
  latencyMs: number;
  /** 这把 Key 能用的模型数（`ok` 时才有） */
  modelCount?: number;
  /** 这把 Key 实际发现的模型 ID 列表（已去重并限制上限，仅 `ok` 时返回） */
  models?: string[];
  /** 没通的话是哪一类（`ok` 时没有） */
  errorKind?: RelayKeyTestErrorKind;
  /** 网关的原因码，如 `INVALID_API_KEY`、`API_KEY_DISABLED`、`API_KEY_EXPIRED` */
  reason?: string;
}

export interface RelayRedeemResult {
  /** `balance`、`concurrency`、`subscription`…… */
  type: string;
  value: number;
  validityDays: number;
  group: { name: string } | null;
}

/**
 * 改密码、退出所有设备、换登录邮箱、重设密码之后：这个应用的登录是不是也没了。
 * `true` 时后端已经忘掉了会话（内存、凭据库），界面回到登录页。
 */
export interface RelaySignedOutOutcome {
  signedOut: boolean;
}

export interface RelayChangePasswordInput {
  oldPassword: string;
  newPassword: string;
}

/** 绑定或更换登录邮箱：第一次绑定时 `password` 是新设的密码，换邮箱时是当前密码 */
export interface RelayBindEmailInput {
  email: string;
  /** 发到新邮箱的 6 位验证码 */
  verifyCode: string;
  password: string;
  /** 账号还没有真的邮箱（第三方登录注册的） */
  firstBind: boolean;
}

export interface RelayRegisterInput {
  email: string;
  password: string;
  /** 网关开了邮件验证时要带 */
  verifyCode?: string | null;
  invitationCode?: string | null;
  promoCode?: string | null;
  /** 邀请返利码（朋友的邀请链接里的 `aff`） */
  affCode?: string | null;
  /** 未开启邮箱验证（直接注册）时需带本地图形验证码 */
  captchaId?: string | null;
  captchaAnswer?: string | null;
}

/** 用邮件里的重设链接改密码：邮箱和令牌从链接里取（{@link parseResetLink}） */
export interface RelayResetPasswordInput {
  email: string;
  token: string;
  newPassword: string;
}

export const relayAccountApi = {
  /** 当前账号状态（第一次调用时恢复上次记住的登录，不联网） */
  status: (): Promise<RelayAccountStatus> => invoke("relay_account_status"),

  /** 手动切换或重置中转站网关域名端点（null 恢复自动选优） */
  setPreferredOrigin: (origin: string | null): Promise<RelayAccountStatus> =>
    invoke("relay_set_preferred_origin", { origin }),

  /** 登录前要勾选同意的协议 */
  loginAgreement: (): Promise<RelayLoginAgreement> =>
    invoke("relay_login_agreement"),

  /** 换一张图形验证码（一次性；每次登录失败后都要换） */
  captcha: (): Promise<RelayCaptcha> => invoke("relay_auth_captcha"),

  login: (input: RelayLoginInput): Promise<RelayLoginOutcome> =>
    invoke("relay_auth_login", { input }),

  loginWithEmailCode: (
    input: RelayEmailCodeLoginInput,
  ): Promise<RelayEmailCodeLoginOutcome> =>
    invoke("relay_login_with_code", { input }),

  loginTwoFactor: (code: string): Promise<RelayLoginOutcome> =>
    invoke("relay_auth_login_2fa", { code }),

  /** 下载已开具的发票文件（PDF 或原件 OFD/XML），全程在 Rust 完成并弹原生保存框 */
  downloadInvoiceFile: (
    invoiceId: number,
    kind: "pdf" | "original",
  ): Promise<SavedFileResult> =>
    invoke("relay_download_invoice_file", { invoiceId, kind }),

  /** 打开或在文件管理器中显示近期下载保存的发票文件（受 Rust 白名单与 host_open 保护） */
  openSavedInvoiceFile: (path: string, reveal: boolean): Promise<void> =>
    invoke("relay_open_saved_invoice_file", { path, reveal }),

  /** 服务端一次性导出用量 CSV 并弹原生保存框 */
  exportUsageCsv: (query: Record<string, string>): Promise<SavedFileResult> =>
    invoke("relay_export_usage_csv", { query }),

  /** 一键免密登录官方代充商店（换票码仅经 Rust 和系统浏览器，不进 WebView）；新版返回降级信息 */
  openShopSso: (
    theme?: string,
    lang?: string,
  ): Promise<{
    outcome: "signedIn" | "plain";
    fallbackKind?: string | null;
  } | void> =>
    invoke("relay_open_shop_sso", {
      theme: theme ?? null,
      lang: lang ?? null,
    }),

  /** 退出登录；已配置给工具的 Key 不受影响 */
  logout: (): Promise<RelayLogoutOutcome> => invoke("relay_auth_logout"),

  dashboard: (): Promise<RelayDashboardStats> => invoke("relay_dashboard"),

  /** 截至网关的「今天」近 8 天按天的花费（首页只画最后 7 天） */
  usageTrend: (): Promise<RelayUsageTrend> => invoke("relay_usage_trend"),

  keys: (): Promise<RelayApiKey[]> => invoke("relay_keys_list"),

  keysUsage: (ids: number[]): Promise<RelayKeyUsage[]> =>
    invoke("relay_keys_usage", { ids }),

  groups: (): Promise<RelayGroup[]> => invoke("relay_groups_list"),

  /**
   * 新建一把 Key。按 Key 的 OpenAI 默认档位网关已退役，不再发。限额不合规时不发请求，以带原因码
   * 的 {@link RelayError} 拒绝：JSON 带不了的数（NaN、Infinity、小数的并发上限）这里拦，负数和
   * 超过 1,000,000 的后端拦。这两个原因码只有应用在用（取自网关 service 层的同名码），网关的
   * 接口对同样的输入回的是不带原因码的 400。
   */
  createKey: (input: RelayCreateKeyInput): Promise<RelayApiKey> => {
    const refused = invalidKeyLimits(input);
    return refused
      ? Promise.reject(refused)
      : invoke("relay_key_create", { input: createKeyArgs(input) });
  },

  deleteKey: (id: number): Promise<void> => invoke("relay_key_delete", { id }),

  /**
   * 测一把 Key 连不连得通（按 ID）：Key 在后端查、在后端用，这里只拿到结果。
   * Key 不通、网络不通是 `ok: false` 的结果；这把 Key 查不到、登录失效才以 {@link RelayError} 拒绝。
   */
  testKey: (id: number): Promise<RelayKeyTestResult> =>
    invoke("relay_key_test", { id }),

  redeem: (code: string): Promise<RelayRedeemResult> =>
    invoke("relay_redeem", { code }),

  // ── 账号与安全（第 4 批）：带密码或令牌的、会让网关作废这个应用登录的，走单独的命令 ──

  /** 改密码：成功后所有设备（包括这个应用）都要重新登录 */
  changePassword: (
    input: RelayChangePasswordInput,
  ): Promise<RelaySignedOutOutcome> =>
    invoke("relay_change_password", { input }),

  /** 退出所有设备（网页、别的电脑、这个应用；MCP 授权也收回，API Key 不受影响） */
  revokeAllSessions: (): Promise<RelaySignedOutOutcome> =>
    invoke("relay_revoke_all_sessions"),

  /** 绑定或更换登录邮箱：成功后所有设备都要重新登录 */
  bindEmail: (input: RelayBindEmailInput): Promise<RelaySignedOutOutcome> =>
    invoke("relay_bind_email", { input }),

  /** 删除一个通行密钥（要当前密码；不影响登录） */
  deletePasskey: (id: number, password: string): Promise<void> =>
    invoke("relay_delete_passkey", { id, password }),

  /** 注册：成功后直接登录（和登录一样记住登录） */
  register: (input: RelayRegisterInput): Promise<RelayLoginOutcome> =>
    invoke("relay_register", {
      input: {
        email: input.email,
        password: input.password,
        verifyCode: input.verifyCode ?? null,
        invitationCode: input.invitationCode ?? null,
        promoCode: input.promoCode ?? null,
        affCode: input.affCode ?? null,
        ...(input.captchaId ? { captchaId: input.captchaId } : {}),
        ...(input.captchaAnswer ? { captchaAnswer: input.captchaAnswer } : {}),
      },
    }),

  /** 用邮件里的链接重设密码；应用正登录着同一个账号时也会退出 */
  resetPassword: (
    input: RelayResetPasswordInput,
  ): Promise<RelaySignedOutOutcome> =>
    invoke("relay_reset_password", { input }),
};

/** 独立导出的 typed Tauri 命令封装，便于业务模块按需引用 */
export function downloadInvoiceFile(
  invoiceId: number,
  kind: "pdf" | "original",
): Promise<SavedFileResult> {
  return relayAccountApi.downloadInvoiceFile(invoiceId, kind);
}

export function openSavedInvoiceFile(
  path: string,
  reveal: boolean,
): Promise<void> {
  return relayAccountApi.openSavedInvoiceFile(path, reveal);
}

export function openShopSso(
  theme?: string,
  lang?: string,
): Promise<{
  outcome: "signedIn" | "plain";
  fallbackKind?: string | null;
} | void> {
  return relayAccountApi.openShopSso(theme, lang);
}
