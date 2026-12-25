import {
  useCallback,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ChartColumn,
  ChevronRight,
  CreditCard,
  Crown,
  FileText,
  LifeBuoy,
  ReceiptText,
  ScrollText,
  Tags,
  TicketPercent,
  Users,
} from "lucide-react";
import {
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import { formatUsd } from "@/lib/luchikey/format";
import {
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
  useRelaySignedIn,
} from "../account/queries";
import {
  useAffiliateEnabled,
  useTicketSummary,
} from "../account/supportQueries";
import { useSupportCenter } from "../support/SupportCenter";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { affiliateApi, type AffiliateDetail } from "@/lib/api/relayAffiliate";
import { AffiliateDialog } from "./AffiliateDialog";
import { BillingLedgerDialog } from "./BillingLedgerDialog";
import { openInvoicesPage } from "../invoices/invoiceIntent";
import { useCouponList } from "./coupons/couponQueries";
import { requestCouponsView } from "./coupons/couponsIntent";
import { useReturnFocus } from "./coupons/useReturnFocus";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { openShop } from "./openShop";
import { usePaymentCenter } from "./payment/PaymentCenter";
import { useTopUpState } from "./payment/useTopUpState";

/**
 * 一格最窄多宽：标准桌面白纸（~944px）下排 3 列，9 个入口恰好形成 3×3 均衡网格无孤卡；
 * 窄窗口自动排 2 列，min(100%, …) 防止撑出横向滚动。
 */
const LINK_TILE_MIN_WIDTH = 240;
const LINK_GRID_STYLE: CSSProperties = {
  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${LINK_TILE_MIN_WIDTH}px), 1fr))`,
};

/** 工单的新回复数最多写到 99+ */
const UNREAD_DISPLAY_MAX = 99;

/** 「订单与其他」里的一格 */
interface MoreLink {
  id:
    | "orders"
    | "invoices"
    | "billingLedger"
    | "coupons"
    | "usage"
    | "prices"
    | "affiliate"
    | "membership"
    | "catfk"
    | "tickets";
  label: string;
  icon: KitIcon;
  tone: BadgeTone;
  /** 在应用里打开（画 ›）；开到浏览器或控制台窗口的画 ↗ */
  native: boolean;
  open: () => void;
  /** 名字下面的一行小字 */
  hint?: string;
  /** 悬停时的说明 */
  title?: string;
  /** 右边的红色数字：几张工单有新回复 */
  unread?: number;
  /** 这一格的按钮（它打开的对话框关掉后把焦点还给它，见 useReturnFocus） */
  buttonRef?: RefObject<HTMLButtonElement>;
}

/**
 * 「订单与其他」：订单、优惠券（滚到本页「我的优惠券」）、使用记录、模型价格、邀请返利、工单在应用里打开（›）；会员代充是另一个系统的
 * 商店，在浏览器里打开（↗），下面提示买到的兑换码在上面的兑换码框里兑换。邀请返利、工单要
 * 网关开了才显示。一格一个，纸宽了自动多排几列。
 */
export function WalletMoreLinks({
  onOpenUsage,
  onOpenPrices,
  onOpenInvoices,
}: {
  /** 打开应用里的用量页；没给时退回网页控制台 */
  onOpenUsage?: () => void;
  /** 打开应用里的模型价格页 */
  onOpenPrices?: () => void;
  /** 打开应用里的自助开票页 */
  onOpenInvoices?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { status } = useRelayAccount();
  const openConsole = useOpenRelayConsole();
  const { openOrders } = usePaymentCenter();
  const support = useSupportCenter();
  const affiliateOn = useAffiliateEnabled();
  // 网关关了在线支付或余额直充：券（只能用在余额充值上）用不上，钱包页也不显示「我的优惠券」
  const couponsOn = useTopUpState() === "available";
  // 和下面「我的优惠券」的可用列表是同一个查询：不多发请求。设置读到之前先不问
  // （读到余额直充关着就不该问）
  const publicSettings = usePublicSettings();
  const settingsKnown = publicSettings.isSuccess;
  const catfkEnabled = publicSettings.data?.catfkEnabled === true;
  const usableCount =
    useCouponList("available", { enabled: couponsOn && settingsKnown }).data
      ?.pages[0]?.total ?? 0;
  // 开关关闭时低频探测一次（10 分钟 staleTime，不随切回窗口重复拉），避免普通用户反复打 /user/aff，
  // 同时冷启动未命中缓存时仍能露出剩余可转返利（aff_quota > 0）或代理商分销入口（is_agent）
  const signedIn = useRelaySignedIn();
  const residualAffiliate = useQuery({
    queryKey: relayQueryKeys.affiliate,
    queryFn: () => affiliateApi.detail(),
    enabled: signedIn && settingsKnown && !affiliateOn,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: retryTransient,
  });
  const subscribeAffiliate = useCallback(
    (listener: () => void) => queryClient.getQueryCache().subscribe(listener),
    [queryClient],
  );
  const getTransferable = useCallback(
    () =>
      queryClient.getQueryData<AffiliateDetail>(relayQueryKeys.affiliate)
        ?.available ?? 0,
    [queryClient],
  );
  const getCachedIsAgent = useCallback(
    () =>
      queryClient.getQueryData<AffiliateDetail>(relayQueryKeys.affiliate)
        ?.isAgent === true,
    [queryClient],
  );
  const cachedTransferable = useSyncExternalStore(
    subscribeAffiliate,
    getTransferable,
    () => 0,
  );
  const cachedIsAgent = useSyncExternalStore(
    subscribeAffiliate,
    getCachedIsAgent,
    () => false,
  );
  const transferable = residualAffiliate.data?.available ?? cachedTransferable;
  const hasTransferable = transferable > 0;
  const isAgent = residualAffiliate.data?.isAgent === true || cachedIsAgent;
  const ticketUnread = useTicketSummary().data?.unreadCount ?? 0;
  const [affiliateOpen, setAffiliateOpen] = useState(false);
  const affiliateButton = useReturnFocus(affiliateOpen);
  const [billingOpen, setBillingOpen] = useState(false);
  const billingButton = useReturnFocus(billingOpen);

  const candidates: ReadonlyArray<MoreLink | null> = [
    {
      id: "orders",
      label: t("luchikey.wallet.orders"),
      icon: ReceiptText,
      tone: "blue",
      native: true,
      open: openOrders,
    },
    {
      id: "invoices",
      label: t("luchikey.invoices.title", { defaultValue: "自助开票" }),
      icon: FileText,
      tone: "cyan",
      native: true,
      open: onOpenInvoices ?? (() => void openInvoicesPage()),
    },
    {
      id: "billingLedger",
      label: t("luchikey.billingLedger.tileLabel", {
        defaultValue: "账单明细",
      }),
      icon: ScrollText,
      tone: "navy",
      native: true,
      hint: t("luchikey.billingLedger.tileHint", {
        defaultValue: "余额变动与自动抵扣",
      }),
      open: () => setBillingOpen(true),
      buttonRef: billingButton,
    },
    couponsOn
      ? {
          id: "coupons",
          label: t("luchikey.coupons.title"),
          icon: TicketPercent,
          tone: "amber",
          native: true,
          hint:
            usableCount > 0
              ? t("luchikey.coupons.hintCount", { count: usableCount })
              : t("luchikey.coupons.hint"),
          open: requestCouponsView,
        }
      : null,
    {
      id: "usage",
      label: t("luchikey.wallet.usageRecords"),
      icon: ChartColumn,
      tone: "purple",
      native: Boolean(onOpenUsage),
      open: onOpenUsage ?? (() => void openConsole("usage")),
    },
    {
      id: "prices",
      label: t("luchikey.pricing.viewPrices"),
      icon: Tags,
      tone: "cyan",
      native: Boolean(onOpenPrices),
      open: onOpenPrices ?? (() => void openConsole("price")),
    },
    affiliateOn || hasTransferable || isAgent
      ? {
          id: "affiliate",
          label: t("luchikey.wallet.affiliate"),
          icon: Users,
          tone: "green",
          native: true,
          hint: hasTransferable
            ? t("luchikey.wallet.affiliateTransferable", {
                amount: formatUsd(transferable, i18n.language),
              })
            : isAgent
              ? t("luchikey.affiliate.tabAgent")
              : undefined,
          open: () => setAffiliateOpen(true),
          buttonRef: affiliateButton,
        }
      : null,
    {
      id: "membership",
      label: t("luchikey.wallet.membership"),
      icon: Crown,
      tone: "amber",
      native: false,
      hint: t("luchikey.shop.hint"),
      title: t("luchikey.wallet.membershipHint"),
      open: () =>
        openShop(t, i18n.language, status?.effectiveOrigin ?? status?.host),
    },
    catfkEnabled
      ? {
          id: "catfk",
          label: t("luchikey.wallet.catfk", { defaultValue: "卡网充值" }),
          icon: CreditCard,
          tone: "blue",
          native: false,
          hint: t("luchikey.wallet.catfkHint", {
            defaultValue: "前往控制台购买充值卡",
          }),
          open: () => void openConsole("catfk"),
        }
      : null,
    support.enabled
      ? {
          id: "tickets",
          label: t("luchikey.nav.tickets"),
          icon: LifeBuoy,
          tone: "cyan",
          native: true,
          unread: ticketUnread,
          open: () => support.openTickets(),
        }
      : null,
  ];
  const links = candidates.filter((link): link is MoreLink => link !== null);

  return (
    <section aria-labelledby="lk-wallet-more">
      <h2
        id="lk-wallet-more"
        className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
      >
        {t("luchikey.wallet.moreTitle")}
      </h2>
      <ul
        className="m-0 mt-3 grid list-none gap-2.5 p-0"
        style={LINK_GRID_STYLE}
      >
        {links.map((link) => (
          <li key={link.id} className="min-w-0">
            <MoreLinkButton link={link} />
          </li>
        ))}
      </ul>
      <AffiliateDialog open={affiliateOpen} onOpenChange={setAffiliateOpen} />
      <BillingLedgerDialog open={billingOpen} onOpenChange={setBillingOpen} />
    </section>
  );
}

function MoreLinkButton({ link }: { link: MoreLink }) {
  const { t } = useTranslation();
  const TrailingIcon = link.native ? ChevronRight : ArrowUpRight;
  const unread = link.unread ?? 0;
  return (
    <button
      ref={link.buttonRef}
      type="button"
      // 不把点击事件传下去：openTickets(prefill?) 这类入口会把它当成参数
      onClick={() => link.open()}
      title={link.title}
      className="lk-row group flex min-h-[60px] w-full items-center gap-3 py-2.5 pe-4 ps-2.5 text-start hover:bg-[var(--lk-fill-hover)] motion-safe:transition-colors"
    >
      <RoundBadge tone={link.tone} size={40} icon={link.icon} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[14px] font-bold leading-[18px] text-[var(--lk-ink-1)]">
          {link.label}
        </span>
        {link.hint && (
          <span className="mt-0.5 text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {link.hint}
          </span>
        )}
      </span>
      {unread > 0 && (
        // 数字只给眼睛看；读屏念整句「N 张工单有新回复」
        <span className="lk-num shrink-0 rounded-full bg-[var(--lk-danger-bg)] px-1.5 text-[11px] font-bold leading-[18px] text-[var(--lk-danger-fg)]">
          <span aria-hidden="true">
            {unread > UNREAD_DISPLAY_MAX ? `${UNREAD_DISPLAY_MAX}+` : unread}
          </span>
          <span className="sr-only">
            {t("luchikey.nav.ticketsUnread", { n: unread })}
          </span>
        </span>
      )}
      <TrailingIcon
        aria-hidden="true"
        className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)] group-hover:text-[var(--lk-ink-1)]"
      />
    </button>
  );
}
