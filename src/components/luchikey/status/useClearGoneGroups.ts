import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isRelayError } from "@/lib/api/relayAccount";
import type { V2Filters } from "./v2Filters";

/** 提示显示多久 */
const NOTICE_MS = 8000;

/** 匹配明确指向 group / group_id 的 400 错误，排除 group_by / groupBy 参数错误 */
const GROUP_ERROR_RE =
  /(?:^|[^a-z0-9])group(?!_?by(?:$|[^a-z0-9]))(?:_?ids?|s)?(?:$|[^a-z0-9])|分组|分組/i;

function mentionsInvalidGroup(error: {
  reason?: string;
  message: string;
  metadata?: Record<string, string>;
}): boolean {
  if (error.reason && GROUP_ERROR_RE.test(error.reason)) return true;
  if (GROUP_ERROR_RE.test(error.message)) return true;
  if (error.metadata) {
    if ("group_id" in error.metadata || "groupId" in error.metadata) {
      return true;
    }
    const field = error.metadata.field ?? error.metadata.param ?? "";
    if (field && GROUP_ERROR_RE.test(field)) return true;
  }
  return false;
}

/**
 * 只有 400 / invalidRequest 明确指向无效或已删除分组，或所选分组已不在当前可用分组目录内时才判定为「分组已失效」，
 * 避免 range / model / group_by 等其他 400 错误误清分组并误报。
 */
export function isGoneGroupError(
  error: unknown,
  selectedGroupIds: readonly number[],
  availableGroupIds?: readonly number[],
): boolean {
  if (selectedGroupIds.length === 0) return false;
  if (
    !isRelayError(error) ||
    (error.kind !== "invalidRequest" && error.status !== 400)
  ) {
    return false;
  }
  if (mentionsInvalidGroup(error)) return true;
  if (availableGroupIds && availableGroupIds.length > 0) {
    const available = new Set(availableGroupIds);
    return selectedGroupIds.some((id) => !available.has(id));
  }
  return false;
}

/**
 * 已选的分组被删或失去权限时网关回 400 invalid group_id：清掉失效分组筛选并提示一句。
 * 返回要显示的提示（没有时 null）。
 */
export function useClearGoneGroups(
  errors: readonly unknown[],
  settled: V2Filters,
  applyNow: (next: V2Filters) => void,
  availableGroupIds?: readonly number[],
): string | null {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<string | null>(null);
  const hit =
    settled.groupIds.length > 0 &&
    errors.some((error) =>
      isGoneGroupError(error, settled.groupIds, availableGroupIds),
    );

  useEffect(() => {
    if (!hit) return;
    let nextGroupIds: number[] = [];
    if (availableGroupIds && availableGroupIds.length > 0) {
      const available = new Set(availableGroupIds);
      const kept = settled.groupIds.filter((id) => available.has(id));
      if (kept.length < settled.groupIds.length) {
        nextGroupIds = kept;
      }
    }
    applyNow({ ...settled, groupIds: nextGroupIds });
    setNotice(t("luchikey.statusV2.filters.groupGone"));
  }, [hit, settled, applyNow, availableGroupIds, t]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return notice;
}
