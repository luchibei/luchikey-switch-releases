import type { ReactNode } from "react";
import {
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import { cn } from "@/lib/utils";

/**
 * 账号与安全页的一节：标题（h2）+ 一句说明 + 内容。各节之间的间距由页面给（26px，和钱包页一样）。
 */
export function AccountSection({
  id,
  title,
  description,
  actions,
  children,
}: {
  /** 标题的 id（`aria-labelledby` 用），整页唯一 */
  id: string;
  title: ReactNode;
  description?: ReactNode;
  /** 标题右边的按钮（如「刷新」） */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <h2
            id={id}
            tabIndex={-1}
            className="m-0 scroll-mt-14 rounded-[6px] text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
          >
            {title}
          </h2>
          {description && (
            <p className="m-0 mt-0.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
              {description}
            </p>
          )}
        </div>
        {actions && (
          <div className="flex shrink-0 items-center gap-2">{actions}</div>
        )}
      </div>
      <div className="mt-3 flex flex-col gap-2.5">{children}</div>
    </section>
  );
}

/**
 * 一行设置（浅底圆角的 `lk-row`）：左边圆形图标，中间名称和说明，右边状态或按钮。
 * 窗口窄时右边的按钮换到下一行。`children` 放在名称下面（展开的表单、列表）。
 */
export function AccountRow({
  icon,
  tone = "slate",
  title,
  hint,
  trailing,
  children,
  className,
}: {
  icon: KitIcon;
  tone?: BadgeTone;
  title: ReactNode;
  hint?: ReactNode;
  /** 右边：状态药丸、按钮 */
  trailing?: ReactNode;
  /** 行里展开的内容（整行宽） */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("lk-row flex flex-col gap-3 py-2.5 pe-4 ps-2.5", className)}
    >
      <div className="flex min-h-[40px] flex-wrap items-center gap-x-3 gap-y-2">
        <RoundBadge tone={tone} size={40} icon={icon} />
        <div className="flex min-w-0 flex-1 basis-[180px] flex-col">
          <span className="text-[14px] font-bold leading-[18px] text-[var(--lk-ink-1)]">
            {title}
          </span>
          {hint && (
            <span className="mt-0.5 break-words text-[12px] leading-4 text-[var(--lk-ink-3)]">
              {hint}
            </span>
          )}
        </div>
        {trailing && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {trailing}
          </div>
        )}
      </div>
      {children && <div className="min-w-0 ps-[52px]">{children}</div>}
    </div>
  );
}

/** 行里的一小段提示（浅灰字） */
export function RowNote({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
      {children}
    </p>
  );
}
