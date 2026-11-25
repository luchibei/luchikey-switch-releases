import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  ChartColumn,
  Crown,
  LifeBuoy,
  ReceiptText,
  Users,
} from "lucide-react";
import {
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import type { RelayConsolePage } from "@/config/edition";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { usePaymentCenter } from "./payment/PaymentCenter";

/** 「订单与其他」：都在应用的控制台窗口里打开（右上角的斜箭头表示开到别的窗口） */
const MORE_LINKS: ReadonlyArray<{
  page: RelayConsolePage;
  labelKey: string;
  icon: KitIcon;
  tone: BadgeTone;
}> = [
  {
    page: "orders",
    labelKey: "luchikey.wallet.orders",
    icon: ReceiptText,
    tone: "blue",
  },
  {
    page: "usage",
    labelKey: "luchikey.wallet.usageRecords",
    icon: ChartColumn,
    tone: "purple",
  },
  {
    page: "affiliate",
    labelKey: "luchikey.wallet.affiliate",
    icon: Users,
    tone: "green",
  },
  {
    page: "membershipRecharge",
    labelKey: "luchikey.wallet.membership",
    icon: Crown,
    tone: "amber",
  },
  {
    page: "supportTickets",
    labelKey: "luchikey.wallet.support",
    icon: LifeBuoy,
    tone: "cyan",
  },
];

/**
 * 一格最窄多宽：Windows 默认和最小窗口（白纸约 680–780px）里一排三格，五个入口排成 3 + 2；
 * 纸再宽才一排四格、五格。min(100%, …) 让纸窄过一格时也不撑出横向滚动。
 */
const LINK_TILE_MIN_WIDTH = 196;
const LINK_GRID_STYLE: CSSProperties = {
  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${LINK_TILE_MIN_WIDTH}px), 1fr))`,
};

/** 订单、使用记录、邀请返利、会员代充、网站工单：一格一个，纸宽了自动多排几列 */
export function WalletMoreLinks() {
  const { t } = useTranslation();
  const openConsole = useOpenRelayConsole();
  const { openOrders } = usePaymentCenter();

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
        {MORE_LINKS.map(({ page, labelKey, icon, tone }) => (
          <li key={page} className="min-w-0">
            <button
              type="button"
              onClick={() =>
                // 订单已经在应用里了；其余几项暂时还在网页控制台
                page === "orders" ? openOrders() : void openConsole(page)
              }
              title={
                page === "membershipRecharge"
                  ? t("luchikey.wallet.membershipHint")
                  : undefined
              }
              className="lk-row group flex min-h-[60px] w-full items-center gap-3 py-2.5 pe-4 ps-2.5 text-start hover:bg-[var(--lk-fill-hover)] motion-safe:transition-colors"
            >
              <RoundBadge tone={tone} size={40} icon={icon} />
              <span className="min-w-0 flex-1 text-[14px] font-bold leading-[18px] text-[var(--lk-ink-1)]">
                {t(labelKey)}
              </span>
              <ArrowUpRight
                aria-hidden="true"
                className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)] group-hover:text-[var(--lk-ink-1)]"
              />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
