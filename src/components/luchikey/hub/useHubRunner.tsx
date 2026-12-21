import {
  Suspense,
  lazy,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Activity } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DialogHeading, NARROW_DIALOG_CLASS } from "@/components/luchikey/kit";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  EDITION,
  mapEditionUrlForHost,
  type RelayAppId,
} from "@/config/edition";
import { providersApi } from "@/lib/api";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import { settingsApi } from "@/lib/api/settings";
import {
  codexImageGenerationInfo,
  relayProviderKey,
} from "@/lib/luchikey/keyTools";
import {
  findRelayProvider,
  isCodexRelayImageEnabled,
  relayModeOf,
} from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import type { GlobalPage } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { relayQueryKeys } from "../account/queries";
import { requestAccountSection } from "../accountPage/accountSections";
import { requestCreateKey } from "../keys/createKeyIntent";
import { NoticeCenterDialog } from "../notices/NoticeCenterDialog";
import {
  requestPriceView,
  type PriceIntentPayload,
} from "../prices/priceIntent";
import { useOpenStudio } from "../studio/useOpenStudio";
import { useContactSupport } from "../support/contact/ContactCenter";
import { useSupportCenter } from "../support/SupportCenter";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import {
  useRelaySwitch,
  useToggleCodexImageGeneration,
} from "../useRelayActions";
import { requestCouponsView } from "../wallet/coupons/couponsIntent";
import { openShop as openShopExternal } from "../wallet/openShop";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { requestRedeemFocus } from "../wallet/redeemIntent";
import type { HubAction, HubFeature } from "./hubTypes";

const CheckinDialog = lazy(() =>
  import("../checkin/CheckinDialog").then((m) => ({
    default: m.CheckinDialog,
  })),
);
const AffiliateDialog = lazy(() =>
  import("../wallet/AffiliateDialog").then((m) => ({
    default: m.AffiliateDialog,
  })),
);
const BillingLedgerDialog = lazy(() =>
  import("../wallet/BillingLedgerDialog").then((m) => ({
    default: m.BillingLedgerDialog,
  })),
);
const NetworkSelfCheckPanel = lazy(() =>
  import("../NetworkSelfCheckPanel").then((m) => ({
    default: m.NetworkSelfCheckPanel,
  })),
);

export type HubNavigate = (page: GlobalPage | "settings") => void;

type HubDialog =
  | "checkin"
  | "affiliate"
  | "notices"
  | "billingLedger"
  | "networkSelfCheck"
  | "signOut"
  | null;

export interface HubRunner {
  /** 打开一个入口 */
  run: (feature: HubFeature) => void;
  /** 入口打开的对话框（签到、邀请返利、公告、网络自检、退出确认）：挂在调用方的界面里 */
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
 * 对话框（签到、邀请返利、公告、网络自检、退出确认）由它自己画（见 dialogs），其余用应用里共用的那一份
 * （充值、订单、工单、联系客服）。
 */
export function useHubRunner(
  onNavigate: HubNavigate,
  onSelectApp?: (app: RelayAppId) => void,
): HubRunner {
  const { t, i18n } = useTranslation();
  const { signedIn, status, openLogin, signOut } = useRelayAccount();
  const relayOrigin = status?.effectiveOrigin ?? status?.host;
  const payment = usePaymentCenter();
  const support = useSupportCenter();
  const contact = useContactSupport();
  const studio = useOpenStudio();
  const openConsole = useOpenRelayConsole();
  const switchRelay = useRelaySwitch();
  const toggleCodexImageAction = useToggleCodexImageGeneration();
  const queryClient = useContext(QueryClientContext);
  const [dialog, setDialog] = useState<HubDialog>(null);
  const [openedDialogs, setOpenedDialogs] = useState<
    Partial<Record<Exclude<HubDialog, null>, true>>
  >({});
  if (dialog && !openedDialogs[dialog]) {
    setOpenedDialogs((prev) => ({ ...prev, [dialog]: true }));
  }
  const [signingOut, setSigningOut] = useState(false);
  const closeAccountDialog = useCallback(() => {
    setDialog((current) => (current === "networkSelfCheck" ? current : null));
  }, []);
  const owner = useCloseOnOwnerChange(closeAccountDialog);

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
        await switchRelay(appId, target);
      } catch (error) {
        toast.error(
          t("luchikey.switch.failed", {
            app: APP_DISPLAY_NAME[appId],
            error: extractErrorMessage(error) || t("common.unknown"),
          }),
          { duration: 8000, closeButton: true },
        );
      }
    },
    [switchRelay, t],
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
      if (nextEnabled && target && signedIn && queryClient) {
        const keyValue = relayProviderKey("codex", target.settingsConfig);
        const keys = queryClient.getQueryData<RelayApiKey[]>(
          relayQueryKeys.keys,
        );
        const groups = queryClient.getQueryData<RelayGroup[]>(
          relayQueryKeys.groups,
        );
        const matchedKey =
          keyValue && keys
            ? keys.find((item) => item.key === keyValue)
            : undefined;
        if (matchedKey && groups) {
          const publicSettings = queryClient.getQueryData<GatewaySettings>(
            relayQueryKeys.publicSettings,
          );
          const imageInfo = codexImageGenerationInfo(
            matchedKey,
            groups,
            publicSettings
              ? {
                  enabled: publicSettings.codexImageFallbackEnabled,
                  groupName: publicSettings.codexImageFallbackGroupName,
                  price: publicSettings.codexImageFallbackPrice,
                }
              : undefined,
          );
          if (imageInfo.allowed === false) {
            toast.info(
              t("luchikey.tools.codexImageSwitchKeyHint", {
                defaultValue:
                  "当前 Key 所在分组不支持生图，请更换支持生图的 Key。",
              }),
            );
            onNavigate("lkHome");
            return;
          }
        }
      }
      await toggleCodexImageAction(nextEnabled, {
        inactive: mode !== "relay",
      });
    } catch (error) {
      toast.error(
        t("luchikey.tools.codexImageToggleFailed", {
          error: extractErrorMessage(error) || t("common.unknown"),
        }),
        { duration: 8000, closeButton: true },
      );
    }
  }, [onNavigate, queryClient, signedIn, t, toggleCodexImageAction]);

  const handleSignOutConfirm = useCallback(async () => {
    if (!signOut || signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
      toast.success(t("luchikey.nav.signedOut"));
      setDialog(null);
    } catch (error) {
      toast.error(relayErrorMessage(t, error));
    } finally {
      setSigningOut(false);
    }
  }, [signOut, signingOut, t]);

  const runAction = useCallback(
    (action: HubAction) => {
      const openStudio = (target: "image" | "chat") => {
        if (signedIn) {
          void studio.open(target);
        } else {
          void (studio.openPlain ?? studio.open)(target);
        }
      };
      const actions: Record<HubAction, () => void> = {
        signIn: openLogin,
        signOut: () => setDialog("signOut"),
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
        imageStudio: () => openStudio("image"),
        chatStudio: () => openStudio("chat"),
        switchMirror: () => onNavigate("settings"),
        networkSelfCheck: () => setDialog("networkSelfCheck"),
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
      signedIn,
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
        if (target.priceSection) {
          requestPriceView({
            section: target.priceSection,
          } as PriceIntentPayload);
        }
        onNavigate(target.page);
      } else if (target.type === "app") {
        if (onSelectApp) onSelectApp(target.app);
        else onNavigate("lkHome");
      } else if (target.type === "action") runAction(target.action);
      else if (target.type === "console") void openConsole(target.page);
      else if (target.url === "videoTutorial") openVideoTutorial();
      else openShop();
    },
    [
      signedIn,
      openLogin,
      onNavigate,
      onSelectApp,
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
      {(dialog === "checkin" || openedDialogs.checkin) && (
        <Suspense fallback={null}>
          <CheckinDialog
            key={`checkin-${owner ?? "guest"}`}
            open={dialog === "checkin" && signedIn}
            onOpenChange={setOpen("checkin")}
          />
        </Suspense>
      )}
      {(dialog === "affiliate" || openedDialogs.affiliate) && (
        <Suspense fallback={null}>
          <AffiliateDialog
            open={dialog === "affiliate" && signedIn}
            onOpenChange={setOpen("affiliate")}
          />
        </Suspense>
      )}
      <NoticeCenterDialog
        open={dialog === "notices" && signedIn}
        onOpenChange={setOpen("notices")}
      />
      {(dialog === "billingLedger" || openedDialogs.billingLedger) && (
        <Suspense fallback={null}>
          <BillingLedgerDialog
            open={dialog === "billingLedger" && signedIn}
            onOpenChange={setOpen("billingLedger")}
          />
        </Suspense>
      )}
      {(dialog === "networkSelfCheck" || openedDialogs.networkSelfCheck) && (
        <Dialog
          open={dialog === "networkSelfCheck"}
          onOpenChange={setOpen("networkSelfCheck")}
        >
          <DialogContent
            className={NARROW_DIALOG_CLASS}
            data-testid="lk-hub-network-self-check-dialog"
          >
            <DialogHeading
              icon={Activity}
              tone="green"
              title={t("luchikey.networkSelfCheck.title", {
                defaultValue: "网络与代理自检",
              })}
              description={t("luchikey.networkSelfCheck.description", {
                defaultValue:
                  "检测 LuchiKey 多域连通性、本地代理端口、系统代理与 WebSocket 状态。",
              })}
            />
            <div className="max-h-[70vh] overflow-y-auto px-2 pb-4">
              <Suspense fallback={null}>
                <NetworkSelfCheckPanel variant="inline" hideHeader />
              </Suspense>
            </div>
          </DialogContent>
        </Dialog>
      )}
      <ConfirmDialog
        isOpen={dialog === "signOut" && signedIn}
        title={t("luchikey.nav.signOutTitle")}
        message={t("luchikey.nav.signOutMessage")}
        confirmText={t("luchikey.nav.signOut")}
        variant="info"
        pending={signingOut}
        onConfirm={() => void handleSignOutConfirm()}
        onCancel={() => {
          if (!signingOut) setDialog(null);
        }}
      />
    </>
  );

  return { run, dialogs };
}
