import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { bool, num, optionalNum, relayCall } from "./relayGateway";

/**
 * LuchiKey 版（第 4 批）：两步验证（认证器应用的 6 位动态码）。
 *
 * 开启：先验明身份（邮箱验证码或当前密码，看 {@link totpApi.method}）→ `setup` 拿到密钥和
 * `otpauth://` 地址（本机画二维码）→ 用认证器上的 6 位码 `enable` → 拿到 8 个恢复码，只给这一次。
 * 关闭、重新生成恢复码也是先验明身份。开关两步验证不影响这个应用的登录（网关不作废令牌）。
 *
 * 密钥、二维码地址、`setupToken`、恢复码都只放在对话框的状态里：不进查询缓存、不存本地、不写日志
 * （所以 `setup`、`enable`、`regenerate` 只用 mutation 调，不用 query）。
 */

const TotpStatusSchema = z
  .object({
    enabled: bool(),
    /** 开启的时间（Unix 秒） */
    enabled_at: optionalNum(),
    feature_enabled: bool(),
    recovery_codes_remaining: num(),
  })
  .transform((status) => ({
    enabled: status.enabled,
    enabledAt:
      status.enabled_at === null ? null : new Date(status.enabled_at * 1000),
    /** 站点开了两步验证功能（没开时不显示开启的入口） */
    featureEnabled: status.feature_enabled,
    recoveryCodesRemaining: status.recovery_codes_remaining,
  }));

export type TotpStatus = z.output<typeof TotpStatusSchema>;

/** 验明身份的方式：站点开了邮件验证的普通用户用邮箱验证码，其余（包括管理员）用当前密码 */
export type TotpVerifyMethod = "email" | "password";

const MethodSchema = z
  .object({ method: z.string().nullish() })
  .transform(
    (value): TotpVerifyMethod =>
      value.method === "email" ? "email" : "password",
  );

/** 验明身份：邮箱验证码或当前密码，二选一 */
export type TotpIdentity = { emailCode: string } | { password: string };

function identityBody(identity: TotpIdentity): Record<string, unknown> {
  return "emailCode" in identity
    ? { email_code: identity.emailCode.replace(/\s+/g, "") }
    : { password: identity.password };
}

const BASE32 = /^[A-Z2-7]+=*$/;
const OTPAUTH_PREFIX = "otpauth://totp/";

/** 二维码地址里的密钥必须就是给的那个密钥（防止画出别的东西） */
function otpauthMatchesSecret(url: string, secret: string): boolean {
  if (!url.startsWith(OTPAUTH_PREFIX)) return false;
  try {
    return new URL(url).searchParams.get("secret") === secret;
  } catch {
    return false;
  }
}

const SetupSchema = z
  .object({
    secret: z.string().regex(BASE32),
    qr_code_url: z.string(),
    setup_token: z.string().min(1),
    /** 这一次设置多久内有效（秒） */
    countdown: num(300),
  })
  .refine((setup) => otpauthMatchesSecret(setup.qr_code_url, setup.secret), {
    message: "qr_code_url does not carry the secret",
  })
  .transform((setup) => ({
    secret: setup.secret,
    otpauthUrl: setup.qr_code_url,
    setupToken: setup.setup_token,
    expiresInSeconds: setup.countdown > 0 ? setup.countdown : 300,
  }));

export type TotpSetup = z.output<typeof SetupSchema>;

// 恢复码不按格式卡：开启已经成功了，格式稍有不同也要让用户看到、存下来
const RecoveryCodesSchema = z
  .object({ recovery_codes: z.array(z.string().min(1).max(64)).nullish() })
  .transform((value) => value.recovery_codes ?? []);

/** 恢复码一共几个 */
export const RECOVERY_CODE_COUNT = 8;

const SendCodeSchema = z
  .object({
    countdown: z.number().finite().positive().optional(),
  })
  .passthrough()
  .nullish();

export const totpApi = {
  status: (): Promise<TotpStatus> => relayCall("totp.status", TotpStatusSchema),

  method: (): Promise<TotpVerifyMethod> =>
    relayCall("totp.method", MethodSchema),

  /** 给登录邮箱发验证码（只在验明身份的方式是邮箱时用；优先用网关返回的 countdown，缺省 60 秒） */
  sendCode: (): Promise<number | undefined> =>
    relayCall("totp.sendCode", SendCodeSchema).then((res) =>
      res && typeof res.countdown === "number" && res.countdown > 0
        ? Math.ceil(res.countdown)
        : undefined,
    ),

  /** 开始设置：回密钥和二维码地址（再调一次会作废上一次的，网页和应用同时设置会互相顶掉） */
  setup: (identity: TotpIdentity): Promise<TotpSetup> =>
    relayCall("totp.setup", SetupSchema, { body: identityBody(identity) }),

  /** 用认证器上的 6 位码确认开启：回 8 个恢复码（只给这一次） */
  enable: (code: string, setupToken: string): Promise<string[]> =>
    relayCall("totp.enable", RecoveryCodesSchema, {
      body: { totp_code: code.replace(/\s+/g, ""), setup_token: setupToken },
    }),

  /** 关闭两步验证（网关只要验明身份，不要动态码） */
  disable: (identity: TotpIdentity): Promise<void> =>
    relayCall("totp.disable", z.unknown(), {
      body: identityBody(identity),
    }).then(() => undefined),

  /** 作废所有旧恢复码，生成 8 个新的（只给这一次） */
  regenerate: (identity: TotpIdentity): Promise<string[]> =>
    relayCall("totp.regenerate", RecoveryCodesSchema, {
      body: identityBody(identity),
    }),

  /**
   * 恢复码存成 TXT：弹出保存对话框，写到用户选的地方（用户取消时 null，否则是保存的路径）。
   * `content` 由调用方排好（每行一个码，前面一两行说明）。
   */
  saveRecoveryCodes: (content: string): Promise<string | null> =>
    invoke<string | null>("relay_save_text", {
      defaultName: "luchikey-2fa-recovery-codes.txt",
      content,
    }),
};
