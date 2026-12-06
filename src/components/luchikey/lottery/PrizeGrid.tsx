import { useTranslation } from "react-i18next";
import { BadgeCheck, Coins, MessageSquareHeart } from "lucide-react";
import {
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import type { LotteryPrize, LotteryPrizeKind } from "@/lib/api/relayLottery";
import { cn } from "@/lib/utils";
import {
  formatProbability,
  prizeStockText,
  prizeValueText,
} from "./lotteryText";

/** 奖品种类的图标和底色：余额绿、订阅蓝、文字奖品紫 */
export const PRIZE_ICON: Record<LotteryPrizeKind, KitIcon> = {
  balance: Coins,
  subscription: BadgeCheck,
  text: MessageSquareHeart,
};
export const PRIZE_TONE: Record<LotteryPrizeKind, BadgeTone> = {
  balance: "green",
  subscription: "blue",
  text: "purple",
};

/**
 * 奖池里的奖品：种类、主值（金额 / 天数）、名字、当前概率、库存。抽完了、暂不可用的变淡，
 * 不只靠颜色：库存那里写着「已抽完」。
 */
export function PrizeGrid({ prizes }: { prizes: readonly LotteryPrize[] }) {
  const { t } = useTranslation();
  if (prizes.length === 0) {
    return (
      <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
        {t("luchikey.lottery.noPrizes")}
      </p>
    );
  }
  return (
    <ul
      aria-label={t("luchikey.lottery.prizes")}
      className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-2 p-0"
    >
      {prizes.map((prize) => (
        <PrizeTile key={prize.id} prize={prize} />
      ))}
    </ul>
  );
}

function PrizeTile({ prize }: { prize: LotteryPrize }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const out = !prize.available || prize.stock === 0;
  return (
    <li
      data-testid="lk-lottery-prize"
      className="lk-row flex min-w-0 items-start gap-2.5 px-3 py-2.5"
    >
      <RoundBadge
        icon={PRIZE_ICON[prize.kind]}
        tone={PRIZE_TONE[prize.kind]}
        size={32}
        className={out ? "opacity-50 grayscale" : undefined}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "lk-num truncate text-[14px] font-extrabold leading-5",
            out ? "text-[var(--lk-ink-3)]" : "text-[var(--lk-ink-1)]",
          )}
        >
          {prizeValueText(t, prize, locale)}
        </span>
        <span
          title={prize.name}
          className="truncate text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-2)]"
        >
          {prize.name}
        </span>
        {prize.kind === "subscription" && prize.planName && (
          <span className="truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {prize.planName}
          </span>
        )}
        <span className="lk-num mt-1 flex flex-wrap gap-x-2 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
          <span>
            {t("luchikey.lottery.probability", {
              value: formatProbability(prize.probability, locale),
            })}
          </span>
          <span
            className={cn(
              out && "font-semibold text-[var(--lk-status-exhausted-fg)]",
            )}
          >
            {prizeStockText(t, prize)}
          </span>
        </span>
      </div>
    </li>
  );
}
