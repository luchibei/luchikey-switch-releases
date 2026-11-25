import { useMemo } from "react";
import {
  isAcknowledgedRisk,
  isOpenRisk,
  openRisksByKey,
} from "@/lib/api/relayKeyRisk";
import { useKeyRisks } from "../account/supportQueries";
import { pendingKeyRisks } from "./keyRiskModel";

/**
 * API Key 页用的风险提醒：网关那边还没解除的（`pending`，没知晓的在前、知晓过的在后），其中还没
 * 知晓的（`open`），和每把 Key 有几条没知晓的（`countsByKey`，Key 卡上琥珀色的「风险」）。
 * 提醒卡和 Key 列表各用一次，查询只有一份（react-query 按查询键合并）。
 */
export function useOpenKeyRisks() {
  const query = useKeyRisks();
  const pending = useMemo(
    () => pendingKeyRisks(query.data, query.error),
    [query.data, query.error],
  );
  const open = useMemo(() => pending.filter(isOpenRisk), [pending]);
  const countsByKey = useMemo(() => openRisksByKey(open), [open]);
  return { query, pending, open, countsByKey };
}

/**
 * 一把 Key 有几条知晓过、风险还没解除的提醒（Key 卡上灰色的「风险」）。只读页面上那份查询的结果：
 * 自己不取、不定时刷新（每张 Key 卡都用一次，不能每张都去取）。
 */
export function useAcknowledgedKeyRiskCount(keyId: number): number {
  const query = useKeyRisks({ readOnly: true });
  return useMemo(
    () =>
      pendingKeyRisks(query.data, query.error).filter(
        (notice) => isAcknowledgedRisk(notice) && notice.keyIds.includes(keyId),
      ).length,
    [query.data, query.error, keyId],
  );
}
