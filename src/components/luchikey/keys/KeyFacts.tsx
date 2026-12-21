import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { ToolGlyph } from "@/components/luchikey/kit";
import type { RelayAppId } from "@/config/edition";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { formatAppList } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import { GroupCapabilityTags } from "./GroupCapabilityTags";

/** 花费还没取到时的占位 */
const EMPTY_VALUE = "—";
const TOOL_GLYPH_SIZE = 14;

interface KeyFactsProps {
  /** 「Claude 标准 · 1 倍」 */
  groupText: string;
  /** 可选：就地换分组的按钮/弹窗（不传则纯文本） */
  groupNode?: ReactNode;
  primaryGroup?: RelayGroup | null;
  /** 这把 Key 能用于的工具 */
  usable: readonly RelayAppId[];
  /** 「今日 $1.50」；花费还没取到时不给 */
  todayText?: string;
  /** 「近 30 天 $12.34」；花费还没取到时不给 */
  monthText?: string;
  /** 模型白名单（空时不展示） */
  allowedModels?: readonly string[];
}

/**
 * Key 行里的三栏：分组 / 可用于 / 花费。按比例分宽（分组最宽、花费最窄，照效果图
 * 1.2 : 1 : 0.7），放不下时换行，不会撑破窄窗口里的白纸。
 */
export function KeyFacts({
  groupText,
  groupNode,
  primaryGroup,
  usable,
  todayText,
  monthText,
  allowedModels = [],
}: KeyFactsProps) {
  const { t, i18n } = useTranslation();
  const toolsText =
    usable.length > 0
      ? formatAppList(
          usable.map((app) => APP_DISPLAY_NAME[app]),
          i18n.language,
        )
      : t("luchikey.keys.noTools");

  return (
    <dl className="m-0 mt-2.5 flex flex-wrap gap-x-4 gap-y-2">
      <Fact
        label={t("luchikey.keys.group")}
        title={groupText}
        className="flex-[1.15_1_128px]"
        wrap
      >
        {groupNode ?? <span className="line-clamp-2">{groupText}</span>}
        {primaryGroup && (
          <GroupCapabilityTags group={primaryGroup} max={2} className="mt-1" />
        )}
        {allowedModels.length > 0 && (
          <span
            title={allowedModels.join(", ")}
            className="mt-1 block truncate font-mono text-[11.5px] font-medium text-[var(--lk-ink-3)]"
          >
            {t("luchikey.keyTools.allowedModels.factLabel")}:{" "}
            {allowedModels.slice(0, 2).join(", ")}
            {allowedModels.length > 2 ? ` +${allowedModels.length - 2}` : ""}
          </span>
        )}
      </Fact>
      <Fact
        label={t("luchikey.keys.tools")}
        title={toolsText}
        className="flex-[1.25_1_146px]"
        wrap
      >
        {usable.length > 0 ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden="true"
              className="flex shrink-0 items-center gap-1"
            >
              {usable.map((app) => (
                <ToolGlyph key={app} app={app} size={TOOL_GLYPH_SIZE} />
              ))}
            </span>
            <span className="min-w-0 line-clamp-2">{toolsText}</span>
          </span>
        ) : (
          <span className="font-semibold text-[var(--lk-ink-3)]">
            {toolsText}
          </span>
        )}
      </Fact>
      <Fact
        label={t("luchikey.keys.spent")}
        title={todayText ?? EMPTY_VALUE}
        className="flex-[0.65_1_80px]"
        valueClassName="lk-num"
      >
        <span>{todayText ?? EMPTY_VALUE}</span>
        {monthText && (
          <span className="mt-0.5 block text-[12px] font-normal text-[var(--lk-ink-3)]">
            {monthText}
          </span>
        )}
      </Fact>
    </dl>
  );
}

function Fact({
  label,
  title,
  className,
  valueClassName,
  wrap = false,
  children,
}: {
  label: string;
  /** 截断时悬停看全文 */
  title?: string;
  className?: string;
  valueClassName?: string;
  wrap?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-[12px] font-semibold leading-4 text-[var(--lk-ink-3)]">
        {label}
      </dt>
      <dd
        title={title}
        className={cn(
          "m-0 mt-[3px] text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]",
          wrap ? "break-words" : "truncate",
          valueClassName,
        )}
      >
        {children}
      </dd>
    </div>
  );
}
