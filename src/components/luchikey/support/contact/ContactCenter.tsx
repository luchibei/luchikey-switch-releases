import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useGatewaySettings } from "../../account/queries";
import { ContactSupportDialog } from "./ContactSupportDialog";
import {
  publishContactCenter,
  publishedContactCenter,
  subscribeContactCenter,
  type ContactCenter,
} from "./contactBridge";
import { usableChannels } from "./contactChannels";
import type { ContactContext } from "./contactTypes";

export type { ContactCenter } from "./contactBridge";

const ContactCenterContext = createContext<ContactCenter | null>(null);

/** 外面没有 Provider 时（单独渲染的测试）：什么也不做 */
const NO_CONTACT_CENTER: ContactCenter = {
  open: () => undefined,
  hasChannels: false,
};

/**
 * 「联系客服」对话框只放一份：账号菜单、全部功能、登录失败、充值失败、兑换失败、工单……都开同一个。
 * 公开设置不用登录也能读，所以没登录（登录不上）时也能联系客服。
 * 挂在 `SupportCenterProvider` 里面（对话框里能直接提交工单）、`PaymentCenterProvider` 外面
 * （main.tsx）。工单对话框在它外面，经 {@link publishContactCenter} 也能打开它。
 */
export function ContactCenterProvider({ children }: { children: ReactNode }) {
  const settings = useGatewaySettings().data;
  const hasChannels = Boolean(
    settings &&
      (usableChannels(settings.contactChannels).length > 0 ||
        Boolean(settings.contactInfo)),
  );
  // 每次打开换一个 session：对话框重新挂载，不留上一次的上下文和展开状态
  const [state, setState] = useState<{
    open: boolean;
    context: ContactContext | null;
    session: number;
  }>({ open: false, context: null, session: 0 });
  const value = useMemo<ContactCenter>(
    () => ({
      open: (context) =>
        setState((current) => ({
          open: true,
          context: context ?? null,
          session: current.session + 1,
        })),
      hasChannels,
    }),
    [hasChannels],
  );
  useEffect(() => publishContactCenter(value), [value]);
  return (
    <ContactCenterContext.Provider value={value}>
      {children}
      <ContactSupportDialog
        key={state.session}
        open={state.open}
        context={state.context}
        onOpenChange={(open) => setState((current) => ({ ...current, open }))}
      />
    </ContactCenterContext.Provider>
  );
}

/**
 * 联系客服的入口（见 {@link ContactCenterProvider}）。不在 Provider 里面时（工单对话框）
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
