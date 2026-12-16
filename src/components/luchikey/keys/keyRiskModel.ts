/**
 * Key 风险提醒要显示的东西（纯函数，不碰 React）：规则的说法、小字一行、标题、涉及哪几把 Key、
 * 哪些提醒还要显示，以及网关回 404 是什么意思。
 */
import type { TFunction } from "i18next";
import { isRelayError, type RelayApiKey } from "@/lib/api/relayAccount";
import {
  isOpenRisk,
  isPendingRisk,
  type KeyRiskNotice,
} from "@/lib/api/relayKeyRisk";
import { formatDateTime } from "@/lib/luchikey/format";

/** 有专门说法的规则（网关目前只把「同一把 Key 从多个 IP 来」推给用户） */
const KNOWN_RULES: ReadonlySet<string> = new Set(["key_ip_spread"]);

const META_SEPARATOR = " · ";

/** 规则的说法；认不出的照网关原样显示规则代码 */
export function keyRiskRuleText(t: TFunction, rule: string): string {
  if (KNOWN_RULES.has(rule)) return t(`luchikey.keyRisk.rules.${rule}`);
  return rule || t("luchikey.keyRisk.rules.unknown");
}

/** 小字一行：「最近一次 11/24 10:30 · 已提醒 2/3 次」（没有时间时只写提醒了几次） */
export function keyRiskMeta(
  t: TFunction,
  notice: KeyRiskNotice,
  locale: string,
): string {
  const seenAt = notice.lastSeen ?? notice.firstSeen;
  const reminders =
    notice.maxReminders > 0
      ? t("luchikey.keyRisk.attempts", {
          attempts: notice.attempts,
          max: notice.maxReminders,
        })
      : t("luchikey.keyRisk.attemptsOnly", { attempts: notice.attempts });
  if (!seenAt) return reminders;
  return [
    t("luchikey.keyRisk.lastSeen", { time: formatDateTime(seenAt, locale) }),
    reminders,
  ].join(META_SEPARATOR);
}

/** 知晓过的那一条代替小字的标签：「已知晓 · 11/25 16:00」 */
export function keyRiskAcknowledgedText(
  t: TFunction,
  acknowledgedAt: string,
  locale: string,
): string {
  return t("luchikey.keyRisk.acknowledgedAt", {
    time: formatDateTime(acknowledgedAt, locale),
  });
}

/**
 * 提醒卡的标题：几条待处理；也有知晓过的时一起写上。全都知晓过时说清楚风险还没解除，
 * 不能让人以为没事了。
 */
export function keyRiskTitle(
  t: TFunction,
  openCount: number,
  acknowledgedCount: number,
): string {
  if (acknowledgedCount === 0) {
    return t("luchikey.keyRisk.title", { count: openCount });
  }
  if (openCount === 0) {
    return t("luchikey.keyRisk.titleSeen", { count: acknowledgedCount });
  }
  return t("luchikey.keyRisk.titleBoth", {
    count: openCount,
    seen: acknowledgedCount,
  });
}

/**
 * 网关回 404：取列表时是「这个网关没有这项功能」，知晓时是「这条提醒在网关那边已经变了
 * （又扫到一次、已解除，或者不归你）」。两种都不当普通错误提示。
 */
export function isNotFoundError(error: unknown): boolean {
  return (
    isRelayError(error) && (error.kind === "notFound" || error.status === 404)
  );
}

/**
 * 要显示的提醒：网关那边还没解除的（state 是 pending）。没知晓的在前，知晓过的在后，各自照网关的
 * 顺序（新的在前）：知晓只是停掉提醒邮件，风险还在，所以知晓过的也留着（淡显，不再给「我已知晓」）。
 * 网关说没有这项功能（404）时一条也不显示，缓存里的旧数据也不算；网关忙（503）、断网时照旧显示上次取到的。
 */
export function pendingKeyRisks(
  notices: readonly KeyRiskNotice[] | undefined,
  error: unknown,
): KeyRiskNotice[] {
  if (!notices || isNotFoundError(error)) return [];
  const pending = notices.filter(isPendingRisk);
  return [
    ...pending.filter(isOpenRisk),
    ...pending.filter((notice) => !isOpenRisk(notice)),
  ];
}

/**
 * 知晓了一条之后焦点去哪：当时排在它后面、现在还待处理的第一条（`order` 是当时待处理的那几条的顺序）。
 * 后面没有了时是 undefined（由调用方放到提醒卡的标题上）。
 */
export function nextOpenRiskId(
  order: readonly number[],
  acknowledgedId: number,
  open: readonly KeyRiskNotice[],
): number | undefined {
  const stillOpen = new Set(open.map((notice) => notice.id));
  return order
    .slice(order.indexOf(acknowledgedId) + 1)
    .find((id) => stillOpen.has(id));
}

export interface AffectedKey {
  id: number;
  /** 名字：优先用 Key 列表里现在的（改过名也对得上），列表里没有时用提醒里带的 */
  name: string;
  /** 自己 Key 列表里的那把；找不到（还没加载、已删除）时不给停用、编辑按钮 */
  apiKey: RelayApiKey | null;
  /**
   * 已经删掉了：Key 列表取到了，里面却没有这把。网关删 Key 只是打个删除标记，提醒里照样带着
   * 它的编号和名字，所以不能靠「网关没给名字」来认。
   */
  deleted: boolean;
}

/**
 * 这条提醒涉及的、自己的 Key：在自己的 Key 列表里，或者网关给了名字的（网关只给自己 Key 的
 * 名字）。两边都没有的编号不显示。`listLoaded`：Key 列表已经取到了（这时列表里没有的就是删掉了）。
 */
export function affectedKeys(
  notice: KeyRiskNotice,
  keys: readonly RelayApiKey[],
  listLoaded: boolean,
): AffectedKey[] {
  const listed = new Map(keys.map((key) => [key.id, key] as const));
  const named = new Map(notice.keys.map((key) => [key.id, key.name] as const));
  return notice.keyIds
    .filter((id) => listed.has(id) || named.has(id))
    .map((id) => {
      const apiKey = listed.get(id) ?? null;
      return {
        id,
        name: apiKey?.name || named.get(id) || "",
        apiKey,
        deleted: listLoaded && apiKey === null,
      };
    });
}

/** 网关已经记上「知晓」：缓存里的这一条也标上（返回新列表，不改原来的） */
export function markAcknowledged(
  notices: readonly KeyRiskNotice[] | undefined,
  id: number,
  at: string,
): KeyRiskNotice[] | undefined {
  return notices?.map((notice) =>
    notice.id === id ? { ...notice, acknowledgedAt: at } : notice,
  );
}
