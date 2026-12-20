import { z } from "zod";
import {
  bool,
  list,
  num,
  optionalNum,
  optionalStr,
  relayCall,
  str,
  type RelayEndpoint,
} from "./relayGateway";

/**
 * LuchiKey 版（第 4 批）：个人资料、余额不足提醒、通知邮箱、绑定登录邮箱前的验证码。
 *
 * 网关的 `GET /user/profile` 比 `/auth/me` 全（余额提醒的设置、通知邮箱、绑定了哪些登录方式）。
 * 改资料、验证 / 开关 / 移除通知邮箱都回整份资料：能认出来就直接用（少查一次），认不出来回
 * `null`，调用方重新查一次（操作本身已经成功了，不能因为回应的格式报错）。
 */

const NotifyEmailSchema = z
  .object({ email: str(), disabled: bool(), verified: bool() })
  .transform((entry) => ({
    email: entry.email,
    /** 用户在这一行上关掉了提醒 */
    disabled: entry.disabled,
    verified: entry.verified,
  }));

export type NotifyEmail = z.output<typeof NotifyEmailSchema>;

/** 用户自己能设的阈值是美元；`percentage`（按累计充值的百分比）只有管理员能设，这里只读 */
export type ThresholdType = "fixed" | "percentage";

const IdentitySummaryBoundSchema = z
  .object({ bound: bool() })
  .nullish()
  .catch(null);

const IdentityBindingMapSchema = z
  .record(z.string(), IdentitySummaryBoundSchema)
  .nullish()
  .catch(null);

export const ProfileSchema = z
  .object({
    // 认整份资料的依据：编号和邮箱必须在（其余缺了给默认值）
    id: z.number(),
    email: z.string(),
    username: str(),
    role: str(),
    status: str(),
    balance: num(),
    // 进行中的任务（如批量生图）先冻结的金额；老网关没有这个字段时当 0
    frozen_balance: num(),
    concurrency: num(),
    created_at: optionalStr(),
    avatar_url: optionalStr(),
    balance_notify_enabled: bool(true),
    balance_notify_threshold_type: str("fixed"),
    balance_notify_threshold: optionalNum(),
    balance_notify_extra_emails: list(NotifyEmailSchema),
    total_recharged: num(),
    // 老网关没有这个字段：当作有邮箱（能改密码）
    email_bound: bool(true),
    google_bound: bool(),
    github_bound: bool(),
    linuxdo_bound: bool(),
    oidc_bound: bool(),
    wechat_bound: bool(),
    qq_bound: bool(),
    dingtalk_bound: bool(),
    // 线上 userProfileResponse 中 qq 绑定状态位于 identities.qq.bound / auth_bindings.qq.bound（无顶层 qq_bound）
    identities: IdentityBindingMapSchema,
    auth_bindings: IdentityBindingMapSchema,
    identity_bindings: IdentityBindingMapSchema,
  })
  .transform((profile) => {
    const nestedBound = (key: string): boolean =>
      Boolean(
        profile.identities?.[key]?.bound ||
          profile.auth_bindings?.[key]?.bound ||
          profile.identity_bindings?.[key]?.bound,
      );
    return {
      id: profile.id,
      email: profile.email,
      username: profile.username,
      role: profile.role,
      status: profile.status,
      balance: profile.balance,
      /** 冻结金额（美元）：任务结束后按实际用量结算；可用余额 + 冻结金额 = 总余额 */
      frozenBalance: profile.frozen_balance,
      concurrency: profile.concurrency,
      createdAt: profile.created_at,
      /** `data:image/...` 或 http(s) 地址；没设时 null */
      avatarUrl: profile.avatar_url,
      balanceNotify: {
        enabled: profile.balance_notify_enabled,
        thresholdType: (profile.balance_notify_threshold_type === "percentage"
          ? "percentage"
          : "fixed") as ThresholdType,
        /** 没设时 null（用站点的默认阈值） */
        threshold: profile.balance_notify_threshold,
        extraEmails: profile.balance_notify_extra_emails,
      },
      totalRecharged: profile.total_recharged,
      /**
       * 账号有真的登录邮箱（`false`：第三方登录注册的，还没有邮箱和密码，不能改密码；
       * 先绑定邮箱，绑定时设的密码就是登录密码）
       */
      emailBound: profile.email_bound,
      /** 绑定了的第三方登录 */
      thirdParty: {
        google: profile.google_bound || nestedBound("google"),
        github: profile.github_bound || nestedBound("github"),
        linuxdo: profile.linuxdo_bound || nestedBound("linuxdo"),
        oidc: profile.oidc_bound || nestedBound("oidc"),
        wechat: profile.wechat_bound || nestedBound("wechat"),
        qq: profile.qq_bound || nestedBound("qq"),
        dingtalk: profile.dingtalk_bound || nestedBound("dingtalk"),
      },
    };
  });

type ParsedProfile = z.output<typeof ProfileSchema>;

/**
 * 解析出来的资料一定带 `frozenBalance`（缺了是 0）；类型上把它标成可选，
 * 手写的资料（测试夹具、乐观更新）可以不写它，读的地方按 `?? 0` 处理。
 */
export type Profile = Omit<ParsedProfile, "frozenBalance" | "thirdParty"> & {
  frozenBalance?: number;
  thirdParty: {
    google?: boolean;
    github?: boolean;
    linuxdo: boolean;
    oidc: boolean;
    wechat: boolean;
    qq?: boolean;
    dingtalk: boolean;
  };
};

export type ThirdPartyProvider =
  | "google"
  | "github"
  | "oidc"
  | "linuxdo"
  | "wechat"
  | "qq"
  | "dingtalk";

const IdentityBindStartSchema = z
  .object({
    auth_url: optionalStr(),
    authorize_url: optionalStr(),
    url: optionalStr(),
    redirect_url: optionalStr(),
  })
  .transform((d) => ({
    authUrl: d.auth_url ?? d.authorize_url ?? d.url ?? d.redirect_url ?? "",
  }));

export type IdentityBindStartResult = z.output<typeof IdentityBindStartSchema>;

/** 改资料：只发给了的字段 */
export interface ProfileUpdate {
  /** 用户名（网关最多 100 字节，见 `MAX_USERNAME_BYTES`） */
  username?: string;
  /** `data:image/...`；空串是删掉头像。网关收 100 KB 以内，但白名单的请求体最多 32 KB，所以界面先压到 20 KB 左右 */
  avatarUrl?: string;
  balanceNotifyEnabled?: boolean;
  /** 余额低于多少美元时提醒；0 是恢复站点的默认值 */
  balanceNotifyThreshold?: number;
}

function updateBody(update: ProfileUpdate): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (update.username !== undefined) body.username = update.username;
  if (update.avatarUrl !== undefined) body.avatar_url = update.avatarUrl;
  if (update.balanceNotifyEnabled !== undefined) {
    body.balance_notify_enabled = update.balanceNotifyEnabled;
  }
  if (update.balanceNotifyThreshold !== undefined) {
    body.balance_notify_threshold = update.balanceNotifyThreshold;
  }
  return body;
}

/** 回应是整份资料就用它，认不出来回 null（调用方重新查） */
async function callForProfile(
  endpoint: RelayEndpoint,
  body: Record<string, unknown>,
): Promise<Profile | null> {
  const data = await relayCall(endpoint, z.unknown(), { body });
  const parsed = ProfileSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export const profileApi = {
  get: (): Promise<Profile> => relayCall("profile.get", ProfileSchema),

  update: (update: ProfileUpdate): Promise<Profile | null> =>
    callForProfile("profile.update", updateBody(update)),
};

/**
 * 余额不足提醒的通知邮箱（不是登录邮箱）：最多 3 个，每个都要验证；列表空着时发到登录邮箱。
 * 验证码 6 位、15 分钟有效、最多试 5 次；同一个邮箱 60 秒内只能发一次，10 分钟内最多 5 次。
 */
export const notifyEmailApi = {
  sendCode: (email: string): Promise<void> =>
    relayCall("notifyEmail.sendCode", z.unknown(), { body: { email } }).then(
      () => undefined,
    ),

  verify: (email: string, code: string): Promise<Profile | null> =>
    callForProfile("notifyEmail.verify", { email, code }),

  /** `disabled: true` 是这个邮箱先不收提醒（不删） */
  toggle: (email: string, disabled: boolean): Promise<Profile | null> =>
    callForProfile("notifyEmail.toggle", { email, disabled }),

  remove: (email: string): Promise<Profile | null> =>
    callForProfile("notifyEmail.remove", { email }),
};

/** 绑定 / 更换登录邮箱：先给新邮箱发验证码（绑定本身是 `relayAccountApi.bindEmail`） */
export const emailBindingApi = {
  sendCode: (email: string): Promise<void> =>
    relayCall("emailBinding.sendCode", z.unknown(), { body: { email } }).then(
      () => undefined,
    ),
};

/** 第三方账号绑定：发起 OAuth 绑定链接与解绑 */
export const identityBindingApi = {
  start: (provider: ThirdPartyProvider): Promise<IdentityBindStartResult> =>
    relayCall(
      "account.startIdentityBinding" as RelayEndpoint,
      IdentityBindStartSchema,
      { body: { provider } },
    ),

  unbind: (provider: ThirdPartyProvider): Promise<void> =>
    relayCall("account.unbindIdentity" as RelayEndpoint, z.unknown(), {
      path: { provider },
    }).then(() => undefined),
};

/** 同一类验证码多久能再发一次（网关的冷却） */
export const EMAIL_CODE_COOLDOWN_SECONDS = 60;
/** 通知邮箱最多几个 */
export const MAX_NOTIFY_EMAILS = 3;
/**
 * 用户名最多多少字节（网关 ent 的 `MaxLen(100)` 按字节算：汉字 3 字节，最多 33 个；超了网关回 500，
 * 所以本机先拦住）
 */
export const MAX_USERNAME_BYTES = 100;
