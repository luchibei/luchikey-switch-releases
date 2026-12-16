import type { ReactNode } from "react";
import {
  CircleAlert,
  CircleCheck,
  Loader2,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

/** aria-describedby：把有的几个 id 连起来，一个都没有时不给这个属性 */
export function describedBy(
  ...ids: Array<string | false | null | undefined>
): string | undefined {
  const present = ids.filter((id): id is string => Boolean(id));
  return present.length > 0 ? present.join(" ") : undefined;
}

export type FieldNoteTone = "hint" | "error" | "ok" | "busy";

/** 一行字的内容和语气（检查结论、出错原因） */
export interface FieldNoteContent {
  tone: FieldNoteTone;
  text: string;
}

const TONE_CLASS: Record<FieldNoteTone, string> = {
  hint: "text-[var(--lk-ink-3)]",
  error: "font-medium text-[var(--lk-danger-fg)]",
  ok: "font-medium text-[var(--lk-status-ok-fg)]",
  busy: "text-[var(--lk-ink-3)]",
};

const TONE_ICON: Record<FieldNoteTone, LucideIcon | null> = {
  hint: null,
  error: CircleAlert,
  ok: CircleCheck,
  busy: Loader2,
};

/**
 * 输入框下面的一行字：说明（灰）、出错（红）、检查通过（绿）、正在检查（转圈）。出错和通过都带图标，
 * 不只靠颜色。给 id 让输入框用 aria-describedby 指过来：焦点在输入框上时读屏一起读到；
 * 不设 role="alert"：提交时几格同时出错，读屏会一口气念好几条。
 */
export function FieldNote({
  id,
  tone = "hint",
  children,
}: {
  id?: string;
  tone?: FieldNoteTone;
  children: ReactNode;
}) {
  const Icon = TONE_ICON[tone];
  return (
    <p
      id={id}
      className={cn(
        "m-0 flex items-start gap-1.5 text-[12px] leading-[17px]",
        TONE_CLASS[tone],
      )}
    >
      {Icon && (
        <Icon
          aria-hidden="true"
          className={cn(
            "lk-icon mt-px h-3.5 w-3.5 shrink-0",
            tone === "busy" && "motion-safe:animate-spin",
          )}
        />
      )}
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/**
 * 不是出错的提示块（邮件已发出、站点没开放找回密码……）：浅底、图标加文字，不用红色。
 * role="status"：出现时读屏会念，但不打断正在念的内容。
 */
export function InlineNote({
  icon: Icon,
  children,
}: {
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex items-start gap-2.5 rounded-[16px] bg-[var(--lk-notice-bg)] px-3 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
    >
      <Icon
        aria-hidden="true"
        className="lk-icon mt-px h-4 w-4 shrink-0 text-[var(--lk-status-info-fg)]"
      />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}
