import type { QueryClient } from "@tanstack/react-query";
import type { TotpSetup, TotpStatus } from "@/lib/api/relayTotp";

/** 两步验证各个测试共用的假数据（模块的 mock 在各测试文件里写：vi.mock 要在文件顶上） */

export const EMAIL = "user@example.com";

export const SIGNED_IN = {
  signedIn: true,
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: { id: 42, email: EMAIL, username: "lk" },
};

export const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
export const GROUPED_SECRET = "JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP";
export const SETUP_TOKEN =
  "3f9c2a7be1d04c58a6b7c8d9e0f1a2b34c5d6e7f8091a2b3c4d5e6f708192a3b";
export const OTPAUTH = `otpauth://totp/Sub2API:${EMAIL}?algorithm=SHA1&digits=6&issuer=Sub2API&period=30&secret=${SECRET}`;

export const SETUP: TotpSetup = {
  secret: SECRET,
  otpauthUrl: OTPAUTH,
  setupToken: SETUP_TOKEN,
  expiresInSeconds: 300,
};

export const CODES = [
  "ABCD-EFGH",
  "JKLM-NPQR",
  "STUV-WXYZ",
  "2345-6789",
  "ACEG-HJKM",
  "BDFH-JLNP",
  "QRST-UVWX",
  "YZ23-4567",
];

export const PASSWORD = "correct horse 9";
export const EMAIL_CODE = "654321";
export const QR_MATRIX = { size: 29, path: "M0 0h7v7h-7z" };
export const SAVED_PATH =
  "C:\\Users\\me\\Documents\\luchikey-2fa-recovery-codes.txt";

/** 中午的 UTC：各个时区里都是同一天 */
export const ENABLED_AT = new Date("2026-11-20T12:00:00Z");

export const STATUS_ON: TotpStatus = {
  enabled: true,
  enabledAt: ENABLED_AT,
  featureEnabled: true,
  recoveryCodesRemaining: 5,
};

export const STATUS_OFF: TotpStatus = {
  enabled: false,
  enabledAt: null,
  featureEnabled: true,
  recoveryCodesRemaining: 0,
};

/** 网关回的错（后端转成的 RelayError） */
export function relayError(
  reason: string,
  kind = "invalidRequest",
  status = 400,
) {
  return { kind, reason, status, message: `gateway said ${reason}` };
}

/** 不能出现在对话框状态以外任何地方的东西 */
export const SECRETS = [
  SECRET,
  SETUP_TOKEN,
  "otpauth",
  PASSWORD,
  EMAIL_CODE,
  ...CODES,
];

/** 查询缓存（键、数据、错误）、mutation 缓存和 localStorage 里的一切，拼成一段文字 */
export function storedText(client: QueryClient): string {
  const queries = client
    .getQueryCache()
    .getAll()
    .map((query) => ({
      key: query.queryKey,
      data: query.state.data,
      error: query.state.error === null ? null : String(query.state.error),
    }));
  const mutations = client
    .getMutationCache()
    .getAll()
    .map((mutation) => mutation.state);
  const storage = Object.keys(localStorage).map((key) => [
    key,
    localStorage.getItem(key),
  ]);
  return JSON.stringify({ queries, mutations, storage });
}

/** 一组 vi.fn 的调用参数拼成一段文字（看 toast、console 里有没有秘密） */
export function callsText(...mocks: { mock: { calls: unknown[][] } }[]) {
  return mocks
    .flatMap((fn) => fn.mock.calls.flat())
    .map((arg) => (typeof arg === "string" ? arg : String(arg)))
    .join("\n");
}
