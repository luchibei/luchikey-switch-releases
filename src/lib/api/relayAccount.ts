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
  | "forbidden"
  | "invalidRequest"
  | "notFound"
  | "conflict"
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
}

export interface RelayAgreementDocument {
  id: string;
  title: string;
  /** Markdown 原文：按纯文本显示，不当 HTML 渲染 */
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
  group: RelayGroup | null;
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
  /** 这一次新建的幂等键（UUID）：同一份表单重试时给同一个，不会建出两把 */
  requestId?: string | null;
}

export interface RelayRedeemResult {
  /** `balance`、`concurrency`、`subscription`…… */
  type: string;
  value: number;
  validityDays: number;
  group: { name: string } | null;
}

export const relayAccountApi = {
  /** 当前账号状态（第一次调用时恢复上次记住的登录，不联网） */
  status: (): Promise<RelayAccountStatus> => invoke("relay_account_status"),

  /** 登录前要勾选同意的协议 */
  loginAgreement: (): Promise<RelayLoginAgreement> =>
    invoke("relay_login_agreement"),

  /** 换一张图形验证码（一次性；每次登录失败后都要换） */
  captcha: (): Promise<RelayCaptcha> => invoke("relay_auth_captcha"),

  login: (input: RelayLoginInput): Promise<RelayLoginOutcome> =>
    invoke("relay_auth_login", { input }),

  loginTwoFactor: (code: string): Promise<RelayLoginOutcome> =>
    invoke("relay_auth_login_2fa", { code }),

  /** 退出登录；已配置给工具的 Key 不受影响 */
  logout: (): Promise<RelayLogoutOutcome> => invoke("relay_auth_logout"),

  dashboard: (): Promise<RelayDashboardStats> => invoke("relay_dashboard"),

  /** 截至网关的「今天」近 8 天按天的花费（首页只画最后 7 天） */
  usageTrend: (): Promise<RelayUsageTrend> => invoke("relay_usage_trend"),

  keys: (): Promise<RelayApiKey[]> => invoke("relay_keys_list"),

  keysUsage: (ids: number[]): Promise<RelayKeyUsage[]> =>
    invoke("relay_keys_usage", { ids }),

  groups: (): Promise<RelayGroup[]> => invoke("relay_groups_list"),

  createKey: (input: RelayCreateKeyInput): Promise<RelayApiKey> =>
    invoke("relay_key_create", {
      input: {
        name: input.name,
        groupId: input.groupId ?? null,
        groupIds: input.groupIds ?? null,
        quota: input.quota ?? null,
        expiresInDays: input.expiresInDays ?? null,
        requestId: input.requestId ?? null,
      },
    }),

  deleteKey: (id: number): Promise<void> => invoke("relay_key_delete", { id }),

  redeem: (code: string): Promise<RelayRedeemResult> =>
    invoke("relay_redeem", { code }),
};
