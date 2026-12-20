import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  EDITION,
  mapEditionUrlForHost,
  type RelayAppId,
} from "@/config/edition";
import { providersApi } from "@/lib/api";
import { settingsApi } from "@/lib/api/settings";
import {
  findRelayProvider,
  isCodexRelayImageEnabled,
  relayModeOf,
  setCodexRelayImageEnabled,
  switchRelayMode,
} from "@/lib/luchikey/relay";
import type { GlobalPage } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { requestAccountSection } from "../accountPage/accountSections";
import { CheckinDialog } from "../checkin/CheckinDialog";
import { requestCreateKey } from "../keys/createKeyIntent";
import { NoticeCenterDialog } from "../notices/NoticeCenterDialog";
import { useOpenStudio } from "../studio/useOpenStudio";
import { useContactSupport } from "../support/contact/ContactCenter";
import { useSupportCenter } from "../support/SupportCenter";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { AffiliateDialog } from "../wallet/AffiliateDialog";
import { BillingLedgerDialog } from "../wallet/BillingLedgerDialog";
import { requestCouponsView } from "../wallet/coupons/couponsIntent";
import { openShop as openShopExternal } from "../wallet/openShop";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { requestRedeemFocus } from "../wallet/redeemIntent";
import type { HubAction, HubFeature } from "./hubTypes";

export type HubNavigate = (page: GlobalPage | "settings") => void;

type HubDialog = "checkin" | "affiliate" | "notices" | "billingLedger" | null;

export interface HubRunner {
  /** 打开一个入口 */
  run: (feature: HubFeature) => void;
  /** 入口打开的对话框（签到、邀请返利、公告）：挂在调用方的界面里 */
  dialogs: ReactNode;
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
  const { t, i18n } = useTranslation();
  const { signedIn, status, openLogin } = useRelayAccount();
  const relayOrigin = status?.effectiveOrigin ?? status?.host;
  const payment = usePaymentCenter();
  const support = useSupportCenter();
  const contact = useContactSupport();
  const studio = useOpenStudio();
  const openConsole = useOpenRelayConsole();
  const queryClient = useContext(QueryClientContext);
  const [dialog, setDialog] = useState<HubDialog>(null);
  const closeDialog = useCallback(() => setDialog(null), []);
  const owner = useCloseOnOwnerChange(closeDialog);

  const openShop = useCallback(() => {
    openShopExternal(t, i18n.language, relayOrigin);
  }, [t, i18n.language, relayOrigin]);

  const openVideoTutorial = useCallback(() => {
    const url = mapEditionUrlForHost(EDITION.videoTutorialUrl, relayOrigin);
    settingsApi.openExternal(url).catch(() => {
      toast.error(t("luchikey.hub.videoOpenFailed", { url }));
    });
  }, [t, relayOrigin]);

  const toggleToolMode = useCallback(
    async (appId: RelayAppId) => {
      try {
        const [providers, current] = await Promise.all([
          providersApi.getAll(appId),
          providersApi.getCurrent(appId),
        ]);
        const currentMode = relayModeOf(appId, providers, current);
        const target = currentMode === "relay" ? "official" : "relay";
        const result = await switchRelayMode(appId, target);
        if (queryClient) {
          await queryClient.invalidateQueries({
            queryKey: ["providers", appId],
          });
        }
        await providersApi.updateTrayMenu().catch(() => {});
        const apps = APP_DISPLAY_NAME[appId];
        if (!result.ok) {
          if (result.error === "relay_not_configured") {
            toast.info(t("luchikey.switch.noRelay"));
          } else {
            toast.error(
              t("luchikey.switch.failed", {
                app: apps,
                error: result.error ?? t("common.unknown"),
              }),
            );
          }
        } else if (!result.unchanged) {
          toast.success(
            target === "relay"
              ? t("luchikey.switch.toRelay", { apps })
              : t("luchikey.switch.toOfficial", { apps }),
            { description: t("luchikey.switch.restartHint"), duration: 6000 },
          );
        }
      } catch {
        // 切换失败忽略
      }
    },
    [queryClient, t],
  );

  const runToggleCodexImage = useCallback(async () => {
    try {
      const [providers, current] = await Promise.all([
        providersApi.getAll("codex"),
        providersApi.getCurrent("codex"),
      ]);
      const mode = relayModeOf("codex", providers, current);
      const target =
        mode === "relay" && current
          ? providers[current]
          : findRelayProvider("codex", providers);
      const nextEnabled = !isCodexRelayImageEnabled(target);
      const result = await setCodexRelayImageEnabled(nextEnabled);
      if (queryClient) {
        await queryClient.invalidateQueries({
          queryKey: ["providers", "codex"],
        });
      }
      await providersApi.updateTrayMenu().catch(() => {});
      if (!result.ok) {
        if (result.error === "relay_not_configured") {
          toast.info(t("luchikey.switch.noRelay"));
        } else {
          toast.error(
            t("luchikey.tools.codexImageToggleFailed", {
              error: result.error ?? t("common.unknown"),
            }),
          );
        }
      } else if (!result.unchanged) {
        toast.success(
          nextEnabled
            ? t("luchikey.tools.codexImageEnabledToast")
            : t("luchikey.tools.codexImageDisabledToast"),
          {
            description:
              mode !== "relay"
                ? t("luchikey.tools.codexImageInactiveRestartHint")
                : t("luchikey.tools.codexImageRestartHint"),
          },
        );
      }
    } catch {
      // 切换失败忽略
    }
  }, [queryClient, t]);

  const runAction = useCallback(
    (action: HubAction) => {
      const actions: Record<HubAction, () => void> = {
        signIn: openLogin,
        topUp: payment.openTopUp,
        orders: payment.openOrders,
        billingLedger: () => setDialog("billingLedger"),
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
        switchClaudeMode: () => void toggleToolMode("claude"),
        switchCodexMode: () => void toggleToolMode("codex"),
        switchGeminiMode: () => void toggleToolMode("gemini"),
        toggleCodexImage: () => void runToggleCodexImage(),
        switchCodexModel: () => onNavigate("lkHome"),
        switchGeminiModel: () => onNavigate("lkHome"),
      };
      actions[action]();
    },
    [
      openLogin,
      payment,
      onNavigate,
      support,
      contact,
      studio,
      toggleToolMode,
      runToggleCodexImage,
    ],
  );

  const run = useCallback(
    (feature: HubFeature) => {
      // 要账号的入口没登录时先登录（入口本来不显示，账号刚好失效时才会走到这里）
      if (feature.access === "account" && !signedIn) {
        openLogin();
        return;
      }
      const { target } = feature;
      if (target.type === "page") {
        if (target.section) requestAccountSection(target.section);
        onNavigate(target.page);
      } else if (target.type === "action") runAction(target.action);
      else if (target.type === "console") void openConsole(target.page);
      else if (target.url === "videoTutorial") openVideoTutorial();
      else openShop();
    },
    [
      signedIn,
      openLogin,
      onNavigate,
      runAction,
      openConsole,
      openVideoTutorial,
      openShop,
    ],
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
      <BillingLedgerDialog
        open={dialog === "billingLedger" && signedIn}
        onOpenChange={setOpen("billingLedger")}
      />
    </>
  );

  return { run, dialogs };
}
