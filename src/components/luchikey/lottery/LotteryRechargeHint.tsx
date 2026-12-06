import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Gift } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { LotteryPool } from "@/lib/api/relayLottery";
import { formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { openLotteryPage } from "./lotteryIntent";
import { useLotteryEnabled, useLotteryPools } from "./lotteryQueries";
import { poolRuleText } from "./lotteryText";

/**
 * 充值、兑换处的「充值赠送抽奖」提示（规格见 specs-20261203/lottery.md 第 6 项）。只列还在赠送、
 * 按到账金额赠送（单笔 / 累计）的奖池。「查看奖池」先调用 onBeforeOpen（充值对话框用它关掉
 * 自己），再 openLotteryPage()。没有这样的奖池、加载中、加载失败时什么也不画，也不占位。
 * 不显示「预计获得 N 次」：到账金额含赠金、还要先抵扣欠账，前端算不准。
 */
export interface LotteryRechargeHintProps {
  /** recharge：充值对话框（只在余额充值时放）；redeem：钱包页兑换码框 */
  source: "recharge" | "redeem";
  payFor?: (usd: number) => string;
  className?: string;
  onBeforeOpen?: () => void;
}

/** 最多列几个奖池 */
const MAX_POOLS = 3;

function isCreditPool(pool: LotteryPool): boolean {
  return (
    pool.grantEnabled && (pool.mode === "single" || pool.mode === "cumulative")
  );
}

/** 一个奖池的补充说明：暂停、没奖品、欠账、累计进度、可抽次数 */
function poolNotes(t: TFunction, pool: LotteryPool, locale: string): string[] {
  return [
    ...(!pool.drawEnabled ? [t("luchikey.lottery.hint.paused")] : []),
    ...(!pool.prizes.some((prize) => prize.available)
      ? [t("luchikey.lottery.hint.noPrizes")]
      : []),
    ...(pool.debt > 0
      ? [t("luchikey.lottery.hint.debt", { count: pool.debt })]
      : []),
    ...(pool.mode === "cumulative" && pool.threshold > 0
      ? [
          t("luchikey.lottery.hint.progress", {
            progress: formatUsd(pool.progress, locale),
            threshold: formatUsd(pool.threshold, locale),
          }),
        ]
      : []),
    ...(pool.available > 0
      ? [t("luchikey.lottery.hint.available", { count: pool.available })]
      : []),
  ];
}

export function LotteryRechargeHint({
  source,
  payFor,
  className,
  onBeforeOpen,
}: LotteryRechargeHintProps) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const { enabled } = useLotteryEnabled();
  const pools = useLotteryPools(enabled);
  if (!enabled || !pools.data || pools.isError) return null;
  const eligible = pools.data.filter(isCreditPool);
  if (eligible.length === 0) return null;
  const shown = eligible.slice(0, MAX_POOLS);
  const locale = i18n.language;
  const recharge = source === "recharge";

  return (
    <section
      aria-labelledby={titleId}
      data-testid="lk-lottery-recharge-hint"
      className={cn("lk-row flex flex-col gap-2 px-3.5 py-3", className)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Gift
          aria-hidden="true"
          className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-status-ok-fg)]"
        />
        <h3
          id={titleId}
          className="m-0 min-w-0 flex-auto text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
        >
          {t(
            recharge
              ? "luchikey.lottery.hint.titleRecharge"
              : "luchikey.lottery.hint.titleRedeem",
          )}
        </h3>
        <PillButton
          variant="link"
          onClick={() => {
            onBeforeOpen?.();
            openLotteryPage();
          }}
        >
          {t("luchikey.lottery.hint.viewPools")}
        </PillButton>
      </div>
      <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
        {t(
          recharge
            ? "luchikey.lottery.hint.bodyRecharge"
            : "luchikey.lottery.hint.bodyRedeem",
        )}
      </p>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {shown.map((pool) => (
          <li
            key={pool.id}
            className="text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
          >
            <span className="font-bold text-[var(--lk-ink-1)]">
              {pool.name}
            </span>
            {" · "}
            {[
              poolRuleText(t, pool, locale, recharge ? payFor : undefined),
              ...poolNotes(t, pool, locale),
            ].join(t("luchikey.lottery.hint.separator"))}
          </li>
        ))}
      </ul>
      {eligible.length > MAX_POOLS && (
        <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
          {t("luchikey.lottery.hint.more", {
            count: eligible.length - MAX_POOLS,
          })}
        </p>
      )}
      {eligible.length > 1 && (
        <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
          {t("luchikey.lottery.hint.multi")}
        </p>
      )}
    </section>
  );
}
