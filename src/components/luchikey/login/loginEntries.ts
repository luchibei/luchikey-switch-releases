import type { GatewaySettings } from "@/lib/api/relayUsage";

/**
 * 登录页上的「注册」「忘记密码」怎么办：
 * - native：在应用里做；
 * - web：打开网页控制台（和以前一样）。站点设置没读到时这样办；站点开了外部人机验证
 *   （Turnstile、腾讯、阿里云）时也这样办，那些验证组件应用里显示不了；
 * - closed：站点没开放，只给一句说明（打开网页也只会看到「没开放」）；
 * - pending：设置还在读。
 */
export type EntryMode = "pending" | "web" | "native" | "closed";

export interface EntryModes {
  register: EntryMode;
  forgot: EntryMode;
}

export function entryModes(
  settings: GatewaySettings | undefined,
  failed: boolean,
): EntryModes {
  if (!settings) {
    const mode: EntryMode = failed ? "web" : "pending";
    return { register: mode, forgot: mode };
  }
  const open: EntryMode = settings.externalCaptcha ? "web" : "native";
  return {
    register: settings.registrationEnabled ? open : "closed",
    forgot: settings.passwordResetEnabled ? open : "closed",
  };
}
