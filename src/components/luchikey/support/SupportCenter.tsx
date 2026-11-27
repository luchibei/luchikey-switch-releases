import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useTicketsEnabled } from "../account/supportQueries";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { focusReturnTarget } from "./focusReturn";
import type { TicketPrefill } from "./ticketDraft";
import { TicketsDialog } from "./TicketsDialog";

interface SupportCenter {
  /**
   * 打开「我的工单」。带 `prefill` 时直接进「提交工单」并把标题、内容（和分类）预先填好
   * （从失败的请求、订单过来时用）。
   */
  openTickets: (prefill?: TicketPrefill) => void;
  /** 网关开了工单（没开时各处不显示工单的入口） */
  enabled: boolean;
}

const SupportCenterContext = createContext<SupportCenter | null>(null);

/**
 * 工单对话框只放一份：钱包页、账号菜单、失败请求的详情、订单都开同一个。
 * 挂在 `RelayAccountProvider` 里面（main.tsx，和 `PaymentCenterProvider` 并排）。
 */
export function SupportCenterProvider({ children }: { children: ReactNode }) {
  const { signedIn } = useRelayAccount();
  const userId = useRelayAccount().status?.user?.id ?? null;
  const enabled = useTicketsEnabled();
  // 每次打开换一个 session：对话框整个重新挂载，预填的内容不会混进上一次没提交的草稿
  const [state, setState] = useState<{
    open: boolean;
    prefill: TicketPrefill | null;
    session: number;
  }>({ open: false, prefill: null, session: 0 });
  const currentOwner = signedIn ? userId : null;
  const lastOwnerRef = useRef<number | null>(currentOwner);
  // 打开工单时焦点在哪儿（钱包页的入口、账号菜单的按钮……）：关掉以后回到那里
  const returnFocus = useRef<HTMLElement | null>(null);
  const value = useMemo<SupportCenter>(
    () => ({
      openTickets: (prefill) => {
        returnFocus.current = focusReturnTarget(document.activeElement);
        setState((current) => ({
          open: true,
          prefill: prefill ?? null,
          session: current.session + 1,
        }));
      },
      enabled,
    }),
    [enabled],
  );
  // 退出、登录失效或切换账号：关掉并清掉上个账号的 prefill/session
  useEffect(() => {
    const prevOwner = lastOwnerRef.current;
    lastOwnerRef.current = currentOwner;
    const switchedAccount = prevOwner !== null && prevOwner !== currentOwner;
    if (signedIn && !switchedAccount) return;
    setState((current) =>
      current.open || current.prefill !== null
        ? { open: false, prefill: null, session: current.session + 1 }
        : current,
    );
  }, [signedIn, currentOwner]);
  // 对话框没有 DialogTrigger，Radix 关掉时不知道把焦点还给谁（落到 body，键盘用户得从头 Tab）：
  // 还给打开它的那个元素。它已经不在页面上了（比如是从随后关掉的对话框里打开的）就照默认
  const restoreFocus = useCallback((event: Event) => {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (!target?.isConnected) return;
    event.preventDefault();
    target.focus();
  }, []);
  return (
    <SupportCenterContext.Provider value={value}>
      {children}
      <TicketsDialog
        key={state.session}
        open={state.open && signedIn}
        prefill={state.prefill}
        onOpenChange={(open) => setState((current) => ({ ...current, open }))}
        onCloseAutoFocus={restoreFocus}
      />
    </SupportCenterContext.Provider>
  );
}

/**
 * 工单的入口。外面没有 `SupportCenterProvider` 时（单独渲染的测试）退回网页控制台的工单页。
 */
export function useSupportCenter(): SupportCenter {
  const center = useContext(SupportCenterContext);
  const openConsole = useOpenRelayConsole();
  const enabled = useTicketsEnabled();
  return (
    center ?? {
      openTickets: () => void openConsole("supportTickets"),
      enabled,
    }
  );
}
