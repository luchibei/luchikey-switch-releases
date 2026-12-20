import { createContext, useContext, useSyncExternalStore } from "react";
import {
  publishedContactCenter,
  subscribeContactCenter,
  type ContactCenter,
} from "./contactBridge";

export type { ContactCenter } from "./contactBridge";

export const ContactCenterContext = createContext<ContactCenter | null>(null);

/** 外面没有 Provider 时（单独渲染的测试）：什么也不做 */
const NO_CONTACT_CENTER: ContactCenter = {
  open: () => undefined,
  hasChannels: false,
};

/**
 * 联系客服的入口（见 `ContactCenterProvider`）。不在 Provider 里面时（工单对话框）
 * 用登记着的那一份；一份都没有时什么也不做。
 */
export function useContactSupport(): ContactCenter {
  const fromContext = useContext(ContactCenterContext);
  const fromBridge = useSyncExternalStore(
    subscribeContactCenter,
    publishedContactCenter,
    publishedContactCenter,
  );
  return fromContext ?? fromBridge ?? NO_CONTACT_CENTER;
}
