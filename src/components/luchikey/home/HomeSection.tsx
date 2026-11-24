import type { ReactNode } from "react";

interface HomeSectionProps {
  /** 标题的 id：这一节用它命名（读屏按标题跳转） */
  id: string;
  title: ReactNode;
  /** 标题右边的小字或链接；窄了换到标题下面 */
  aside?: ReactNode;
  /** 内容还在加载 */
  busy?: boolean;
  children: ReactNode;
}

/** 首页的一节（「我的工具」「用量概览」）：16px 粗标题 + 右边的说明或链接，下面是内容。 */
export function HomeSection({
  id,
  title,
  aside,
  busy = false,
  children,
}: HomeSectionProps) {
  return (
    <section aria-labelledby={id} aria-busy={busy || undefined}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2
          id={id}
          className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
        >
          {title}
        </h2>
        {aside}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}
