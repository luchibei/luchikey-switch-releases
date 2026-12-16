import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { RelayAppId } from "@/config/edition";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import {
  keyGroups,
  relayBaseUrlFor,
  supportedTools,
} from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import { GroupSelector } from "./GroupSelector";
import { useChangeKeyGroup } from "./useChangeKeyGroup";

interface GroupQuickChangeProps {
  apiKey: RelayApiKey;
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  inUseBy: readonly RelayAppId[];
  disabled?: boolean;
  onOpenMultiEdit?: () => void;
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
  className,
  title,
  children,
}: GroupQuickChangeProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const currentId = apiKey.groupId !== null ? String(apiKey.groupId) : "";
  const [selectedId, setSelectedId] = useState(currentId);
  const { busy, error, clearError, changeGroup } = useChangeKeyGroup(() =>
    setOpen(false),
  );
  const isMultiGroup =
    (apiKey.groupIds?.length ?? 0) > 1 || keyGroups(apiKey, groups).length > 1;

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

  const selectedGroup = groups.find((g) => String(g.id) === selectedId);
  const changed = selectedId !== "" && selectedId !== currentId;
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

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        setOpen(next);
        if (next) {
          setSelectedId(currentId);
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
        className="w-[360px] rounded-2xl border border-[var(--lk-line)] bg-[var(--lk-paper)] p-3 shadow-[var(--lk-shadow-raised)]"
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
          {error && <FormErrorAlert>{error}</FormErrorAlert>}
          {changed && (
            <div className="flex justify-end gap-2 pt-0.5">
              <PillButton
                type="button"
                variant="muted"
                size="sm"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                {t("luchikey.keyTools.groupQuick.cancel")}
              </PillButton>
              <PillButton
                type="button"
                size="sm"
                loading={busy}
                onClick={() => {
                  if (!selectedGroup) return;
                  void changeGroup(
                    apiKey,
                    selectedGroup.id,
                    selectedGroup.name,
                  );
                }}
              >
                {busy
                  ? t("luchikey.keyTools.groupQuick.submitting")
                  : t("luchikey.keyTools.groupQuick.submit")}
              </PillButton>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
