import { isSiteLinkHost } from "@/lib/api/relayAuthPublic";

const MAX_LINK_CHARS = 2048;
const MAX_CONSOLE_PATH_CHARS = 512;
const AFF_CODE_RE = /^[A-Za-z0-9_-]{4,32}$/;
const LOTTERY_INVITE_RE = /^[0-9a-f]{64}$/i;
const PROMO_CODE_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface ParsedInviteOk {
  kind: "ok";
  aff: string;
  promo: string | null;
  lotteryInvite: string | null;
}

export type ParseInviteResult =
  | ParsedInviteOk
  | { kind: "noCode"; promo: string | null; lotteryInvite: string | null }
  | { kind: "foreign" }
  | { kind: "notLink" };

/** 校验推荐人邀请码是否符合网关格式（trim 后 4-32 位 [A-Za-z0-9_-]） */
export function affCodeShaped(code: string): boolean {
  return AFF_CODE_RE.test(code.trim());
}

/** 校验抽奖邀请令牌（64 位 hex，大小写均可） */
export function lotteryInviteShaped(token: string): boolean {
  return LOTTERY_INVITE_RE.test(token.trim());
}

const EMBEDDED_INVITE_URL_RE =
  /\bhttps?:\/\/[^\s<>"'`\u201c\u201d\u2018\u2019，。；！？）】\]}]+/i;
const INVITE_URL_TRAILING_PUNCT_RE = /[.,;:!?，。；！？、'"”’>`）】\]}]+$/;
const LABELED_AFF_CODE_RE =
  /(?:推荐码|推薦碼|邀请码|邀請碼|referral\s*code|invite\s*code|aff\s*code)\s*(?:(?:[:：]|is|=)\s*#?|#)\s*[`"'\u201c\u201d\u2018\u2019【\[\(（]*([A-Za-z0-9_-]{4,32})(?=$|[\s`"'\u201c\u201d\u2018\u2019】\]\)），。；！？])/i;

/** 从带标签文案（如“邀请码：【FRIEND42】”）提取合规推荐码；未命中返回 null */
export function extractLabeledAffCode(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_LINK_CHARS) return null;
  const matched = LABELED_AFF_CODE_RE.exec(trimmed);
  if (matched?.[1] && AFF_CODE_RE.test(matched[1])) {
    return matched[1];
  }
  return null;
}

/** 从剪贴板或用户输入中解析本站邀请链接（超 2048 字返回 null） */
export function parseInviteLink(
  text: string,
  relayHost?: string,
): ParseInviteResult | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_LINK_CHARS) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    const embedded = EMBEDDED_INVITE_URL_RE.exec(trimmed);
    if (!embedded?.[0]) {
      return { kind: "notLink" };
    }
    try {
      url = new URL(embedded[0].replace(INVITE_URL_TRAILING_PUNCT_RE, ""));
    } catch {
      return { kind: "notLink" };
    }
  }

  if (!isSiteLinkHost(url, relayHost)) {
    return { kind: "foreign" };
  }

  const rawAff =
    url.searchParams.get("aff") ?? url.searchParams.get("aff_code") ?? "";
  const aff = rawAff.trim();
  const rawPromo = (url.searchParams.get("promo") ?? "").trim();
  const promo = rawPromo && PROMO_CODE_RE.test(rawPromo) ? rawPromo : null;
  const rawLottery = (url.searchParams.get("lottery_invite") ?? "").trim();
  const lotteryInvite = lotteryInviteShaped(rawLottery) ? rawLottery : null;

  if (!aff) {
    return { kind: "noCode", promo, lotteryInvite };
  }

  return {
    kind: "ok",
    aff,
    promo,
    lotteryInvite,
  };
}

/** 拼出在控制台窗口打开的注册路径（只带校验过的值，超 512 字退回 /register） */
export function consoleRegisterPath(params: {
  aff?: string | null;
  promo?: string | null;
  lotteryInvite?: string | null;
}): string {
  const qs = new URLSearchParams();
  if (params.aff && affCodeShaped(params.aff)) {
    qs.set("aff", params.aff.trim());
  }
  if (params.promo && PROMO_CODE_RE.test(params.promo.trim())) {
    qs.set("promo", params.promo.trim());
  }
  if (params.lotteryInvite && lotteryInviteShaped(params.lotteryInvite)) {
    qs.set("lottery_invite", params.lotteryInvite.trim());
  }
  const query = qs.toString();
  const path = query ? `/register?${query}` : "/register";
  return path.length <= MAX_CONSOLE_PATH_CHARS ? path : "/register";
}
