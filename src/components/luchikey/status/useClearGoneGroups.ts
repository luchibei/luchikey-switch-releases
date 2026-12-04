import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isRelayError } from "@/lib/api/relayAccount";
import type { V2Filters } from "./v2Filters";

/** 提示显示多久 */
const NOTICE_MS = 8000;

function isInvalidGroup(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.kind === "invalidRequest" || error.status === 400)
  );
}

/**
 * 已选的分组被删或失去权限时网关回 400 invalid group_id：清掉分组筛选并提示一句。
 * 返回要显示的提示（没有时 null）。
 */
export function useClearGoneGroups(
  errors: readonly unknown[],
  settled: V2Filters,
  applyNow: (next: V2Filters) => void,
): string | null {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<string | null>(null);
  const hit = settled.groupIds.length > 0 && errors.some(isInvalidGroup);

  useEffect(() => {
    if (!hit) return;
    applyNow({ ...settled, groupIds: [] });
    setNotice(t("luchikey.statusV2.filters.groupGone"));
  }, [hit, settled, applyNow, t]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return notice;
}
