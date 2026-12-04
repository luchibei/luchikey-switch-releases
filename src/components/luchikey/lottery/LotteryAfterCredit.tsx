import { useTranslation } from "react-i18next";
import { ArrowRight, Gift } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { totalDrawsAvailable } from "@/lib/api/relayLottery";
import { openLotteryPage } from "./lotteryIntent";
import { useLotteryEnabled, useLotteryPools } from "./lotteryQueries";

/**
 * 充值到账、兑换余额之后的「现在可抽 N 次 · 去抽奖」（规格见 specs-20261203/lottery.md
 * 第 5 项）。点「去抽奖」先调用 onBeforeOpen（付款对话框用它关掉自己），再 openLotteryPage()
 * （滚到第一个有次数的奖池）。抽奖没开、还没有奖池列表、没有奖池时什么也不画。
 * 次数那一行只在奖池刷新完、取到了、而且有次数时显示（刷新中不显示旧数字）。
 */
export interface LotteryAfterCreditProps {
  /** recharge：付款对话框的到账页；redeem：钱包页兑换码框下面 */
  variant: "recharge" | "redeem";
  onBeforeOpen?: () => void;
}

export function LotteryAfterCredit({
  variant,
  onBeforeOpen,
}: LotteryAfterCreditProps) {
  const { t } = useTranslation();
  const { enabled } = useLotteryEnabled();
  const pools = useLotteryPools(enabled);
  if (!enabled || !pools.data || pools.data.length === 0) return null;
  const total = totalDrawsAvailable(pools.data);
  const fresh = !pools.isFetching && !pools.isError;
  const countText =
    fresh && total > 0
      ? t("luchikey.lottery.after.count", { count: total })
      : null;
  const open = () => {
    onBeforeOpen?.();
    openLotteryPage();
  };

  if (variant === "redeem") {
    // 兑换后奖池正在刷新：先不写字，取到次数再说（不先闪一下「也计入抽奖赠送」）
    const line =
      countText ??
      (pools.isFetching ? null : t("luchikey.lottery.after.redeemZero"));
    return (
      <div
        role="status"
        data-testid="lk-lottery-after-credit"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
      >
        <Gift aria-hidden="true" className="lk-icon h-4 w-4 shrink-0" />
        {line && <span>{line}</span>}
        <PillButton variant="link" trailingIcon={ArrowRight} onClick={open}>
          {t("luchikey.lottery.after.go")}
        </PillButton>
      </div>
    );
  }
  return (
    <div
      data-testid="lk-lottery-after-credit"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2"
    >
      {countText && (
        <p
          role="status"
          className="lk-num m-0 text-[13px] font-semibold leading-5 text-[var(--lk-ink-2)]"
        >
          {countText}
        </p>
      )}
      <PillButton variant="outline" icon={Gift} onClick={open}>
        {t("luchikey.lottery.after.go")}
      </PillButton>
    </div>
  );
}
