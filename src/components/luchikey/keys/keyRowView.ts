import type { TFunction } from "i18next";
import { CalendarClock, Gauge } from "lucide-react";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { RelayAppId } from "@/config/edition";
import { keyToolSupport } from "@/lib/luchikey/keyTools";
import { effectiveKeyStatus } from "./keyListModel";
import {
  canResetQuota,
  canResetRateUsage,
  keyStatusText,
  toolBlockedReason,
} from "./keyRowModel";
import type { UseForOption } from "./KeyRowActions";

/** Key 卡、紧凑行共用的显示数据：实际状态（到期了按已过期算）、能用于哪些工具、「用于…」菜单 */
export interface KeyRowView {
  /** 到期时间已过、网关还没改成 expired */
  isExpiredByTime: boolean;
  effectiveStatus: string;
  effectiveStatusText: string;
  usable: RelayAppId[];
  options: UseForOption[];
  /** 一键补救：额度用完 → 调整额度，已过期 → 续期；别的状态没有 */
  recover: "quota" | "expiry" | null;
  canResetQuota: boolean;
  canResetRateUsage: boolean;
}

export function keyRowView(
  t: TFunction,
  apiKey: RelayApiKey,
  groups: readonly RelayGroup[],
  now: number,
): KeyRowView {
  const effectiveStatus = effectiveKeyStatus(apiKey, now);
  const isExpiredByTime =
    effectiveStatus === "expired" && apiKey.status !== "expired";
  const effectiveStatusText = keyStatusText(t, effectiveStatus);
  const support = keyToolSupport(apiKey, [...groups]);
  return {
    isExpiredByTime,
    effectiveStatus,
    effectiveStatusText,
    usable: support.filter((item) => item.supported).map((item) => item.app),
    options: support.map((item) => ({
      app: item.app,
      blockedReason: toolBlockedReason(
        t,
        item,
        effectiveStatus,
        effectiveStatusText,
      ),
    })),
    recover: keyRecoverField(effectiveStatus),
    canResetQuota: canResetQuota(apiKey),
    canResetRateUsage: canResetRateUsage(apiKey),
  };
}

/** 哪种状态给哪个一键补救 */
export function keyRecoverField(status: string): "quota" | "expiry" | null {
  if (status === "quota_exhausted") return "quota";
  if (status === "expired") return "expiry";
  return null;
}

/** 一键补救按钮的图标 */
export const RECOVER_ICON = { quota: Gauge, expiry: CalendarClock } as const;
