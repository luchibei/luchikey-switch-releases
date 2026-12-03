import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useGatewaySettings } from "../../account/queries";
import { ContactSupportDialog } from "./ContactSupportDialog";
import type { ContactContext } from "./contactTypes";

export interface ContactCenter {
  /** 打开「联系客服」；带上下文时对话框顶部写明遇到的问题 */
  open: (context?: ContactContext) => void;
  /** 站长配置了联系渠道或联系方式（没有时对话框里只有工单、文档这些办法） */
  hasChannels: boolean;
}

const ContactCenterContext = createContext<ContactCenter | null>(null);

/** 外面没有 Provider 时（单独渲染的测试）：什么也不做 */
const NO_CONTACT_CENTER: ContactCenter = {
  open: () => undefined,
  hasChannels: false,
};

/**
 * 「联系客服」对话框只放一份：账号菜单、全部功能、登录失败、充值失败……都开同一个。
 * 公开设置不用登录也能读，所以没登录（登录不上）时也能联系客服。
 * 挂在 `RelayAccountProvider` 里面、`SupportCenterProvider` 外面（main.tsx）。
 */
export function ContactCenterProvider({ children }: { children: ReactNode }) {
  const settings = useGatewaySettings().data;
  const hasChannels = Boolean(
    settings &&
      (settings.contactChannels.length > 0 || settings.contactInfo !== ""),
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

/** 联系客服的入口（见 {@link ContactCenterProvider}） */
export function useContactSupport(): ContactCenter {
  return useContext(ContactCenterContext) ?? NO_CONTACT_CENTER;
}
