import {
  Link2,
  Mail,
  MessageCircle,
  Send,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { BadgeTone } from "@/components/luchikey/kit";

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

/** 只打开 https 链接（站长填的地址也不信任：别的协议一律不打开） */
export function safeHttpsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** 复制给客服的问题描述：一句话问题 + 细节（都没有时是空串） */
export function problemSummary(topic?: string, detail?: string): string {
  return [topic?.trim(), detail?.trim()].filter(Boolean).join("\n");
}
