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
import { Activity, Check, Globe } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  DialogActions,
  DialogHeading,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { useOptionalTheme } from "@/components/theme-provider";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  EDITION,
  mapEditionUrlForHost,
  type RelayAppId,
} from "@/config/edition";
import { providersApi, type AppId } from "@/lib/api";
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
import type { GlobalPage, SettingsSection } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { relayQueryKeys } from "../account/queries";
import { requestAccountSection } from "../accountPage/accountSections";
import { openDesktopGuide } from "../guide";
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
import { formatMirrorDomain } from "../home/toolQuickActions";
import { useMirrorOriginSwitch } from "../shell/MirrorOriginMenu";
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
  | "mirrorPicker"
  | "signOut"
  | null;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function scrollSubscriptionsSectionIntoView() {
  let attempts = 0;
  const tryScroll = () => {
    const target = document.querySelector<HTMLElement>(
      '[data-testid="lk-subscriptions-section"]',
    );
    if (target) {
      target.scrollIntoView?.({
        block: "start",
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
      return;
    }
    attempts += 1;
    if (attempts < 12) {
      window.requestAnimationFrame(tryScroll);
    }
  };
  window.requestAnimationFrame(tryScroll);
}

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
  onSelectApp?: (app: AppId) => void,
  onSelectSettingsSection?: (section: SettingsSection) => void,
  onOpenSettingsSection?: (section: SettingsSection) => void,
): HubRunner {
  const { t, i18n } = useTranslation();
  const { signedIn, status, openLogin, signOut } = useRelayAccount();
  const relayOrigin = status?.effectiveOrigin ?? status?.host;
  const themeCtx = useOptionalTheme();
  const mirror = useMirrorOriginSwitch(true);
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
    setDialog((current) =>
      current === "networkSelfCheck" || current === "mirrorPicker"
        ? current
        : null,
    );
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

  const openSettingsTarget = useCallback(
    (section: SettingsSection) => {
      if (onOpenSettingsSection) {
        onOpenSettingsSection(section);
        return;
      }
      onSelectSettingsSection?.(section);
      onNavigate("settings");
    },
    [onNavigate, onOpenSettingsSection, onSelectSettingsSection],
  );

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
        subscriptions: () => {
          onNavigate("lkWallet");
          scrollSubscriptionsSectionIntoView();
        },
        checkin: () => setDialog("checkin"),
        newKey: () => {
          requestCreateKey();
          onNavigate("lkKeys");
        },
        affiliate: () => setDialog("affiliate"),
        tickets: () => support.openTickets(),
        contact: () => contact.open(),
        desktopGuide: () => openDesktopGuide(),
        notices: () => setDialog("notices"),
        imageStudio: () => openStudio("image"),
        chatStudio: () => openStudio("chat"),
        switchMirror: () => setDialog("mirrorPicker"),
        toggleTheme: () => {
          if (!themeCtx) return;
          const next =
            themeCtx.theme === "system"
              ? "light"
              : themeCtx.theme === "light"
                ? "dark"
                : "system";
          themeCtx.setTheme(next);
        },
        switchLanguage: () => {
          openSettingsTarget("general");
        },
        networkSelfCheck: () => setDialog("networkSelfCheck"),
        switchClaudeDesktopMode: () => void toggleToolMode("claude-desktop"),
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
      openSettingsTarget,
      support,
      contact,
      studio,
      themeCtx,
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
        if (target.settingsSection) {
          openSettingsTarget(target.settingsSection);
          return;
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
      openSettingsTarget,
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
            <div className="min-h-0 flex-auto max-h-[70vh] overflow-y-auto px-2 pb-4">
              <Suspense
                fallback={
                  <div
                    aria-hidden="true"
                    data-testid="lk-hub-network-self-check-skeleton"
                    className="flex flex-col gap-3 px-5 py-3"
                  >
                    <div className="h-10 rounded-[14px] bg-[var(--lk-fill)] motion-safe:animate-pulse" />
                    <div className="h-24 rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse" />
                    <div className="h-20 rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse" />
                  </div>
                }
              >
                <NetworkSelfCheckPanel variant="inline" hideHeader />
              </Suspense>
            </div>
            <DialogActions>
              <PillButton variant="muted" onClick={() => setDialog(null)}>
                {t("common.close")}
              </PillButton>
            </DialogActions>
          </DialogContent>
        </Dialog>
      )}
      {(dialog === "mirrorPicker" || openedDialogs.mirrorPicker) && (
        <Dialog
          open={dialog === "mirrorPicker"}
          onOpenChange={setOpen("mirrorPicker")}
        >
          <DialogContent
            className={NARROW_DIALOG_CLASS}
            data-testid="lk-hub-mirror-picker-dialog"
          >
            <DialogHeading
              icon={Globe}
              tone="cyan"
              title={t("luchikey.hub.palette.mirrorPickerTitle", {
                defaultValue: "切换镜像线路",
              })}
              description={t("luchikey.hub.f.switchMirror.hint")}
            />
            <div className="flex min-h-0 flex-auto flex-col gap-1 overflow-y-auto px-4 pb-4">
              <button
                type="button"
                disabled={mirror.switching}
                onClick={() => {
                  setDialog(null);
                  void mirror.selectMirror(null);
                }}
                className="flex items-center justify-between gap-2 rounded-[12px] px-3 py-2 text-left text-[13px] font-medium text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill-hover)] disabled:opacity-50"
              >
                <span>{t("luchikey.shell.mirrorAutoOption")}</span>
                {!mirror.preferredOrigin && (
                  <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
              </button>
              {mirror.availableOrigins.map((origin) => {
                const parsed = formatMirrorDomain(origin);
                const selected = mirror.preferredOrigin === origin;
                return (
                  <button
                    key={origin}
                    type="button"
                    disabled={mirror.switching}
                    onClick={() => {
                      setDialog(null);
                      void mirror.selectMirror(origin);
                    }}
                    className="flex items-center justify-between gap-2 rounded-[12px] px-3 py-2 text-left hover:bg-[var(--lk-fill-hover)] disabled:opacity-50"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-[13px] font-semibold text-[var(--lk-ink-1)]">
                        {parsed?.display ?? origin}
                      </span>
                      <span className="truncate font-mono text-badge text-[var(--lk-ink-3)]">
                        {parsed?.full ?? origin}
                      </span>
                    </span>
                    {selected && (
                      <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
            <DialogActions>
              <PillButton variant="muted" onClick={() => setDialog(null)}>
                {t("common.close")}
              </PillButton>
            </DialogActions>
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
        onConfirm={handleSignOutConfirm}
        onCancel={() => {
          if (!signingOut) setDialog(null);
        }}
      />
    </>
  );

  return { run, dialogs };
}
