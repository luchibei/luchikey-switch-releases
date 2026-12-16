import { z } from "zod";
import { relayAccountApi } from "./relayAccount";
import { bool, list, num, optionalStr, relayCall, str } from "./relayGateway";

/**
 * LuchiKey 版（第 4 批）：通行密钥（Passkey）的列表、改名、删除。
 *
 * 添加通行密钥、用通行密钥登录要走浏览器的 WebAuthn（绑在网关的域名上），应用的窗口做不了：
 * 这两件事打开网页。改名、删除不用 WebAuthn；删除要当前密码（走单独的命令，密码不经通用接口）。
 */

const PasskeySchema = z
  .object({
    id: num(),
    name: str(),
    created_at: optionalStr(),
    last_used_at: optionalStr(),
    /** 同步到了云端（iCloud 钥匙串、Google 密码管理器……） */
    backup: bool(),
  })
  .transform((passkey) => ({
    id: passkey.id,
    name: passkey.name,
    createdAt: passkey.created_at,
    lastUsedAt: passkey.last_used_at,
    synced: passkey.backup,
  }));

export type Passkey = z.output<typeof PasskeySchema>;

/** 名字最多多少个字符（网关超出的部分直接截掉，界面上先拦住） */
export const MAX_PASSKEY_NAME_CHARS = 100;

export const passkeysApi = {
  list: (): Promise<Passkey[]> =>
    relayCall("passkeys.list", list(PasskeySchema)),

  rename: (id: number, name: string): Promise<void> =>
    relayCall("passkeys.rename", z.unknown(), {
      path: { id: String(id) },
      body: { name },
    }).then(() => undefined),

  /** 要当前密码；不影响这个应用的登录 */
  remove: (id: number, password: string): Promise<void> =>
    relayAccountApi.deletePasskey(id, password),
};
