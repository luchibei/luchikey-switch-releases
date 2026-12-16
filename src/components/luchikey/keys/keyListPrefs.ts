import { useCallback, useState } from "react";
import { z } from "zod";
import {
  KEY_SORT_ORDERS,
  KEY_STATUS_FILTERS,
  type KeySortOrder,
  type KeyStatusFilter,
} from "./keyListModel";

/** 本机记住的 Key 列表偏好（排序、状态筛选、紧凑列表）；搜索词不记 */
const STORAGE_KEY = "luchikey.keys.listPrefs.v1";

export interface KeyListPrefs {
  sort: KeySortOrder;
  status: KeyStatusFilter;
  dense: boolean;
}

export const DEFAULT_KEY_LIST_PREFS: KeyListPrefs = {
  sort: "created",
  status: "all",
  dense: false,
};

// 每一项单独兜底：一项认不出（旧版本、手改过）不连累别的
const prefsSchema = z.object({
  sort: z.enum(KEY_SORT_ORDERS).catch(DEFAULT_KEY_LIST_PREFS.sort),
  status: z.enum(KEY_STATUS_FILTERS).catch(DEFAULT_KEY_LIST_PREFS.status),
  dense: z.boolean().catch(DEFAULT_KEY_LIST_PREFS.dense),
});

/** 读记住的偏好；没有、坏了、存储不能用时是默认值 */
export function loadKeyListPrefs(): KeyListPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_KEY_LIST_PREFS;
    const parsed = prefsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_KEY_LIST_PREFS;
  } catch {
    // JSON 坏了或存储被禁用：按默认值，不打扰用户
    return DEFAULT_KEY_LIST_PREFS;
  }
}

/** 记下偏好；存不下（隐私模式、配额满）时只在这次打开里有效 */
export function saveKeyListPrefs(prefs: KeyListPrefs): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

/** 偏好的状态 + 改一项就记下来 */
export function useKeyListPrefs() {
  const [prefs, setPrefs] = useState<KeyListPrefs>(loadKeyListPrefs);
  const update = useCallback((patch: Partial<KeyListPrefs>) => {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      saveKeyListPrefs(next);
      return next;
    });
  }, []);
  return [prefs, update] as const;
}
