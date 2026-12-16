import { z } from "zod";
import { isRelayError } from "./relayAccount";
import { list, num, optionalStr, relayCall, str } from "./relayGateway";

/**
 * Key 风险提醒（网关 `GET /user/key-risks`、`POST /user/key-risks/:id/acknowledge`）。
 *
 * 网关后台定时扫：同一把 Key 在 30 分钟里从 2 个以上不同的 IP 来（不全是可信网段）就记一条，
 * 并发邮件提醒（每条最多 `max_reminders` 次）。用户只能「知晓」：停掉这一条的后续邮件，
 * 风险本身不会因此解除（要自己停用、换掉 Key 或限 IP）。不给 IP 和证据。
 * 这组接口不是每个网关都有（没开时 404），网关忙时 503：界面这时不显示，不报错。
 */
const KeyRiskNoticeSchema = z
  .object({
    event_id: num(),
    generation: num(),
    rule: str(),
    state: str(),
    key_ids: list(num()),
    keys: list(z.object({ id: num(), name: str() })),
    first_seen: optionalStr(),
    last_seen: optionalStr(),
    attempts: num(),
    max_reminders: num(),
    acknowledged_at: optionalStr(),
  })
  .transform((notice) => ({
    id: notice.event_id,
    generation: notice.generation,
    rule: notice.rule,
    state: notice.state,
    keyIds: [
      ...new Set([...notice.key_ids, ...notice.keys.map((key) => key.id)]),
    ],
    keys: notice.keys,
    firstSeen: notice.first_seen,
    lastSeen: notice.last_seen,
    /** 已经发过几次提醒 / 最多几次 */
    attempts: notice.attempts,
    maxReminders: notice.max_reminders,
    acknowledgedAt: notice.acknowledged_at,
  }));

export type KeyRiskNotice = z.output<typeof KeyRiskNoticeSchema>;

const KeyRiskPageSchema = z
  .object({ items: list(KeyRiskNoticeSchema) })
  .transform((value) => value.items.filter((item) => item.id > 0));

/** 网关一页最多给几条（新的在前，按事件号从大到小） */
export const KEY_RISK_PAGE_SIZE = 50;
/** 最多往后翻几页（最多 250 条）：再早的事件不再取 */
export const KEY_RISK_MAX_PAGES = 5;

export const keyRiskApi = {
  /** 一页最多 50 条，新的在前；`before` 是上一页最后一条的事件号（0 = 第一页） */
  list: (before = 0) =>
    relayCall("keyRisk.list", KeyRiskPageSchema, {
      query: { before: String(before) },
    }),

  /** 我已知晓：停掉这一条后面的提醒（要带上看到时的 generation，过时了网关回 404） */
  acknowledge: (notice: Pick<KeyRiskNotice, "id" | "generation">) =>
    relayCall("keyRisk.acknowledge", z.unknown(), {
      path: { id: String(notice.id) },
      body: { generation: notice.generation, confirm: true },
    }).then(() => undefined),
};

/**
 * 把几页接起来。网关把知晓过的、已解除的事件也一起给，同一把 Key 的事件号又一直不变：只看第一页的话，
 * 早先被扫到过的 Key 又出事时，那一条排在 50 条以后就看不到了。所以一页满了就用这页最后一条的事件号
 * 接着取，最多 `KEY_RISK_MAX_PAGES` 页；网关没按 `before` 往后翻（又给了同样的几条）时也停下。
 * 哪一页出错都按出错算，和只取一页时一样（第一页的 404 / 503 照旧由调用方认）。
 */
export async function readKeyRiskPages(
  fetchPage: (before: number) => Promise<KeyRiskNotice[]>,
): Promise<KeyRiskNotice[]> {
  let notices: KeyRiskNotice[] = [];
  let before = 0;
  for (let page = 0; page < KEY_RISK_MAX_PAGES; page += 1) {
    const items = await fetchPage(before);
    const known = new Set(notices.map((notice) => notice.id));
    const fresh = items.filter((item) => !known.has(item.id));
    notices = [...notices, ...fresh];
    const last = items[items.length - 1];
    if (items.length < KEY_RISK_PAGE_SIZE || fresh.length === 0 || !last) {
      break;
    }
    before = last.id;
  }
  return notices;
}

/** 网关那边还没解除（管理员没处理、也没忽略）：知晓过的也算，知晓只是停掉提醒邮件 */
export function isPendingRisk(notice: KeyRiskNotice): boolean {
  return notice.state === "pending";
}

/** 还在提醒、没知晓过的（要用户处理的） */
export function isOpenRisk(notice: KeyRiskNotice): boolean {
  return isPendingRisk(notice) && notice.acknowledgedAt === null;
}

/** 知晓过、风险还没解除的（提醒卡里淡显，Key 卡上的「风险」变灰） */
export function isAcknowledgedRisk(notice: KeyRiskNotice): boolean {
  return isPendingRisk(notice) && notice.acknowledgedAt !== null;
}

/** 网关没有这组接口（404）或暂时用不了（503）：不显示 */
export function isKeyRiskUnavailable(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.kind === "notFound" || error.status === 404 || error.status === 503)
  );
}

/** 每把 Key 有几条没知晓的风险提醒 */
export function openRisksByKey(
  notices: readonly KeyRiskNotice[],
): Map<number, number> {
  const counts = new Map<number, number>();
  for (const notice of notices) {
    if (!isOpenRisk(notice)) continue;
    for (const id of notice.keyIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
