import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { RelayAppId } from "@/config/edition";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import {
  isAllowedModelCompatibleWithGroup,
  keyAllowedModels,
} from "@/lib/api/relayKeyEdit";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import {
  keyGroups,
  relayBaseUrlFor,
  supportedTools,
} from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import { fetchGroupModels, groupModelsQueryKey } from "./AllowedModelsPicker";
import { GroupSelector } from "./GroupSelector";
import { useChangeKeyGroup } from "./useChangeKeyGroup";

interface GroupQuickChangeProps {
  apiKey: RelayApiKey;
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  inUseBy: readonly RelayAppId[];
  disabled?: boolean;
  onOpenMultiEdit?: () => void;
  onEditKey?: () => void;
  className?: string;
  title?: string;
  children: ReactNode;
}

/**
 * 在 Key 卡 / 紧凑行上就地更换分组：
 * - 单分组 Key：弹 Popover（360px）内嵌 GroupSelector，选新分组后确认提交。
 * - 多分组 Key：直接打开编辑框并聚焦到主分组。
 * - 工作台托管或正在配置工具时只渲染纯文本。
 */
export function GroupQuickChange({
  apiKey,
  groups,
  groupRates,
  inUseBy,
  disabled = false,
  onOpenMultiEdit,
  onEditKey,
  className,
  title,
  children,
}: GroupQuickChangeProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const currentId = apiKey.groupId !== null ? String(apiKey.groupId) : "";
  const [selectedId, setSelectedId] = useState(currentId);
  const [clearModelsOnUnverified, setClearModelsOnUnverified] = useState(false);
  const { busy, error, clearError, changeGroup } = useChangeKeyGroup(() =>
    setOpen(false),
  );
  const isMultiGroup =
    (apiKey.groupIds?.length ?? 0) > 1 || keyGroups(apiKey, groups).length > 1;
  const allowedModels = useMemo(() => keyAllowedModels(apiKey), [apiKey]);
  const selectedGroup = groups.find((g) => String(g.id) === selectedId);
  const changed = selectedId !== "" && selectedId !== currentId;
  const targetGroupIds = useMemo(
    () => (selectedGroup ? [selectedGroup.id] : []),
    [selectedGroup],
  );
  const shouldCheckTargetModels =
    !disabled &&
    !isMultiGroup &&
    open &&
    changed &&
    selectedGroup !== undefined &&
    allowedModels.length > 0;
  const targetModelsQuery = useQuery({
    queryKey: groupModelsQueryKey(targetGroupIds),
    queryFn: () => fetchGroupModels(targetGroupIds),
    enabled: shouldCheckTargetModels,
    staleTime: 60_000,
    retry: false,
  });

  if (disabled || groups.length === 0) {
    return (
      <span className={className} title={title}>
        {children}
      </span>
    );
  }

  const triggerClass = cn(
    "inline-flex min-w-0 max-w-full items-center gap-1 text-start hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]",
    className,
  );
  const triggerLabel = t("luchikey.keyTools.groupQuick.trigger", {
    name: apiKey.name,
  });

  if (isMultiGroup) {
    return (
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={triggerLabel}
        title={title}
        onClick={() => onOpenMultiEdit?.()}
        className={triggerClass}
      >
        <span className="min-w-0 truncate">{children}</span>
        <ChevronDown
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-[var(--lk-ink-3)]"
        />
      </button>
    );
  }

  const nextKeyShape = {
    groupId: Number(selectedId),
    groupIds: [Number(selectedId)],
    group: selectedGroup ?? null,
  };
  const lostTools =
    changed && inUseBy.length > 0
      ? (() => {
          const after = supportedTools(nextKeyShape, groups);
          return inUseBy.filter((app) => !after.includes(app));
        })()
      : [];
  const baseUrlChanges =
    changed &&
    inUseBy.length > 0 &&
    lostTools.length === 0 &&
    relayBaseUrlFor(apiKey, groups) !== relayBaseUrlFor(nextKeyShape, groups);

  const checkingModels = shouldCheckTargetModels && targetModelsQuery.isLoading;
  const fetchedTargetModels = targetModelsQuery.data?.models ?? [];
  const targetModelsAuthoritative = Boolean(
    shouldCheckTargetModels &&
      targetModelsQuery.isSuccess &&
      targetModelsQuery.data?.supported &&
      !targetModelsQuery.data.allFailed &&
      fetchedTargetModels.length > 0,
  );
  const incompatibleModels = targetModelsAuthoritative
    ? allowedModels.filter(
        (model) =>
          !isAllowedModelCompatibleWithGroup(model, fetchedTargetModels),
      )
    : [];
  const hasKnownIncompatible = incompatibleModels.length > 0;
  const hasUnverifiedModels =
    shouldCheckTargetModels && !checkingModels && !targetModelsAuthoritative;
  const openEdit = onEditKey ?? onOpenMultiEdit;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        setOpen(next);
        if (next) {
          setSelectedId(currentId);
          setClearModelsOnUnverified(false);
          clearError();
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={triggerLabel}
          title={title}
          className={triggerClass}
        >
          <span className="min-w-0 truncate">{children}</span>
          <ChevronDown
            aria-hidden="true"
            className="h-3 w-3 shrink-0 text-[var(--lk-ink-3)]"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        className="max-h-[min(80vh,560px)] w-[360px] overflow-y-auto rounded-2xl border border-[var(--lk-line)] bg-[var(--lk-raised)] p-3 shadow-[var(--lk-shadow-raised)]"
      >
        <div className="flex flex-col gap-2.5">
          <p className="m-0 text-[13.5px] font-bold text-[var(--lk-ink-1)]">
            {t("luchikey.keyTools.groupQuick.title")}
          </p>
          <GroupSelector
            groups={groups}
            value={selectedId}
            groupRates={groupRates}
            disabled={busy}
            listMaxHeightClass="max-h-[min(280px,45vh)]"
            onChange={(value) => {
              setSelectedId(value);
              setClearModelsOnUnverified(false);
              clearError();
            }}
          />
          {lostTools.length > 0 && (
            <p className="m-0 flex items-start gap-1.5 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-2.5 py-2 text-[12px] font-medium leading-4 text-[var(--lk-status-warn-fg)]">
              <TriangleAlert
                aria-hidden="true"
                className="lk-icon mt-px h-3.5 w-3.5 shrink-0"
              />
              <span>
                {t("luchikey.keyEdit.groupLosesTools", {
                  apps: formatAppList(
                    lostTools.map((app) => APP_DISPLAY_NAME[app]),
                    i18n.language,
                  ),
                })}
              </span>
            </p>
          )}
          {baseUrlChanges && (
            <p className="m-0 flex items-start gap-1.5 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-2.5 py-2 text-[12px] font-medium leading-4 text-[var(--lk-status-warn-fg)]">
              <TriangleAlert
                aria-hidden="true"
                className="lk-icon mt-px h-3.5 w-3.5 shrink-0"
              />
              <span>
                {t("luchikey.extraGroups.baseUrlChanges", {
                  apps: formatAppList(
                    inUseBy.map((app) => APP_DISPLAY_NAME[app]),
                    i18n.language,
                  ),
                })}
              </span>
            </p>
          )}
          {hasKnownIncompatible && (
            <div
              role="status"
              data-testid="lk-group-quick-models-conflict"
              className="flex items-start gap-1.5 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-2.5 py-2 text-[12px] font-medium leading-4 text-[var(--lk-status-warn-fg)]"
            >
              <TriangleAlert
                aria-hidden="true"
                className="lk-icon mt-px h-3.5 w-3.5 shrink-0"
              />
              <span>
                {t("luchikey.keyTools.groupQuick.incompatibleModels", {
                  count: incompatibleModels.length,
                  defaultValue:
                    "该 Key 有 {{count}} 个白名单模型不在目标分组中；可清空模型限制后切换，或去编辑中逐项调整。",
                })}
              </span>
            </div>
          )}
          {hasUnverifiedModels && (
            <div
              role="status"
              data-testid="lk-group-quick-models-unverified"
              className="flex flex-col gap-1.5 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-2.5 py-2 text-[12px] font-medium leading-4 text-[var(--lk-status-warn-fg)]"
            >
              <span className="flex items-start gap-1.5">
                <TriangleAlert
                  aria-hidden="true"
                  className="lk-icon mt-px h-3.5 w-3.5 shrink-0"
                />
                <span>
                  {t("luchikey.keyTools.groupQuick.unverifiedModels", {
                    count: allowedModels.length,
                    defaultValue:
                      "该 Key 已限制 {{count}} 个模型，暂无法校验目标分组是否兼容。",
                  })}
                </span>
              </span>
              <label className="flex cursor-pointer items-center gap-1.5 ps-5 text-[11.5px]">
                <Checkbox
                  checked={clearModelsOnUnverified}
                  disabled={busy}
                  onCheckedChange={(state) =>
                    setClearModelsOnUnverified(state === true)
                  }
                />
                <span>
                  {t("luchikey.keyTools.groupQuick.clearModelsOption", {
                    defaultValue: "同时清空模型白名单",
                  })}
                </span>
              </label>
            </div>
          )}
          {error && <FormErrorAlert>{error}</FormErrorAlert>}
          {changed && (
            <div className="flex flex-wrap justify-end gap-2 pt-0.5">
              <PillButton
                type="button"
                variant="muted"
                size="sm"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                {t("luchikey.keyTools.groupQuick.cancel")}
              </PillButton>
              {(hasKnownIncompatible || hasUnverifiedModels) && openEdit && (
                <PillButton
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setOpen(false);
                    openEdit();
                  }}
                >
                  {t("luchikey.keyTools.groupQuick.openEdit", {
                    defaultValue: "去编辑…",
                  })}
                </PillButton>
              )}
              <PillButton
                type="button"
                size="sm"
                loading={busy}
                disabled={checkingModels}
                onClick={() => {
                  if (!selectedGroup) return;
                  void changeGroup(
                    apiKey,
                    selectedGroup.id,
                    selectedGroup.name,
                    {
                      clearAllowedModels:
                        hasKnownIncompatible ||
                        (hasUnverifiedModels && clearModelsOnUnverified),
                    },
                  );
                }}
              >
                {busy
                  ? t("luchikey.keyTools.groupQuick.submitting")
                  : hasKnownIncompatible
                    ? t("luchikey.keyTools.groupQuick.submitClearModels", {
                        defaultValue: "清空模型并换分组",
                      })
                    : t("luchikey.keyTools.groupQuick.submit")}
              </PillButton>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
