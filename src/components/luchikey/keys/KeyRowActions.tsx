import { Fragment, type ReactElement } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
  ChartColumn,
  ChevronDown,
  CircleDollarSign,
  Ellipsis,
  Pencil,
  Activity,
  Power,
  PowerOff,
  RotateCcw,
  Share2,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  IconCircleButton,
  PillButton,
  ToolMark,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { RowContextMenu } from "@/components/luchikey/kit/RowContextMenu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { RelayAppId } from "@/config/edition";
import { isInactiveKeyStatus } from "@/lib/luchikey/keyTools";
import { cn } from "@/lib/utils";
import { extractErrorMessage } from "@/utils/errorUtils";
import type { KeyRowProps } from "./KeyRow";
import { CopyMorphGlyph } from "./CopyValueButton";
import { effectiveKeyStatus } from "./keyListModel";
import { canResetQuota, canResetRateUsage } from "./keyRowModel";

/** 卡包风格的下拉菜单：大圆角、弹层阴影 */
const MENU_CLASS = "rounded-2xl p-1.5 shadow-v7-lg";
const MENU_ITEM_CLASS = "rounded-xl px-2.5 py-2 text-[13.5px]";
const MENU_TOOL_MARK_SIZE = 28;
/** 「⋯」菜单和行的右键菜单：同一个样子 */
const MORE_MENU_CLASS = cn(MENU_CLASS, "min-w-[180px]");
const DANGER_ITEM_CLASS =
  "text-[var(--lk-danger-fg)] focus:bg-[var(--lk-danger-bg)] focus:text-[var(--lk-danger-fg)]";

/** 「用于…」菜单里的一项：不能点时带原因 */
export interface UseForOption {
  app: RelayAppId;
  blockedReason: string | null;
}

/** 「⋯」菜单里的那组操作；行的右键菜单（右键、Shift+F10、菜单键）用同一份 */
export interface KeyMenuActions {
  onDelete: () => void;
  onEdit: () => void;
  /** 这把 Key 近 30 天的用量 */
  onShowUsage: () => void;
  /** 查看这把 Key 对应分组的模型价格 */
  onShowPrices?: () => void;
  /** 启用 / 停用（看 `active`） */
  onToggleStatus: () => void;
  /** 这把 Key 现在是不是启用的（菜单里显示「停用」还是「启用」） */
  active: boolean;
  /** 只有启用、停用两种状态能一键切换；过期、额度用完的去「编辑」里改 */
  toggleable: boolean;
  /** 正在启用 / 停用这把 Key */
  toggling: boolean;
  /** 测试连接（不给时菜单里没有这一项） */
  onTest?: () => void;
  /** 正在测试这把 Key（菜单项禁用） */
  testing: boolean;
  /** 在其他软件中使用（Base URL、代码片段） */
  onUseElsewhere?: () => void;
  onResetQuota?: () => void;
  onResetRateUsage?: () => void;
}

/** 从 Key 行的参数里取出「⋯」菜单要的那组操作（Key 卡和紧凑行共用） */
export function keyMenuActions(
  props: KeyRowProps,
  now = props.now ?? Date.now(),
): KeyMenuActions {
  const effectiveStatus = effectiveKeyStatus(props.apiKey, now);
  return {
    onDelete: props.onDelete,
    onEdit: props.onEdit,
    onShowUsage: props.onShowUsage,
    onShowPrices: props.onShowPrices,
    onToggleStatus: props.onToggleStatus,
    active: effectiveStatus === "active",
    toggleable:
      effectiveStatus === "active" || isInactiveKeyStatus(effectiveStatus),
    toggling: props.toggling ?? false,
    onTest: props.onTest,
    testing: props.testState?.phase === "running",
    onUseElsewhere: props.onUseElsewhere,
    onResetQuota:
      props.onResetUsage && canResetQuota(props.apiKey)
        ? () => props.onResetUsage?.("quota")
        : undefined,
    onResetRateUsage:
      props.onResetUsage && canResetRateUsage(props.apiKey)
        ? () => props.onResetUsage?.("rate")
        : undefined,
  };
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
  /** 「⋯」里的操作（编辑 / 用量 / 启用或停用 / 删除……） */
  menu: KeyMenuActions;
  /** 是否在「⋯」前面显示圆形编辑按钮（卡片视图用，紧凑行放不下） */
  showEditButton?: boolean;
}

/** Key 行右上角：「用于…」、复制、编辑（卡片视图）、更多操作（编辑 / 启用或停用 / 删除）。 */
export function KeyRowActions({
  apiKeyValue,
  options,
  applying,
  applyLocked,
  onUseFor,
  menu,
  showEditButton = true,
}: KeyRowActionsProps) {
  const { t } = useTranslation();
  return (
    <div className="ms-auto flex shrink-0 items-center gap-1.5">
      <UseForMenu
        options={options}
        applying={applying}
        applyLocked={applyLocked}
        onUseFor={onUseFor}
      />
      <CopyKeyButton value={apiKeyValue} />
      {showEditButton && (
        <IconCircleButton
          aria-label={t("luchikey.keyTools.groupQuick.edit")}
          title={t("luchikey.keyTools.groupQuick.edit")}
          icon={Pencil}
          onClick={menu.onEdit}
        />
      )}
      <MoreActionsMenu menu={menu} />
    </div>
  );
}

/**
 * 整行的右键菜单：在 Key 行上右键，或焦点在行里时按 Shift+F10 / 菜单键，弹出和「⋯」同一组操作。
 * 眼下点不了的项（正在测试、正在启用或停用）在这里不出现，不变灰（HIG context-menus）。
 */
export function KeyRowContextMenu({
  titleId,
  menu,
  children,
}: {
  /** 行标题的 id：菜单的名字 */
  titleId: string;
  menu: KeyMenuActions;
  children: ReactElement;
}) {
  return (
    <RowContextMenu
      labelledBy={titleId}
      contentClassName={MORE_MENU_CLASS}
      items={<KeyMenuItems menu={menu} hideUnavailable />}
    >
      {children}
    </RowContextMenu>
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
  const { copied, copy: copyValue } = useCopyFeedback();
  const copy = () => {
    void copyValue(value, {
      secret: true,
      successMessage: t("luchikey.keys.copied"),
      errorMessage: (error) =>
        t("luchikey.keys.copyFailed", {
          error: extractErrorMessage(error) || String(error),
        }),
    });
  };
  return (
    <IconCircleButton
      aria-label={t("luchikey.keys.copy")}
      icon={CopyMorphGlyph}
      data-copied={copied ? "true" : "false"}
      className="lk-copy-btn"
      onClick={copy}
    />
  );
}

function MoreActionsMenu({ menu }: { menu: KeyMenuActions }) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconCircleButton
          aria-label={t("luchikey.keys.moreActions")}
          icon={Ellipsis}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={MORE_MENU_CLASS}>
        <KeyMenuItems menu={menu} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface KeyMenuItem {
  id: string;
  group: 1 | 2 | 3;
  icon: LucideIcon;
  label: string;
  onSelect: () => void;
  /** 正在进行（测试、启用或停用）：「⋯」里变灰，右键菜单里不出现 */
  disabled?: boolean;
  /** 删除：红字，排在最后 */
  danger?: boolean;
}

/** 「⋯」菜单和右键菜单共用的那一份菜单项清单（顺序就是显示顺序） */
function keyMenuItems(t: TFunction, menu: KeyMenuActions): KeyMenuItem[] {
  return [
    {
      id: "edit",
      group: 1,
      icon: Pencil,
      label: t("luchikey.keyEdit.menuEdit"),
      onSelect: menu.onEdit,
    },
    ...(menu.onResetQuota
      ? [
          {
            id: "reset-quota",
            group: 1 as const,
            icon: RotateCcw,
            label: t("luchikey.keyTools.reset.menuQuota"),
            onSelect: menu.onResetQuota,
          },
        ]
      : []),
    ...(menu.onResetRateUsage
      ? [
          {
            id: "reset-rate",
            group: 1 as const,
            icon: RotateCcw,
            label: t("luchikey.keyTools.reset.menuRate"),
            onSelect: menu.onResetRateUsage,
          },
        ]
      : []),
    {
      id: "usage",
      group: 1,
      icon: ChartColumn,
      label: t("luchikey.keyUsage.menu"),
      onSelect: menu.onShowUsage,
    },
    ...optionalKeyMenuItems(t, menu),
    {
      id: "delete",
      group: 3,
      icon: Trash2,
      label: t("luchikey.keys.delete"),
      onSelect: menu.onDelete,
      danger: true,
    },
  ];
}

/** 看情况才有的几项：价格、测试连接、在其他软件中使用、启用或停用 */
function optionalKeyMenuItems(
  t: TFunction,
  menu: KeyMenuActions,
): KeyMenuItem[] {
  const optional = (item: KeyMenuItem, show: unknown): KeyMenuItem[] =>
    show ? [item] : [];
  return [
    ...optional(
      {
        id: "prices",
        group: 1,
        icon: CircleDollarSign,
        label: t("luchikey.pricing.viewPrices"),
        onSelect: () => menu.onShowPrices?.(),
      },
      menu.onShowPrices,
    ),
    ...optional(
      {
        id: "test",
        group: 2,
        icon: Activity,
        label: t("luchikey.keyTools.test.menu"),
        onSelect: () => menu.onTest?.(),
        disabled: menu.testing,
      },
      menu.onTest,
    ),
    ...optional(
      {
        id: "elsewhere",
        group: 2,
        icon: Share2,
        label: t("luchikey.keyTools.elsewhere.menu"),
        onSelect: () => menu.onUseElsewhere?.(),
      },
      menu.onUseElsewhere,
    ),
    ...optional(
      {
        id: "toggle",
        group: 3,
        icon: menu.active ? PowerOff : Power,
        label: menu.active
          ? t("luchikey.keyEdit.menuDisable")
          : t("luchikey.keyEdit.menuEnable"),
        onSelect: menu.onToggleStatus,
        disabled: menu.toggling,
      },
      menu.toggleable,
    ),
  ];
}

/** 把清单画成菜单项；hideUnavailable（右键菜单）时点不了的项不出现 */
function KeyMenuItems({
  menu,
  hideUnavailable = false,
}: {
  menu: KeyMenuActions;
  hideUnavailable?: boolean;
}) {
  const { t } = useTranslation();
  const items = keyMenuItems(t, menu).filter(
    (item) => !(hideUnavailable && item.disabled),
  );
  return (
    <>
      {items.map(
        ({ id, group, icon: Icon, label, onSelect, disabled, danger }, idx) => (
          <Fragment key={id}>
            {idx > 0 && items[idx - 1].group !== group && (
              <DropdownMenuSeparator className="-mx-1.5" />
            )}
            <DropdownMenuItem
              disabled={disabled}
              onSelect={onSelect}
              className={cn(MENU_ITEM_CLASS, danger && DANGER_ITEM_CLASS)}
            >
              <Icon
                aria-hidden="true"
                className={cn(
                  "lk-icon h-4 w-4",
                  !danger && "text-[var(--lk-ink-icon)]",
                )}
              />
              {label}
            </DropdownMenuItem>
          </Fragment>
        ),
      )}
    </>
  );
}
