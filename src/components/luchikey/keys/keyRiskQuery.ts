import { useMemo } from "react";
import {
  isAcknowledgedRisk,
  isOpenRisk,
  openRisksByKey,
  type KeyRiskNotice,
} from "@/lib/api/relayKeyRisk";
import { useKeyRisks } from "../account/supportQueries";
import { pendingKeyRisks } from "./keyRiskModel";

const EMPTY_COUNTS: ReadonlyMap<number, number> = new Map();
const acknowledgedCache = new WeakMap<
  readonly KeyRiskNotice[],
  Map<number, number>
>();

/** 每把 Key 有几条知晓过、但风险还没解除的提醒（O(M) 一次建 Map） */
export function acknowledgedRisksByKey(
  notices: readonly KeyRiskNotice[],
): Map<number, number> {
  const cached = acknowledgedCache.get(notices);
  if (cached) return cached;
  const counts = new Map<number, number>();
  for (const notice of notices) {
    if (!isAcknowledgedRisk(notice)) continue;
    for (const id of notice.keyIds) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  acknowledgedCache.set(notices, counts);
  return counts;
}

/**
 * API Key 页用的风险提醒：网关那边还没解除的（`pending`，没知晓的在前、知晓过的在后），其中还没
 * 知晓的（`open`），每把 Key 有几条没知晓的（`countsByKey`，Key 卡上琥珀色的「风险」），以及
 * 每把 Key 有几条已知晓但未解除的（`acknowledgedCountsByKey`，Key 卡上灰色的「风险」）。
 * 提醒卡和 Key 列表各用一次，查询只有一份（react-query 按查询键合并）。
 */
export function useOpenKeyRisks({ poll = false }: { poll?: boolean } = {}) {
  const query = useKeyRisks({ poll });
  const pending = useMemo(
    () => pendingKeyRisks(query.data, query.error),
    [query.data, query.error],
  );
  const open = useMemo(() => pending.filter(isOpenRisk), [pending]);
  const countsByKey = useMemo(() => openRisksByKey(open), [open]);
  const acknowledgedCountsByKey = useMemo(
    () => acknowledgedRisksByKey(pending),
    [pending],
  );
  return { query, pending, open, countsByKey, acknowledgedCountsByKey };
}

/**
 * 一把 Key 有几条知晓过、风险还没解除的提醒（Key 卡上灰色的「风险」）。只读页面上那份查询的结果：
 * 列表场景应优先由页面级 `useOpenKeyRisks().acknowledgedCountsByKey` 传入 O(1) 查表结果；
 * 单独调用时也通过 WeakMap 索引避免 O(N*M) 重复扫描。
 */
export function useAcknowledgedKeyRiskCount(keyId: number): number {
  const query = useKeyRisks({ readOnly: true });
  const counts = useMemo(() => {
    if (!query.data || query.error) return EMPTY_COUNTS;
    return acknowledgedRisksByKey(query.data);
  }, [query.data, query.error]);
  return counts.get(keyId) ?? 0;
}
