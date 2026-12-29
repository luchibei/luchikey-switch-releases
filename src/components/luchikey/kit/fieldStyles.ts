/**
 * 卡包风格的输入框和标签（登录页、新建 Key、一键配置共用），叠在上游 Input / Select 的
 * fieldClass 上（cn 会换掉同类的类）。颜色和 reskin.css 给上游输入框的一样：浅灰底 + 满足
 * WCAG 1.4.11 的独立控件描边（--lk-control-border），悬停时边加深；聚焦换白底，描边和光晕
 * 沿用上游的 focus:border-ring / focus:ring（链接蓝），出错的红边也沿用 aria-[invalid=true]:border-danger。
 * 圆角 12px（与 --lk-ui-radius-control 一致），高度随界面密度 --h-control 缩放（紧凑 36 / 舒适 40）。
 */
export const FIELD_CLASS =
  "h-[calc(var(--h-control)_+_4px)] rounded-[12px] border border-[color:var(--lk-control-border)] bg-[var(--lk-fill)] px-3.5 text-strong font-normal text-[var(--lk-ink-1)] placeholder:text-[var(--lk-ink-3)] hover:border-[color:var(--lk-ink-3)] focus:bg-[var(--lk-page)]";

/** 输入框上面的标签（只放标签文字：冒烟脚本按标签全文找输入框） */
export const FIELD_LABEL_CLASS =
  "text-body font-semibold leading-[18px] text-[var(--lk-ink-2)]";
