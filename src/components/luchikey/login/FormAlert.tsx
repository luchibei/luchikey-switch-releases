import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";

/**
 * 登录表单里的出错提示：浅红底、图标加文字（不只靠颜色）。role="alert"：读屏软件马上念出来，
 * 测试也按它找。同一时间只放一条。给 id 时输入框可以用 aria-describedby 指向它：
 * 焦点回到输入框时还能再读到原因。
 */
export function FormAlert({
  id,
  children,
}: {
  id?: string;
  children: ReactNode;
}) {
  return (
    <p
      id={id}
      role="alert"
      className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-danger-bg)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-danger-fg)]"
    >
      <CircleAlert
        aria-hidden="true"
        className="lk-icon mt-px h-4 w-4 shrink-0"
      />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
