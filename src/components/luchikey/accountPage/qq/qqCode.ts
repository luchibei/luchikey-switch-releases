/**
 * QQ 群绑定码的有效期和倒计时。绑定码只放在界面的组件状态里（不进查询缓存、不存本机、不写日志，
 * 提示里也不带）：群里任何人拿到它都能把这个账号认领成「待确认」。
 */

/** 绑定码的有效期：网关写死 10 分钟 */
const QQ_CODE_TTL_MS = 10 * 60_000;

/**
 * 绑定码什么时候过期（本机 `Date.now()` 的毫秒数）。按网关给的过期时间算，但不超过拿到码之后的
 * 10 分钟：本机时钟慢了，网关的时间看起来会更远，倒计时不能比码真正的有效期还长。网关的时间
 * 认不出、或者看起来已经过了（本机时钟快得离谱）时，按拿到码之后的 10 分钟算。
 */
export function codeDeadline(
  expiresAt: string | null,
  receivedAt: number,
): number {
  const latest = receivedAt + QQ_CODE_TTL_MS;
  if (!expiresAt) return latest;
  const parsed = new Date(expiresAt).getTime();
  if (!Number.isFinite(parsed) || parsed <= receivedAt) return latest;
  return Math.min(parsed, latest);
}

/** 还剩多久，写成「9:05」 */
export function formatCountdown(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

/** 过期的时刻（时:分，按界面语言） */
export function formatDeadline(deadline: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(deadline);
}
