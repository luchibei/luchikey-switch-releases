import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import type { Profile } from "@/lib/api/relayProfile";

/*
 * 个人资料、改密码、登录邮箱、退出所有设备这几份测试共用的数据。
 */

/** 有真的登录邮箱、没有头像、没绑第三方登录的普通用户 */
export const PROFILE: Profile = {
  id: 7,
  email: "user@example.com",
  username: "小明",
  role: "user",
  status: "active",
  balance: 12.5,
  concurrency: 3,
  createdAt: "2026-03-14T08:00:00Z",
  avatarUrl: null,
  balanceNotify: {
    enabled: true,
    thresholdType: "fixed",
    threshold: null,
    extraEmails: [],
  },
  totalRecharged: 50,
  emailBound: true,
  thirdParty: { linuxdo: false, oidc: false, wechat: false, dingtalk: false },
};

export function profileWith(overrides: Partial<Profile>): Profile {
  return { ...PROFILE, ...overrides };
}

/** 第三方登录（LinuxDo）注册、还没有真的邮箱和密码的账号 */
export const THIRD_PARTY_PROFILE: Profile = profileWith({
  email: "linuxdo-1234@linuxdo-connect.invalid",
  emailBound: false,
  thirdParty: { linuxdo: true, oidc: false, wechat: false, dingtalk: false },
});

export const SIGNED_IN: RelayAccountStatus = {
  signedIn: true,
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: { id: 7, email: "user@example.com", username: "小明" },
};

export const SIGNED_OUT: RelayAccountStatus = {
  signedIn: false,
  remembered: false,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: null,
};

/** 后端转来的网关错误（`RelayError` 的样子） */
export function gatewayError(
  kind: string,
  reason?: string,
  status?: number,
): { kind: string; reason?: string; status?: number; message: string } {
  return { kind, reason, status, message: reason ?? kind };
}

/** 一个手动结束的 Promise：测「请求还没回来时」的样子 */
export function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}
