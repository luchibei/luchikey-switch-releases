import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "framer-motion";
import { Check, Copy, PartyPopper } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  NARROW_DIALOG_CLASS,
  PillButton,
  RoundBadge,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { LotteryDraw } from "@/lib/api/relayLottery";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { PRIZE_ICON, PRIZE_TONE } from "./PrizeGrid";

export interface DrawResultDialogProps {
  /** 要看的那一次抽奖；null 时关着 */
  draw: LotteryDraw | null;
  /** fresh：刚抽到（带揭晓动画、说「已到账」）；record：从中奖记录里点开 */
  variant: "fresh" | "record";
  onClose: () => void;
}

/**
 * 抽奖结果：余额奖品「+$x 已到账」，订阅奖品是套餐名和有效天数，文字奖品显示文字并可复制。
 * 刚抽到时奖品从小弹出来（系统设了减少动态效果时直接显示）。
 */
export function DrawResultDialog({
  draw,
  variant,
  onClose,
}: DrawResultDialogProps) {
  const { t } = useTranslation();
  const fresh = variant === "fresh";
  return (
    <Dialog open={draw !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={NARROW_DIALOG_CLASS}
        data-testid="lk-lottery-result"
      >
        <DialogHeading
          icon={PartyPopper}
          tone="amber"
          title={t(
            fresh
              ? "luchikey.lottery.resultTitle"
              : "luchikey.lottery.recordTitle",
          )}
          description={draw?.prize.poolName || t("luchikey.lottery.title")}
        />
        {draw && <ResultBody draw={draw} fresh={fresh} />}
        <DialogActions>
          <PillButton onClick={onClose}>
            {t(fresh ? "luchikey.lottery.great" : "common.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

function ResultBody({ draw, fresh }: { draw: LotteryDraw; fresh: boolean }) {
  const { t, i18n } = useTranslation();
  const reduceMotion = useReducedMotion();
  const animate = fresh && !reduceMotion;
  const { prize } = draw;
  return (
    <div className="flex flex-col items-center gap-3 px-7 pb-2 pt-3 text-center">
      <motion.div
        initial={animate ? { scale: 0.4, rotate: -12, opacity: 0 } : false}
        animate={{ scale: 1, rotate: 0, opacity: 1 }}
        transition={{ type: "spring", stiffness: 260, damping: 16 }}
      >
        <RoundBadge
          icon={PRIZE_ICON[prize.kind]}
          tone={PRIZE_TONE[prize.kind]}
          size={44}
          className="h-16 w-16 [&>svg]:h-8 [&>svg]:w-8"
        />
      </motion.div>
      <motion.div
        className="flex min-w-0 flex-col items-center gap-1"
        initial={animate ? { y: 8, opacity: 0 } : false}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: animate ? 0.18 : 0, duration: 0.25 }}
      >
        <PrizeHeadline draw={draw} fresh={fresh} />
        <p className="m-0 break-words text-[14px] font-bold leading-5 text-[var(--lk-ink-2)] [overflow-wrap:anywhere]">
          {prize.name}
        </p>
        {prize.kind === "text" && <PrizeText text={prize.text ?? ""} />}
        <p className="lk-num m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {formatDateTime(draw.createdAt, i18n.language)}
        </p>
      </motion.div>
      <span className="sr-only" role="status">
        {t("luchikey.lottery.wonAnnounce", { name: prize.name })}
      </span>
    </div>
  );
}

/** 大字：余额「+$x」、订阅「套餐 · N 天」 */
function PrizeHeadline({ draw, fresh }: { draw: LotteryDraw; fresh: boolean }) {
  const { t, i18n } = useTranslation();
  const { prize } = draw;
  if (prize.kind === "balance") {
    return (
      <p className="m-0 flex flex-col items-center">
        <span className="lk-num text-[30px] font-extrabold leading-9 text-[var(--lk-status-ok-fg)]">
          +{formatUsd(prize.amount, i18n.language)}
        </span>
        <span className="text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-3)]">
          {t(
            fresh
              ? "luchikey.lottery.balanceCredited"
              : "luchikey.lottery.balancePrize",
          )}
        </span>
      </p>
    );
  }
  if (prize.kind === "subscription") {
    return (
      <p className="m-0 flex flex-col items-center">
        <span className="break-words text-[20px] font-extrabold leading-7 text-[var(--lk-ink-1)] [overflow-wrap:anywhere]">
          {prize.planName || t("luchikey.lottery.kind.subscription")}
        </span>
        <span className="lk-num text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.lottery.validFor", { count: prize.validityDays })}
        </span>
      </p>
    );
  }
  return null;
}

/** 文字奖品（如兑换说明、口令）：原样显示，可复制 */
function PrizeText({ text }: { text: string }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  if (!text) {
    return (
      <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
        {t("luchikey.lottery.textMissing")}
      </p>
    );
  }
  return (
    <div className="mt-1 flex w-full flex-col items-center gap-2">
      <p
        data-testid="lk-lottery-text-prize"
        className="m-0 w-full select-text whitespace-pre-wrap break-words rounded-[var(--lk-radius-inner)] bg-[var(--lk-fill)] px-3 py-2.5 text-start text-[13px] leading-5 text-[var(--lk-ink-1)] [overflow-wrap:anywhere]"
      >
        {text}
      </p>
      <PillButton
        variant="soft"
        size="sm"
        icon={copied ? Check : Copy}
        onClick={() =>
          void copy(text, {
            successMessage: t("luchikey.lottery.textCopied"),
            errorMessage: t("luchikey.lottery.copyFailed"),
          })
        }
      >
        {t("luchikey.lottery.copyText")}
      </PillButton>
    </div>
  );
}
