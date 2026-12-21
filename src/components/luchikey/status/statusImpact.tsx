import { useTranslation } from "react-i18next";
import {
  ArrowRightLeft,
  FileWarning,
  Layers,
  TriangleAlert,
} from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import type { RelayAppId } from "@/config/edition";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { UnifiedChannelHealth } from "@/lib/api/relayStatus";
import { cn } from "@/lib/utils";
import { navigateInApp } from "../appNavigation";
import { requestFocusKey } from "../keys/focusKeyIntent";
import { toolsUsingKey, type ToolKeyState } from "../keys/useToolKeys";
import { requestPriceView } from "../prices/priceIntent";
import { requestUsageView } from "../usage/usageViewIntent";

export interface GroupImpact {
  keys: RelayApiKey[];
  tools: RelayAppId[];
}

export const EMPTY_GROUP_IMPACT_MAP: ReadonlyMap<number, GroupImpact> =
  new Map();

/**
 * 将用户的 API Key 与本地工具当前启用的中转站配置按分组 ID 聚合，
 * 以便服务状态页在某个渠道降级或异常时，直观提示受影响的本地工具与 Key，并给出 1-click 自救动作。
 */
export function buildGroupImpactMap(
  keys: readonly RelayApiKey[],
  toolKeys: Record<RelayAppId, ToolKeyState>,
): Map<number, GroupImpact> {
  const map = new Map<number, GroupImpact>();
  for (const apiKey of keys) {
    const groupIds = new Set<number>();
    if (Array.isArray(apiKey.groupIds)) {
      for (const id of apiKey.groupIds) {
        if (typeof id === "number" && id > 0) groupIds.add(id);
      }
    }
    if (typeof apiKey.groupId === "number" && apiKey.groupId > 0) {
      groupIds.add(apiKey.groupId);
    }
    if (typeof apiKey.group?.id === "number" && apiKey.group.id > 0) {
      groupIds.add(apiKey.group.id);
    }
    if (groupIds.size === 0) continue;

    const activeTools = toolsUsingKey(toolKeys, apiKey.key);
    for (const gid of groupIds) {
      let entry = map.get(gid);
      if (!entry) {
        entry = { keys: [], tools: [] };
        map.set(gid, entry);
      }
      if (!entry.keys.some((k) => k.id === apiKey.id)) {
        entry.keys.push(apiKey);
      }
      for (const app of activeTools) {
        if (!entry.tools.includes(app)) {
          entry.tools.push(app);
        }
      }
    }
  }
  return map;
}

export interface ChannelImpactStripProps {
  health: UnifiedChannelHealth;
  groupId?: number | null;
  platform?: string | null;
  impact?: GroupImpact;
  className?: string;
}

/**
 * 渠道降级/异常时的本地影响与自救条：
 * - 若有用户 Key/工具落在该分组，高亮受影响的 Key 数和工具名，并给出一键「切换分组」；
 * - 提供「查看同平台渠道」与「查看错误日志」跳转，闭环排障路径。
 */
export function ChannelImpactStrip({
  health,
  groupId,
  platform,
  impact,
  className,
}: ChannelImpactStripProps) {
  const { t } = useTranslation();
  if (health !== "down" && health !== "degraded") return null;

  const affectedKeys = impact?.keys ?? [];
  const affectedTools = impact?.tools ?? [];
  const normalizedPlatform = platform?.trim().toLowerCase() ?? "";
  const validGroupId =
    typeof groupId === "number" && groupId > 0 ? groupId : undefined;
  const primaryKey = affectedKeys[0];

  return (
    <div
      data-testid="lk-channel-impact-strip"
      className={cn(
        "mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[14px] px-3 py-2 text-[12px]",
        affectedKeys.length > 0
          ? health === "down"
            ? "bg-[var(--lk-status-exhausted-bg)] text-[var(--lk-status-exhausted-fg)]"
            : "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]"
          : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)]",
        className,
      )}
    >
      {affectedKeys.length > 0 ? (
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium">
          <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>
            {t("luchikey.status.impact.affectedKeys", {
              count: affectedKeys.length,
            })}
          </span>
          {affectedTools.length > 0 && (
            <span className="opacity-90">
              ·{" "}
              {t("luchikey.status.impact.affectedTools", {
                apps: affectedTools
                  .map((app) => APP_DISPLAY_NAME[app])
                  .join(" / "),
              })}
            </span>
          )}
        </span>
      ) : (
        <span className="text-[11.5px] text-[var(--lk-ink-3)]">
          {health === "down"
            ? t("luchikey.status.toolGroupDown")
            : t("luchikey.status.toolGroupDegraded")}
        </span>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {primaryKey && (
          <PillButton
            size="sm"
            variant="outline"
            icon={ArrowRightLeft}
            onClick={() => {
              requestFocusKey({
                keyId: primaryKey.id,
                openEdit: true,
                focusField: "group",
              });
              navigateInApp("lkKeys");
            }}
          >
            {t("luchikey.status.impact.switchGroup")}
          </PillButton>
        )}
        {normalizedPlatform && (
          <PillButton
            size="sm"
            variant="ghost"
            icon={Layers}
            onClick={() => {
              requestPriceView({ platform: normalizedPlatform });
              navigateInApp("lkPrices");
            }}
          >
            {t("luchikey.status.impact.viewAlternatives")}
          </PillButton>
        )}
        <PillButton
          size="sm"
          variant="ghost"
          icon={FileWarning}
          onClick={() => {
            requestUsageView({
              tab: "errors",
              ...(validGroupId ? { groupId: validGroupId } : {}),
            });
            navigateInApp("usage");
          }}
        >
          {t("luchikey.status.impact.viewErrors")}
        </PillButton>
      </div>
    </div>
  );
}
