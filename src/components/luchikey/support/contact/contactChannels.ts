import {
  Link2,
  Mail,
  MessageCircle,
  Send,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { BadgeTone } from "@/components/luchikey/kit";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import type { ContactChannel } from "@/lib/api/relayUsage";
import { safeHttpsUrl } from "@/lib/luchikey/safeUrl";

/** 渠道类型 → 图标和底色（认不出的类型当链接） */
export function channelLook(type: string): {
  icon: LucideIcon;
  tone: BadgeTone;
} {
  switch (type) {
    case "wechat":
      return { icon: MessageCircle, tone: "green" };
    case "qq":
    case "qq_group":
      return { icon: Users, tone: "blue" };
    case "telegram":
      return { icon: Send, tone: "cyan" };
    case "email":
      return { icon: Mail, tone: "purple" };
    default:
      return { icon: Link2, tone: "navy" };
  }
}

const KNOWN_TYPES = new Set([
  "wechat",
  "qq",
  "qq_group",
  "telegram",
  "email",
  "link",
]);

/** 渠道类型在文案里的键（`luchikey.contact.types.*`；认不出的当链接） */
export function channelTypeKey(type: string): string {
  return KNOWN_TYPES.has(type) ? type : "link";
}

/** 只认 https（规则在 lib/luchikey/safeUrl.ts，付款页地址也用它） */
export { safeHttpsUrl };

/**
 * 「帮助文档」的地址：站长填的不是 https 时用应用自带的文档地址。
 * （不从 EditionAboutSection 引：它会连带加载整套设置页和 i18n 初始化，登录页用不着）
 */
export function docsUrlOf(
  raw: string | null | undefined,
  relayHostOrUrl?: string | null,
): string {
  return (
    safeHttpsUrl(raw) ?? mapEditionUrlForHost(EDITION.docsUrl, relayHostOrUrl)
  );
}

/** 渠道自带的 https 链接优先；Telegram 用户名/链接转 t.me；合法邮箱转 mailto */
const TELEGRAM_HANDLE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
const TELEGRAM_LINK =
  /^https?:\/\/(?:t\.me|telegram\.me)\/([A-Za-z][A-Za-z0-9_]{4,31})\/?(?:[?#].*)?$/i;
const EMAIL_RE =
  /^[^\s@?&#%,;:/\\<>'"]+@[^\s@?&#%,;:/\\<>'"]+\.[^\s@?&#%,;:/\\<>'"]+$/;

function validEmail(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  return EMAIL_RE.test(trimmed) ? trimmed : null;
}

export function isMailtoHref(href: string): boolean {
  if (!href.startsWith("mailto:")) return false;
  return validEmail(href.slice("mailto:".length)) !== null;
}

export function channelHref(channel: ContactChannel): string | null {
  const direct = safeHttpsUrl(channel.url);
  if (direct) return direct;
  const raw = channel.value?.trim() ?? "";
  if (!raw) return null;
  if (channel.type === "telegram") {
    const linkMatch = TELEGRAM_LINK.exec(raw);
    if (linkMatch) return `https://t.me/${linkMatch[1]}`;
    const handle = raw.startsWith("@") ? raw.slice(1) : raw;
    if (TELEGRAM_HANDLE.test(handle)) return `https://t.me/${handle}`;
    return null;
  }
  if (channel.type === "email") {
    const email = validEmail(raw);
    return email ? `mailto:${email}` : null;
  }
  return null;
}

/** 渠道有没有用户能用上的东西：能复制的号码，或者能打开的链接、二维码 */
function isUsable(channel: ContactChannel): boolean {
  return Boolean(
    channel.value || channelHref(channel) || safeHttpsUrl(channel.qrUrl),
  );
}

/**
 * 对话框里列出的渠道：关掉的、什么都用不上的（只有一条 http 链接这种）不列；
 * 推荐的排最前，其余保持站长排好的顺序（网关已经按 sort_order 排过）。
 */
export function usableChannels(
  channels: readonly ContactChannel[] | null | undefined,
): ContactChannel[] {
  const list = (channels ?? []).filter(
    (channel) => channel.enabled !== false && isUsable(channel),
  );
  return [
    ...list.filter((channel) => channel.primary),
    ...list.filter((channel) => !channel.primary),
  ];
}

/** 复制给客服的问题描述：一句话问题 + 细节（都没有时是空串） */
export function problemSummary(topic?: string, detail?: string): string {
  return [topic?.trim(), detail?.trim()].filter(Boolean).join("\n");
}

/**
 * 「复制全部联系方式」的文字：每个渠道一行（`headOf` 给出「名字：号码」，按界面语言），
 * 有链接的另起一行写上链接；有服务时间的放在最后一行。
 */
export function channelsText(
  channels: readonly ContactChannel[],
  headOf: (channel: ContactChannel) => string,
  hoursLine?: string,
): string {
  const lines = channels.flatMap((channel) => {
    const href = channelHref(channel);
    const head = headOf(channel);
    return href && !isMailtoHref(href) ? [head, `  ${href}`] : [head];
  });
  return [...lines, ...(hoursLine ? [hoursLine] : [])].join("\n");
}

/** 兑换码只带最后 4 位给客服（整码不外传：复制、截图都可能被别人看到） */
export function codeTail(code: string, size = 4): string {
  const trimmed = code.trim();
  return trimmed.length <= size ? trimmed : trimmed.slice(-size);
}
