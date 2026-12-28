import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { m } from "framer-motion";
import { RoundBadge } from "@/components/luchikey/kit";
import { MotionScope } from "@/components/ui/MotionScope";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import type { LotteryDraw } from "@/lib/api/relayLottery";
import { formatUsd } from "@/lib/luchikey/format";
import { PRIZE_ICON, PRIZE_TONE } from "./PrizeGrid";
import { PrizeText } from "./PrizeText";

/** 多项结果逐项淡入的错开时间（秒） */
const STAGGER_S = 0.06;

/** 一项奖品的主值：余额「+$x」、订阅「套餐名 · 有效期 N 天」、文字「心意好礼」 */
function headline(t: TFunction, draw: LotteryDraw, locale: string): string {
  const { prize } = draw;
  if (prize.kind === "balance") return `+${formatUsd(prize.amount, locale)}`;
  if (prize.kind === "subscription") {
    const plan = prize.planName || t("luchikey.lottery.kind.subscription");
    return `${plan} · ${t("luchikey.lottery.validFor", { count: prize.validityDays })}`;
  }
  return t("luchikey.lottery.kind.text");
}

/** 一批里余额奖品加起来（只算已确认的） */
function balanceTotal(draws: readonly LotteryDraw[]): number {
  return draws.reduce(
    (sum, draw) =>
      sum + (draw.prize.kind === "balance" ? draw.prize.amount : 0),
    0,
  );
}

/**
 * 连抽的结果：摘要（已确认几项、余额奖励合计），下面逐项列出（可滚动），文字奖品显示全文并可复制。
 * 读屏一次播报全部奖品名。
 */
export function DrawResultList({ draws }: { draws: readonly LotteryDraw[] }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const reduceMotion = usePrefersReducedMotion();
  const hasBalance = draws.some((draw) => draw.prize.kind === "balance");
  const names = draws
    .map((draw) => draw.prize.name)
    .join(t("luchikey.lottery.nameSeparator"));
  return (
    <div className="flex min-h-0 flex-col gap-3 px-7 pb-2 pt-1">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="m-0 text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
          {t("luchikey.lottery.batchSummary", { count: draws.length })}
        </p>
        {hasBalance && (
          <p className="m-0 flex items-baseline gap-2">
            <span className="text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.lottery.batchBalanceTotal")}
            </span>
            <span
              data-testid="lk-lottery-balance-total"
              className="lk-num text-[18px] font-extrabold text-[var(--lk-status-ok-fg)]"
            >
              +{formatUsd(balanceTotal(draws), locale)}
            </span>
          </p>
        )}
      </div>
      <MotionScope>
        <ul className="m-0 flex max-h-[50vh] list-none flex-col gap-2 overflow-y-auto p-0">
          {draws.map((draw, index) => (
            <m.li
              key={draw.id}
              initial={reduceMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: reduceMotion ? 0 : index * STAGGER_S }}
              className="flex items-start gap-3 rounded-[var(--lk-radius-inner)] bg-[var(--lk-fill)] px-3 py-2.5"
            >
              <RoundBadge
                icon={PRIZE_ICON[draw.prize.kind]}
                tone={PRIZE_TONE[draw.prize.kind]}
                size={32}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="lk-num break-words text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)] [overflow-wrap:anywhere]">
                  {headline(t, draw, locale)}
                </span>
                <span className="break-words text-[12.5px] leading-[18px] text-[var(--lk-ink-2)] [overflow-wrap:anywhere]">
                  {draw.prize.name}
                </span>
                {draw.prize.kind === "text" && (
                  <PrizeText text={draw.prize.text ?? ""} align="start" />
                )}
              </div>
            </m.li>
          ))}
        </ul>
      </MotionScope>
      <span className="sr-only" role="status">
        {t("luchikey.lottery.batchAnnounce", { count: draws.length, names })}
      </span>
    </div>
  );
}
