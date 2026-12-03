import type { ContactContext } from "./contactTypes";

/** 「联系客服」的开关：打开对话框，和站长配没配联系渠道 */
export interface ContactCenter {
  /** 打开「联系客服」；带上下文时对话框顶部写明遇到的问题 */
  open: (context?: ContactContext) => void;
  /** 站长配置了联系渠道或联系方式（没有时对话框里只有工单、文档这些办法） */
  hasChannels: boolean;
}

type Listener = () => void;

/**
 * 挂着的那一份「联系客服」，给 Provider 外面的组件用：工单对话框画在 `SupportCenterProvider`
 * 里、`ContactCenterProvider` 外面（main.tsx），React 的 context 够不着，就从这里取。
 * 同一时间只有一个 Provider（应用里就挂一份）；卸载时只清掉自己登记的那一份。
 */
let published: ContactCenter | null = null;
const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((listener) => listener());
}

/** Provider 登记自己（值变了就重新登记）；返回撤销登记的函数 */
export function publishContactCenter(center: ContactCenter): () => void {
  published = center;
  notify();
  return () => {
    if (published !== center) return;
    published = null;
    notify();
  };
}

export function subscribeContactCenter(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishedContactCenter(): ContactCenter | null {
  return published;
}
