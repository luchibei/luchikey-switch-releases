import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { m } from "framer-motion";
import { FastForward, PartyPopper } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  NARROW_DIALOG_CLASS,
  PillButton,
  RoundBadge,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { MotionScope } from "@/components/ui/MotionScope";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import type { LotteryDraw, LotteryPrize } from "@/lib/api/relayLottery";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { DrawReel } from "./DrawReel";
import { DrawResultList } from "./DrawResultList";
import { PRIZE_ICON, PRIZE_TONE } from "./PrizeGrid";
import { PrizeText } from "./PrizeText";

export interface DrawResultDialogProps {
  /** 要看的抽奖（连抽时多项）；空数组时关着 */
  draws: readonly LotteryDraw[];
  /** fresh：刚抽到（带揭晓动画、说「已到账」）；record：从中奖记录里点开 */
  variant: "fresh" | "record";
  /** 连抽半路出错时的说明（「本轮已确认 1 / 3 个结果……」） */
  notice?: string;
  /** 结果已经显示给用户（刚抽到时；有揭晓动画时等动画播完或跳过）：调用方这时才删掉待确认的键 */
  onRevealed?: () => void;
  /** 奖池里的奖品：给了就先播揭晓动画（减少动态效果时不播） */
  prizes?: readonly LotteryPrize[];
  onClose: () => void;
}

/**
 * 抽奖结果：一项时是大字单项（余额「+$x 已到账」，订阅是套餐名和有效天数，文字奖品显示文字
 * 并可复制）；连抽多项时是摘要加列表。刚抽到时奖品从小弹出来（减少动态效果时直接显示）。
 */
export function DrawResultDialog({
  draws,
  variant,
  notice,
  onRevealed,
  prizes,
  onClose,
}: DrawResultDialogProps) {
  const { t } = useTranslation();
  const reduceMotion = usePrefersReducedMotion();
  const fresh = variant === "fresh";
  const open = draws.length > 0;
  const first = draws[0];
  const wantsReel = fresh && !reduceMotion && prizes !== undefined;
  // 哪一批已经揭晓完（新的一批进来时重新播）
  const [revealedFor, setRevealedFor] = useState<readonly LotteryDraw[] | null>(
    null,
  );
  const revealed = !wantsReel || revealedFor === draws;
  const reveal = () => setRevealedFor(draws);
  // 结果画出来以后通知调用方（effect 在提交之后才跑）
  useEffect(() => {
    if (open && fresh && revealed) onRevealed?.();
  }, [open, fresh, revealed, draws, onRevealed]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        if (!revealed) {
          reveal();
          return;
        }
        onClose();
      }}
    >
      <DialogContent
        className={NARROW_DIALOG_CLASS}
        data-testid="lk-lottery-result"
      >
        <DialogHeading
          icon={PartyPopper}
          tone="amber"
          title={t(
            !revealed
              ? "luchikey.lottery.drawing"
              : fresh
                ? "luchikey.lottery.resultTitle"
                : "luchikey.lottery.recordTitle",
          )}
          description={first?.prize.poolName || t("luchikey.lottery.title")}
        />
        {open && !revealed && (
          <DrawReel draws={draws} prizes={prizes ?? []} onDone={reveal} />
        )}
        {revealed && draws.length > 1 && <DrawResultList draws={draws} />}
        {revealed && draws.length === 1 && first && (
          <ResultBody draw={first} fresh={fresh} />
        )}
        {notice && (
          <p
            role="status"
            className="m-0 px-7 text-[12.5px] font-semibold leading-[18px] text-[var(--lk-status-warn-fg)]"
          >
            {notice}
          </p>
        )}
        <DialogActions>
          {revealed ? (
            <PillButton onClick={onClose}>
              {t(fresh ? "luchikey.lottery.great" : "common.close")}
            </PillButton>
          ) : (
            <PillButton variant="muted" icon={FastForward} onClick={reveal}>
              {t("luchikey.lottery.reel.skip")}
            </PillButton>
          )}
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

function ResultBody({ draw, fresh }: { draw: LotteryDraw; fresh: boolean }) {
  const { t, i18n } = useTranslation();
  const reduceMotion = usePrefersReducedMotion();
  const animate = fresh && !reduceMotion;
  const { prize } = draw;
  return (
    <MotionScope>
      <div className="flex flex-col items-center gap-3 px-7 pb-2 pt-3 text-center">
        <m.div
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
        </m.div>
        <m.div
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
        </m.div>
        <span className="sr-only" role="status">
          {t("luchikey.lottery.wonAnnounce", { name: prize.name })}
        </span>
      </div>
    </MotionScope>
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
