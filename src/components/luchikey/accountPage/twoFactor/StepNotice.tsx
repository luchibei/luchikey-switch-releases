import type { ReactNode } from "react";
import { Info, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

type NoticeTone = "warn" | "info";

const TONE_CLASS: Record<NoticeTone, string> = {
  warn: "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]",
  info: "bg-[var(--lk-status-info-bg)] text-[var(--lk-status-info-fg)]",
};

/**
 * 对话框里的一段提醒：浅黄（要当心的事）或浅蓝底，图标加文字（不只靠颜色）。
 * `live`：中途冒出来的（这次设置过期了），读屏马上念；一打开就在的说明不用。
 */
export function StepNotice({
  tone = "warn",
  live = false,
  children,
}: {
  tone?: NoticeTone;
  live?: boolean;
  children: ReactNode;
}) {
  const Icon = tone === "warn" ? TriangleAlert : Info;
  return (
    <div
      role={live ? "alert" : undefined}
      className={cn(
        "flex items-start gap-2 rounded-[14px] px-3 py-2 text-[12.5px] font-medium leading-[18px]",
        TONE_CLASS[tone],
      )}
    >
      <Icon aria-hidden="true" className="lk-icon mt-px h-4 w-4 shrink-0" />
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
    </div>
  );
}
