import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { RoundBadge } from "./RoundBadge";
import type { BadgeTone, KitIcon } from "./types";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/*
 * 卡包风格的对话框部件（新建 Key、改 Key、签到、充值、订单……共用）：圆形图标的标题、
 * 靠右的胶囊按钮、表单里的出错提示。输入框和标签的样子在 fieldStyles.ts，和登录页一样。
 */

/** 表单不长的对话框比上游默认的窄一点 */
export const NARROW_DIALOG_CLASS = "max-w-[460px]";

/** 对话框顶部：44px 圆形图标 + 标题 + 一行说明 */
export function DialogHeading({
  icon,
  tone = "blue",
  title,
  description,
}: {
  icon: KitIcon;
  tone?: BadgeTone;
  title: ReactNode;
  description: ReactNode;
}) {
  return (
    <DialogHeader className="flex-row items-center gap-3.5 px-7 pb-2 pt-6">
      <RoundBadge icon={icon} tone={tone} size={44} />
      <div className="min-w-0">
        <DialogTitle className="break-words text-[18px] font-extrabold leading-6 tracking-[-0.01em] text-[var(--lk-ink-1)] [overflow-wrap:anywhere]">
          {title}
        </DialogTitle>
        <DialogDescription className="mt-0.5 text-[13px] leading-[18px] text-[var(--lk-ink-3)]">
          {description}
        </DialogDescription>
      </div>
    </DialogHeader>
  );
}

/** 对话框底部：胶囊按钮靠右 */
export function DialogActions({ children }: { children: ReactNode }) {
  return (
    <DialogFooter className="flex-wrap px-7 pb-6 pt-4">{children}</DialogFooter>
  );
}

/**
 * 表单里的出错提示：浅红底、图标加文字（不只靠颜色）；role="alert" 读屏马上念。
 * 用 div 不用 p：有的地方在里面放带「重试」按钮的一行（div），p 里放不了块元素。
 */
export function FormErrorAlert({
  id,
  children,
}: {
  /** 给了时输入框可以用 `aria-describedby` 指向它：焦点回到输入框时还能读到原因 */
  id?: string;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      role="alert"
      className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-danger-bg)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-danger-fg)]"
    >
      <CircleAlert
        aria-hidden="true"
        className="lk-icon mt-px h-4 w-4 shrink-0"
      />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
