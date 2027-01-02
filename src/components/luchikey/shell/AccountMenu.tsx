import { useCallback, useContext, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import {
  Activity,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  FileText,
  Globe,
  Headset,
  Languages,
  LifeBuoy,
  LogIn,
  LogOut,
  Palette,
  ReceiptText,
  UserRoundCog,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { RoundBadge, useCopyFeedback } from "@/components/luchikey/kit";
import { useOptionalTheme } from "@/components/theme-provider";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LANGUAGES } from "@/i18n/languages";
import type { Profile } from "@/lib/api/relayProfile";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { relayQueryKeys } from "../account/queries";
import {
  useRelayAccount,
  useRelayAccountActions,
} from "../account/RelayAccountProvider";
import { useTicketSummary } from "../account/supportQueries";
import { initialOf, isInlineImage } from "../accountPage/profile/avatar";
import { useContactSupport } from "../support/contact/ContactCenter";
import { useSupportCenter } from "../support/SupportCenter";
import { openDesktopGuide } from "../guide";
import { openInvoicesPage } from "../invoices/invoiceIntent";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { AppearanceRadioItems } from "./AppearanceMenu";
import { LanguageRadioItems } from "./LanguageMenu";
import {
  MirrorOriginMenuItems,
  useMirrorOriginSwitch,
} from "./MirrorOriginMenu";
import { useQuickLanguage } from "./useQuickLanguage";

/** 标题条上的白色小胶囊（账号、登录） */
const CHIP_CLASS =
  "lk-shadow-chip inline-flex h-9 shrink-0 items-center rounded-full bg-[var(--lk-raised)] text-[13px] text-[var(--lk-ink-1)] hover:bg-[var(--lk-raised-hover)] motion-safe:transition-colors";

/** 被动读取已缓存资料里的内嵌头像，不主动发请求、也不依赖 Provider 存在与否 */
function useCachedAvatarUrl(): string | null {
  const queryClient = useContext(QueryClientContext);
  const subscribe = useCallback(
    (listener: () => void) =>
      queryClient ? queryClient.getQueryCache().subscribe(listener) : () => {},
    [queryClient],
  );
  const getSnapshot = useCallback(
    () =>
      queryClient?.getQueryData<Profile>(relayQueryKeys.profile)?.avatarUrl ??
      null,
    [queryClient],
  );
  const raw = useSyncExternalStore(subscribe, getSnapshot, () => null);
  return isInlineImage(raw) ? raw : null;
}

interface AccountMenuProps {
  /** 打开「账号与安全」页（不给时菜单里没有这一项） */
  onOpenAccount?: () => void;
  /** 打开「自助开票」页（未给时通过应用内路由跳转到 `lkInvoices`） */
  onOpenInvoices?: () => void;
  /** 打开「服务状态」页 */
  onOpenStatus?: () => void;
}

/**
 * 标题条右边的账号：没登录是「登录」；登录了是头像 + 邮箱的胶囊，点开菜单里是用户 ID（点了复制）、
 * 账号与安全、我的订单、自助开票；我的工单、联系客服、服务状态；和退出登录（退出前确认：
 * 已配置给工具的 Key 不受影响）。
 */
export function AccountMenu({
  onOpenAccount,
  onOpenInvoices,
  onOpenStatus,
}: AccountMenuProps = {}) {
  const { t } = useTranslation();
  const { signedIn, status, openLogin } = useRelayAccount();

  if (!signedIn) {
    return (
      <button
        type="button"
        onClick={openLogin}
        className={cn(CHIP_CLASS, "gap-2 pe-3.5 ps-1 font-bold")}
      >
        <RoundBadge tone="blue" size={28} icon={LogIn} />
        {t("luchikey.nav.signIn")}
      </button>
    );
  }
  return (
    <AccountPill
      email={status?.user?.email ?? ""}
      userId={status?.user?.id}
      onOpenAccount={onOpenAccount}
      onOpenInvoices={onOpenInvoices}
      onOpenStatus={onOpenStatus}
    />
  );
}

function ticketBadgeText(count: number): string {
  return count > 99 ? "99+" : String(count);
}

function AccountPill({
  email,
  userId,
  onOpenAccount,
  onOpenInvoices,
  onOpenStatus,
}: AccountMenuProps & { email: string; userId?: number }) {
  const { t } = useTranslation();
  const { signOut } = useRelayAccountActions();
  const {
    language,
    changing: changingLanguage,
    change: changeLanguage,
  } = useQuickLanguage();
  const themeCtx = useOptionalTheme();
  const mirror = useMirrorOriginSwitch(true);
  const currentLangEntry =
    LANGUAGES.find((item) => item.id === language) ?? LANGUAGES[0];
  const support = useSupportCenter();
  const contact = useContactSupport();
  const { openOrders } = usePaymentCenter();
  const ticketUnread = useTicketSummary({ poll: true }).data?.unreadCount ?? 0;
  const visibleTicketUnread = support.enabled ? ticketUnread : 0;
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
  const avatarUrl = useCachedAvatarUrl();
  const showAvatar = avatarUrl !== null && avatarUrl !== failedAvatar;
  const signedInLabel = t("luchikey.nav.signedInAs", { email });
  const accountLabel =
    visibleTicketUnread > 0
      ? t("luchikey.shell.accountWithTickets", {
          email,
          n: visibleTicketUnread,
        })
      : signedInLabel;

  const handleSignOut = async () => {
    setPending(true);
    try {
      await signOut();
      toast.success(t("luchikey.nav.signedOut"));
      setConfirming(false);
    } catch (error) {
      toast.error(relayErrorMessage(t, error));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={accountLabel}
            className={cn(
              CHIP_CLASS,
              "min-w-0 max-w-full shrink gap-1 pe-2 ps-1 min-[840px]:gap-2 min-[840px]:pe-2.5",
            )}
          >
            <span className="relative inline-flex shrink-0">
              {showAvatar ? (
                <img
                  src={avatarUrl}
                  alt=""
                  draggable={false}
                  onError={() => setFailedAvatar(avatarUrl)}
                  className="h-7 w-7 shrink-0 rounded-full object-cover"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className="lk-avatar flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[13px] font-extrabold"
                >
                  {initialOf(email)}
                </span>
              )}
              {visibleTicketUnread > 0 && (
                <span
                  aria-hidden="true"
                  data-testid="lk-account-ticket-badge"
                  className="lk-num pointer-events-none absolute -end-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full border-2 border-[color:var(--lk-raised)] bg-[var(--lk-danger)] px-[3px] text-[10px] font-extrabold leading-none text-[var(--lk-page)]"
                >
                  {ticketBadgeText(visibleTicketUnread)}
                </span>
              )}
            </span>
            <span
              title={email}
              className="hidden min-w-0 max-w-[clamp(96px,22vw,220px)] truncate font-semibold min-[840px]:inline"
            >
              {email}
            </span>
            <ChevronDown
              aria-hidden="true"
              className="lk-icon h-3.5 w-3.5 shrink-0 text-[var(--lk-ink-3)]"
            />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[240px]">
          <DropdownMenuLabel
            title={signedInLabel}
            className="truncate font-normal text-fg-2"
          >
            {signedInLabel}
          </DropdownMenuLabel>
          {userId !== undefined && <UserIdItem userId={userId} />}
          <DropdownMenuSeparator />
          {onOpenAccount && (
            <DropdownMenuItem onSelect={onOpenAccount}>
              <UserRoundCog className="me-2 h-4 w-4" aria-hidden />
              {t("luchikey.nav.accountSecurity")}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => openOrders()}>
            <ReceiptText className="me-2 h-4 w-4" aria-hidden />
            {t("luchikey.hub.menu.orders")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              if (onOpenInvoices) {
                onOpenInvoices();
              } else {
                openInvoicesPage();
              }
            }}
          >
            <FileText className="me-2 h-4 w-4" aria-hidden />
            {t("luchikey.invoices.title")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {/* 网关开了工单才有：客服回了的显示数字 */}
          {support.enabled && (
            <DropdownMenuItem onSelect={() => support.openTickets()}>
              <LifeBuoy className="me-2 h-4 w-4" aria-hidden />
              <span className="flex-1">{t("luchikey.nav.tickets")}</span>
              {ticketUnread > 0 && (
                <span
                  aria-label={t("luchikey.nav.ticketsUnread", {
                    n: ticketUnread,
                  })}
                  className="lk-num ms-3 rounded-full bg-[var(--lk-danger-bg)] px-1.5 text-[11px] font-bold leading-[18px] text-[var(--lk-danger-fg)]"
                >
                  {ticketBadgeText(ticketUnread)}
                </span>
              )}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => openDesktopGuide()}>
            <BookOpen className="me-2 h-4 w-4" aria-hidden />
            {t("luchikey.hub.menu.desktopGuide")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => contact.open()}>
            <Headset className="me-2 h-4 w-4" aria-hidden />
            {t("luchikey.hub.menu.contact")}
          </DropdownMenuItem>
          {onOpenStatus && (
            <DropdownMenuItem onSelect={onOpenStatus}>
              <Activity className="me-2 h-4 w-4" aria-hidden />
              {t("luchikey.status.title")}
            </DropdownMenuItem>
          )}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              data-testid="lk-account-mirror-submenu"
              className="min-[980px]:hidden"
            >
              <Globe className="me-2 h-4 w-4" aria-hidden />
              <span className="flex-1 truncate">
                {mirror.mirrorDomain?.display ??
                  t("luchikey.shell.mirrorMenuLabel")}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-[220px]">
              <MirrorOriginMenuItems
                availableOrigins={mirror.availableOrigins}
                preferredOrigin={mirror.preferredOrigin}
                effectiveOrigin={mirror.effectiveOrigin}
                switching={mirror.switching}
                onSelect={(target) => void mirror.selectMirror(target)}
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              data-testid="lk-account-language-submenu"
              className="min-[1080px]:hidden"
            >
              <Languages className="me-2 h-4 w-4" aria-hidden />
              <span className="flex-1">{t(currentLangEntry.labelKey)}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <LanguageRadioItems
                language={language}
                changing={changingLanguage}
                onChange={(next) => void changeLanguage(next)}
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {themeCtx && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger
                data-testid="lk-account-appearance-submenu"
                className="min-[1080px]:hidden"
              >
                <Palette className="me-2 h-4 w-4" aria-hidden />
                <span className="flex-1">{t("luchikey.nav.appearance")}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <AppearanceRadioItems
                  theme={themeCtx.theme}
                  onChange={(next) => themeCtx.setTheme(next)}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setConfirming(true)}>
            <LogOut className="me-2 h-4 w-4" aria-hidden />
            {t("luchikey.nav.signOut")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        isOpen={confirming}
        title={t("luchikey.nav.signOutTitle")}
        message={t("luchikey.nav.signOutMessage")}
        confirmText={t("luchikey.nav.signOut")}
        variant="info"
        pending={pending}
        onConfirm={handleSignOut}
        onCancel={() => {
          if (!pending) setConfirming(false);
        }}
      />
    </>
  );
}

/** 菜单里的用户 ID：联系客服时常被问到，点一下复制（菜单不关，打勾表示复制好了） */
function UserIdItem({ userId }: { userId: number }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const id = String(userId);
  return (
    <DropdownMenuItem
      aria-label={t("luchikey.hub.menu.copyUserId", { id })}
      onSelect={(event) => {
        event.preventDefault();
        void copy(id, {
          successMessage: t("luchikey.hub.menu.userIdCopied"),
          errorMessage: t("luchikey.hub.menu.copyFailed", { id }),
        });
      }}
      className="text-fg-2"
    >
      <span className="lk-num flex-1">
        {t("luchikey.hub.menu.userId", { id })}
      </span>
      {copied ? (
        <Check className="ms-3 h-4 w-4 text-success" aria-hidden />
      ) : (
        <Copy className="ms-3 h-4 w-4" aria-hidden />
      )}
    </DropdownMenuItem>
  );
}
