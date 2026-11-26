import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";

/*
 * 余额提醒、通行密钥两处共用的小段文字：输入框下面的出错提示、一句黄底警告。
 */

/** 输入框下面的出错提示（红字）：用 id 和输入框的 aria-describedby 连上；出现时读屏马上念 */
export function FieldError({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  return (
    <p
      id={id}
      role="alert"
      className="m-0 text-[12px] font-medium leading-4 text-[var(--lk-danger-fg)]"
    >
      {children}
    </p>
  );
}

/** 一句警告（黄底、带图标，不只靠颜色）：提醒发不出去、要先绑定登录邮箱…… */
export function WarnNote({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]">
      <TriangleAlert
        aria-hidden="true"
        className="lk-icon mt-px h-4 w-4 shrink-0"
      />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** 拼 aria-describedby：去掉没有的 id；一个都没有时是 undefined（不写这个属性） */
export function describedBy(
  ...ids: ReadonlyArray<string | false | null | undefined>
): string | undefined {
  const present = ids.filter((id): id is string => Boolean(id));
  return present.length > 0 ? present.join(" ") : undefined;
}
