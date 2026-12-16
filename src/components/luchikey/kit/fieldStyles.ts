/**
 * 卡包风格的输入框和标签（登录页、新建 Key、一键配置共用），叠在上游 Input / Select 的
 * fieldClass 上（cn 会换掉同类的类）。颜色和 reskin.css 给上游输入框的一样：浅灰底 + 细边，
 * 悬停时边加深；聚焦换白底，描边和光晕沿用上游的 focus:border-ring / focus:ring（链接蓝），
 * 出错的红边也沿用上游的 aria-[invalid=true]:border-danger。
 * 细边两种主题都画：深色主题里输入框的底和弹窗差不多深，没有这条边就看不出框在哪。
 */
export const FIELD_CLASS =
  "h-10 rounded-[14px] border-[color:var(--lk-line)] bg-[var(--lk-fill)] px-3.5 text-strong font-normal text-[var(--lk-ink-1)] placeholder:text-[var(--lk-ink-3)] hover:border-[color:var(--lk-dash-hover)] focus:bg-[var(--lk-page)]";

/** 输入框上面的标签（只放标签文字：冒烟脚本按标签全文找输入框） */
export const FIELD_LABEL_CLASS =
  "text-body font-semibold leading-[18px] text-[var(--lk-ink-2)]";
