import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useOptionalTheme } from "@/components/theme-provider";
import { EDITION } from "@/config/edition";
import { settingsApi } from "@/lib/api/settings";
import type { GlobalPage } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { CheckinDialog } from "../checkin/CheckinDialog";
import { requestCreateKey } from "../keys/createKeyIntent";
import { NoticeCenterDialog } from "../notices/NoticeCenterDialog";
import { useOpenStudio } from "../studio/useOpenStudio";
import { useContactSupport } from "../support/contact/ContactCenter";
import { useSupportCenter } from "../support/SupportCenter";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { AffiliateDialog } from "../wallet/AffiliateDialog";
import { requestCouponsView } from "../wallet/coupons/couponsIntent";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { requestRedeemFocus } from "../wallet/redeemIntent";
import type { HubAction, HubFeature } from "./hubTypes";

export type HubNavigate = (page: GlobalPage | "settings") => void;

type HubDialog = "checkin" | "affiliate" | "notices" | null;

export interface HubRunner {
  /** 打开一个入口 */
  run: (feature: HubFeature) => void;
  /** 入口打开的对话框（签到、邀请返利、公告）：挂在调用方的界面里 */
  dialogs: ReactNode;
}

/** 系统现在是不是深色（主题跟随系统时用） */
function systemPrefersDark(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)")?.matches === true
  );
}

/** 切换深浅主题（没有 ThemeProvider 时什么也不做） */
function useToggleTheme(): () => void {
  const themeCtx = useOptionalTheme();
  return useCallback(() => {
    if (!themeCtx) return;
    const dark =
      themeCtx.theme === "dark" ||
      (themeCtx.theme === "system" && systemPrefersDark());
    themeCtx.setTheme(dark ? "light" : "dark");
  }, [themeCtx]);
}

/** 退出或换账号时关掉上个账号开着的对话框 */
function useCloseOnOwnerChange(close: () => void) {
  const { signedIn, status } = useRelayAccount();
  const owner = signedIn ? (status?.user?.id ?? null) : null;
  const lastOwner = useRef<number | null>(owner);
  useEffect(() => {
    const previous = lastOwner.current;
    lastOwner.current = owner;
    if (!signedIn || (previous !== null && previous !== owner)) close();
  }, [signedIn, owner, close]);
  return owner;
}

/**
 * 打开入口：应用里的页面和对话框、控制台窗口、浏览器。全部功能页和快捷搜索各用一份，
 * 对话框（签到、邀请返利、公告）由它自己画（见 dialogs），其余用应用里共用的那一份
 * （充值、订单、工单、联系客服）。
 */
export function useHubRunner(onNavigate: HubNavigate): HubRunner {
  const { t } = useTranslation();
  const { signedIn, openLogin } = useRelayAccount();
  const payment = usePaymentCenter();
  const support = useSupportCenter();
  const contact = useContactSupport();
  const studio = useOpenStudio();
  const openConsole = useOpenRelayConsole();
  const toggleTheme = useToggleTheme();
  const [dialog, setDialog] = useState<HubDialog>(null);
  const closeDialog = useCallback(() => setDialog(null), []);
  const owner = useCloseOnOwnerChange(closeDialog);

  const openShop = useCallback(() => {
    settingsApi.openExternal(EDITION.shopUrl).catch(() => {
      toast.error(t("luchikey.shop.openFailed", { url: EDITION.shopUrl }));
    });
  }, [t]);

  const runAction = useCallback(
    (action: HubAction) => {
      const actions: Record<HubAction, () => void> = {
        signIn: openLogin,
        topUp: payment.openTopUp,
        orders: payment.openOrders,
        redeem: () => {
          requestRedeemFocus();
          onNavigate("lkWallet");
        },
        coupons: () => {
          requestCouponsView();
          onNavigate("lkWallet");
        },
        checkin: () => setDialog("checkin"),
        newKey: () => {
          requestCreateKey();
          onNavigate("lkKeys");
        },
        affiliate: () => setDialog("affiliate"),
        tickets: () => support.openTickets(),
        contact: () => contact.open(),
        notices: () => setDialog("notices"),
        imageStudio: () => void studio.open("image"),
        chatStudio: () => void studio.open("chat"),
        toggleTheme,
      };
      actions[action]();
    },
    [openLogin, payment, onNavigate, support, contact, studio, toggleTheme],
  );

  const run = useCallback(
    (feature: HubFeature) => {
      // 要账号的入口没登录时先登录（入口本来不显示，账号刚好失效时才会走到这里）
      if (feature.access === "account" && !signedIn) {
        openLogin();
        return;
      }
      const { target } = feature;
      if (target.type === "page") onNavigate(target.page);
      else if (target.type === "action") runAction(target.action);
      else if (target.type === "console") void openConsole(target.page);
      else openShop();
    },
    [signedIn, openLogin, onNavigate, runAction, openConsole, openShop],
  );

  const setOpen = (name: Exclude<HubDialog, null>) => (open: boolean) =>
    setDialog(open ? name : null);

  const dialogs = (
    <>
      <CheckinDialog
        key={`checkin-${owner ?? "guest"}`}
        open={dialog === "checkin" && signedIn}
        onOpenChange={setOpen("checkin")}
      />
      <AffiliateDialog
        open={dialog === "affiliate" && signedIn}
        onOpenChange={setOpen("affiliate")}
      />
      <NoticeCenterDialog
        open={dialog === "notices" && signedIn}
        onOpenChange={setOpen("notices")}
      />
    </>
  );

  return { run, dialogs };
}
