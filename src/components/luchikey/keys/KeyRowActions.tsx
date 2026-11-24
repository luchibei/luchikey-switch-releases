import { useTranslation } from "react-i18next";
import { AppWindow, ChevronDown, Copy, Ellipsis, Trash2 } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  IconCircleButton,
  PillButton,
  ToolMark,
} from "@/components/luchikey/kit";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { RelayAppId } from "@/config/edition";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { extractErrorMessage } from "@/utils/errorUtils";

/** 卡包风格的下拉菜单：大圆角、弹层阴影 */
const MENU_CLASS = "rounded-2xl p-1.5 shadow-v7-lg";
const MENU_ITEM_CLASS = "rounded-xl px-2.5 py-2 text-[13.5px]";
const MENU_TOOL_MARK_SIZE = 28;

/** 「用于…」菜单里的一项：不能点时带原因 */
export interface UseForOption {
  app: RelayAppId;
  blockedReason: string | null;
}

interface KeyRowActionsProps {
  /** 完整的 Key（只用来复制，不显示） */
  apiKeyValue: string;
  options: readonly UseForOption[];
  /** 正在给哪个工具配置（「用于…」转圈、禁用） */
  applying: RelayAppId | null;
  /** 别的 Key 正在配置：「用于…」禁用，不转圈 */
  applyLocked: boolean;
  onUseFor: (app: RelayAppId) => void;
  onDelete: () => void;
  onEditInConsole: () => void;
}

/** Key 行右上角：「用于…」、复制、更多操作（在控制台编辑 / 删除）。 */
export function KeyRowActions({
  apiKeyValue,
  options,
  applying,
  applyLocked,
  onUseFor,
  onDelete,
  onEditInConsole,
}: KeyRowActionsProps) {
  return (
    <div className="ms-auto flex shrink-0 items-center gap-1.5">
      <UseForMenu
        options={options}
        applying={applying}
        applyLocked={applyLocked}
        onUseFor={onUseFor}
      />
      <CopyKeyButton value={apiKeyValue} />
      <MoreActionsMenu onDelete={onDelete} onEditInConsole={onEditInConsole} />
    </div>
  );
}

function UseForMenu({
  options,
  applying,
  applyLocked,
  onUseFor,
}: Pick<
  KeyRowActionsProps,
  "options" | "applying" | "applyLocked" | "onUseFor"
>) {
  const { t } = useTranslation();
  const busy = applying !== null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={busy || applyLocked}>
        <PillButton
          variant="soft"
          loading={busy}
          trailingIcon={busy ? undefined : ChevronDown}
          // 照效果图：字号 13、左宽右窄；字号后面跟着行高，免得 tailwind-merge 去掉行高
          className="gap-1 pe-2.5 ps-3.5 text-[13px] leading-none"
        >
          {applying
            ? t("luchikey.keys.applying", { app: APP_DISPLAY_NAME[applying] })
            : t("luchikey.keys.useFor")}
        </PillButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={cn(MENU_CLASS, "min-w-[248px]")}
      >
        {options.map(({ app, blockedReason }) => (
          <DropdownMenuItem
            key={app}
            disabled={blockedReason !== null}
            onSelect={() => onUseFor(app)}
            // 不能点的项不整体变淡：原因那行要看得清，只把工具名和图标调灰
            className={cn(
              MENU_ITEM_CLASS,
              "group items-start gap-2.5 data-[disabled]:opacity-100",
            )}
          >
            <ToolMark
              app={app}
              size={MENU_TOOL_MARK_SIZE}
              className="group-data-[disabled]:opacity-50"
            />
            <span className="flex min-w-0 flex-col gap-0.5 pt-[3px]">
              <span className="font-semibold leading-5 text-[var(--lk-ink-1)] group-data-[disabled]:text-[var(--lk-ink-3)]">
                {t("luchikey.keys.useForApp", { app: APP_DISPLAY_NAME[app] })}
              </span>
              {blockedReason && (
                <span className="text-[12px] leading-4 text-[var(--lk-ink-3)]">
                  {blockedReason}
                </span>
              )}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CopyKeyButton({ value }: { value: string }) {
  const { t } = useTranslation();
  const copy = async () => {
    try {
      await copyText(value);
      toast.success(t("luchikey.keys.copied"));
    } catch (error) {
      toast.error(
        t("luchikey.keys.copyFailed", {
          error: extractErrorMessage(error) || String(error),
        }),
      );
    }
  };
  return (
    <IconCircleButton
      aria-label={t("luchikey.keys.copy")}
      icon={Copy}
      onClick={() => void copy()}
    />
  );
}

function MoreActionsMenu({
  onDelete,
  onEditInConsole,
}: Pick<KeyRowActionsProps, "onDelete" | "onEditInConsole">) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconCircleButton
          aria-label={t("luchikey.keys.moreActions")}
          icon={Ellipsis}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={cn(MENU_CLASS, "min-w-[180px]")}
      >
        <DropdownMenuItem
          onSelect={onEditInConsole}
          className={MENU_ITEM_CLASS}
        >
          <AppWindow
            aria-hidden="true"
            className="lk-icon h-4 w-4 text-[var(--lk-ink-icon)]"
          />
          {t("luchikey.keys.manageInConsole")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={onDelete}
          className={cn(
            MENU_ITEM_CLASS,
            "text-[var(--lk-danger-fg)] focus:bg-[var(--lk-danger-bg)] focus:text-[var(--lk-danger-fg)]",
          )}
        >
          <Trash2 aria-hidden="true" className="lk-icon h-4 w-4" />
          {t("luchikey.keys.delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
