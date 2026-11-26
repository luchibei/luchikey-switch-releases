import { z } from "zod";
import { bool, optionalStr, relayCall, str } from "./relayGateway";

/**
 * LuchiKey 版（第 4 批）：QQ 群账号绑定。绑定后可以在 QQ 群里签到领网站额度、查额度（群里的 AI
 * 由站长免费提供，不扣余额）。
 *
 * 流程：生成绑定码（10 分钟有效）→ 在允许的群里发「绑定 <码>」→ 群里认领的 QQ 身份出现在这里
 * （待确认）→ 核对是自己的 QQ，再确认绑定。也可以在群里发「绑定 你的注册邮箱」，收到邮件后在
 * 网页的确认页完成（那条路不经过应用）。
 */

const IdentitySchema = z.object({
  member_id: str(),
  group_id: str(),
  nickname: str(),
  created_at: optionalStr(),
  expires_at: optionalStr(),
});

const BindingStateSchema = z
  .object({
    enabled: bool(),
    binding: IdentitySchema.nullish(),
    pending: IdentitySchema.nullish(),
  })
  .transform((state) => ({
    /** 站长开了 QQ 机器人（没开、也没绑过时不显示这一块） */
    enabled: state.enabled,
    /** 已经绑定的 QQ 身份 */
    binding: state.binding
      ? {
          memberId: state.binding.member_id,
          groupId: state.binding.group_id,
          nickname: state.binding.nickname,
          boundAt: state.binding.created_at,
        }
      : null,
    /** 群里有人用这个账号的绑定码认领了、等确认的 QQ 身份（没有认领时 null） */
    pending:
      state.pending && state.pending.member_id
        ? {
            memberId: state.pending.member_id,
            groupId: state.pending.group_id,
            nickname: state.pending.nickname,
            expiresAt: state.pending.expires_at,
          }
        : null,
  }));

export type QqBindingState = z.output<typeof BindingStateSchema>;

const CodeSchema = z
  .object({ code: z.string().min(1), expires_at: optionalStr() })
  .transform((value) => ({ code: value.code, expiresAt: value.expires_at }));

export const qqBotApi = {
  binding: (): Promise<QqBindingState> =>
    relayCall("qqbot.binding", BindingStateSchema),

  /** 生成新的绑定码（旧的作废，10 分钟有效）。码只放在界面上，不进缓存 */
  createCode: () => relayCall("qqbot.createCode", CodeSchema),

  /** 确认把群里认领的这个 QQ 身份绑定到这个账号 */
  confirm: (memberId: string): Promise<void> =>
    relayCall("qqbot.confirm", z.unknown(), {
      body: { member_id: memberId },
    }).then(() => undefined),
};

/** 在群里发的那句话 */
export function bindingCommand(code: string): string {
  return `绑定 ${code}`;
}
