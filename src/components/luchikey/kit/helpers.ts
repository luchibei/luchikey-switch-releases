import type { KeyTone } from "./types";

const EMAIL_MASK = "•••";
/** 本地部分（@ 前面）够长时留前两个字符；只有一两个字符时只留一个，免得整段露出来 */
const EMAIL_KEEP_LONG = 2;
const EMAIL_KEEP_SHORT = 1;

/**
 * 会员卡上的打码邮箱：`smoke@example.com` → `sm•••@example.com`。
 * 域名照原样（用户靠它认出是哪个账号）；没有 @ 的按整段当本地部分；空串返回空串。
 */
export function maskEmail(email: string): string {
  const value = email.trim();
  if (!value) return "";
  const at = value.lastIndexOf("@");
  const local = at >= 0 ? value.slice(0, at) : value;
  const domain = at >= 0 ? value.slice(at) : "";
  // 按码位切，不把汉字、emoji 的代理对切成半个
  const chars = Array.from(local);
  const keep =
    chars.length > EMAIL_KEEP_LONG
      ? EMAIL_KEEP_LONG
      : Math.min(EMAIL_KEEP_SHORT, chars.length);
  return `${chars.slice(0, keep).join("")}${EMAIL_MASK}${domain}`;
}

// 用 Map 查：普通对象会把 "constructor" 之类的原型属性当成命中
const PLATFORM_TONES: ReadonlyMap<string, KeyTone> = new Map([
  ["anthropic", "claude"],
  ["openai", "codex"],
  ["gemini", "gemini"],
]);

/**
 * Key 卡面的颜色：按 Key 分组的平台（`RelayGroup.platform`）取。
 * anthropic → claude（橙）、openai → codex（石墨）、gemini → gemini（靛紫），其余（antigravity、
 * 无分组……）→ default（藏青）。
 */
export function keyToneForPlatform(platform?: string | null): KeyTone {
  const key = (platform ?? "").trim().toLowerCase();
  return PLATFORM_TONES.get(key) ?? "default";
}

const PERCENT_MIN = 0;
const PERCENT_MAX = 100;

/** 百分比夹到 0–100；NaN、无穷当 0 */
export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return PERCENT_MIN;
  return Math.min(PERCENT_MAX, Math.max(PERCENT_MIN, value));
}

/** 输入法正在选字时的回车、Esc 是给输入法的（WebKit 选字后 isComposing 已为 false，只剩 229） */
export function isImeComposing(event: {
  nativeEvent: { isComposing: boolean; keyCode: number };
}): boolean {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}
