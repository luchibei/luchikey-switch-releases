import { useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ArrowRight, Eye, Gift, RotateCw } from "lucide-react";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import type { LotteryPool } from "@/lib/api/relayLottery";
import { usePendingDrawBatch } from "@/lib/luchikey/lotteryDrawStore";
import { DrawCountSwitch } from "./DrawCountSwitch";
import { clampDrawCount, isDrawCount, type DrawCount } from "./drawBatch";
import type { DrawFailure, DrawProgress } from "./useLotteryDraw";

export interface DrawRowProps {
  pool: LotteryPool;
  /** 当前账号 id；取不到时按钮禁用（键要记在账号名下） */
  userId: number | null;
  /** 这个奖池正在抽（null：没在抽） */
  progress: DrawProgress | null;
  /** 正在抽别的奖池（全页同一时间只跑一批） */
  busy: boolean;
  failure: DrawFailure | null;
  onDraw: (count: DrawCount) => void;
  onQueryPending: () => void;
  onContinueRemaining: () => void;
  onViewConfirmed: () => void;
  onDiscardPending: () => void;
  /** 「去充值」；不该给时不传 */
  onTopUp?: () => void;
}

/** 为什么现在抽不了（能抽时 null）：暂停、没有次数、没有能抽到的奖品 */
function blockedReason(pool: LotteryPool): string | null {
  if (!pool.drawEnabled) return "luchikey.lottery.paused";
  if (pool.available <= 0) return "luchikey.lottery.noTickets";
  if (!pool.prizes.some((prize) => prize.available)) {
    return "luchikey.lottery.noPrizes";
  }
  return null;
}

function progressLabel(t: TFunction, progress: DrawProgress): string {
  return progress.total > 1
    ? t("luchikey.lottery.drawingProgress", {
        done: progress.done,
        total: progress.total,
      })
    : t("luchikey.lottery.drawing");
}

/** 次数选择、抽奖按钮、未完成批次恢复/继续/查看、去充值，以及为什么抽不了 / 上次出了什么错 */
export function DrawRow({
  pool,
  userId,
  progress,
  busy,
  failure,
  onDraw,
  onQueryPending,
  onContinueRemaining,
  onViewConfirmed,
  onDiscardPending,
  onTopUp,
}: DrawRowProps) {
  const { t } = useTranslation();
  const batch = usePendingDrawBatch(userId, pool.id);
  const pending = batch !== null;
  const sentCount = batch
    ? batch.items.filter((item) => item.state === "sent").length
    : 0;
  const unsentCount = batch
    ? batch.items.filter((item) => item.state === "unsent").length
    : 0;
  const confirmedCount = batch
    ? batch.items.filter(
        (item) => item.state === "confirmed" && item.draw !== undefined,
      ).length
    : 0;

  const [selected, setSelected] = useState<DrawCount>(1);
  // 奖池刷新后次数不够所选的连抽：退一档（有待确认的一批时不动）
  const clamped = clampDrawCount(selected, pool.available);
  if (!pending && clamped !== selected) setSelected(clamped);
  const count: DrawCount =
    batch && isDrawCount(batch.items.length) ? batch.items.length : clamped;
  const drawing = progress !== null;
  const blocked = blockedReason(pool);
  const shortageReason =
    !blocked &&
    sentCount === 0 &&
    unsentCount > 0 &&
    pool.available < unsentCount
      ? t("luchikey.lottery.needCount", { count: unsentCount })
      : null;

  const renderActionButtons = () => {
    if (drawing) {
      return (
        <PillButton size="lg" icon={Gift} loading disabled>
          {progressLabel(t, progress)}
        </PillButton>
      );
    }
    if (sentCount > 0) {
      return (
        <>
          <PillButton
            size="lg"
            icon={RotateCw}
            disabled={busy || userId === null}
            onClick={onQueryPending}
          >
            {t("luchikey.lottery.retryDraw")}
          </PillButton>
          {confirmedCount > 0 && (
            <PillButton
              variant="outline"
              icon={Eye}
              disabled={busy}
              onClick={onViewConfirmed}
            >
              {t("luchikey.lottery.viewConfirmed", { count: confirmedCount })}
            </PillButton>
          )}
        </>
      );
    }
    if (unsentCount > 0) {
      return (
        <>
          <PillButton
            size="lg"
            icon={Gift}
            disabled={
              busy ||
              userId === null ||
              blocked !== null ||
              pool.available < unsentCount
            }
            onClick={onContinueRemaining}
          >
            {t("luchikey.lottery.continueRemaining", { count: unsentCount })}
          </PillButton>
          {confirmedCount > 0 && (
            <PillButton
              variant="outline"
              icon={Eye}
              disabled={busy}
              onClick={onViewConfirmed}
            >
              {t("luchikey.lottery.viewConfirmed", { count: confirmedCount })}
            </PillButton>
          )}
          <PillButton
            variant="muted"
            disabled={busy}
            onClick={onDiscardPending}
          >
            {t("luchikey.lottery.discardRemaining")}
          </PillButton>
        </>
      );
    }
    if (confirmedCount > 0) {
      return (
        <PillButton
          size="lg"
          icon={Eye}
          disabled={busy}
          onClick={onViewConfirmed}
        >
          {t("luchikey.lottery.viewConfirmed", { count: confirmedCount })}
        </PillButton>
      );
    }
    return (
      <PillButton
        size="lg"
        icon={Gift}
        disabled={
          busy ||
          userId === null ||
          blocked !== null ||
          pool.available < count
        }
        onClick={() => onDraw(count)}
      >
        {count > 1
          ? t("luchikey.lottery.drawMany", { count })
          : t("luchikey.lottery.draw")}
      </PillButton>
    );
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <DrawCountSwitch
          value={count}
          onChange={setSelected}
          available={pool.available}
          disabled={busy || drawing || pending || blocked !== null}
        />
        {renderActionButtons()}
        {onTopUp && (
          <PillButton
            variant="link"
            trailingIcon={ArrowRight}
            onClick={onTopUp}
          >
            {t("luchikey.lottery.topUp")}
          </PillButton>
        )}
        {(blocked || shortageReason) && sentCount === 0 && !drawing && (
          <span className="text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
            {blocked ? t(blocked) : shortageReason}
          </span>
        )}
      </div>
      {failure?.partial && (
        <p
          role="status"
          className="m-0 text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-2)]"
        >
          {t("luchikey.lottery.batchPartial", failure.partial)}
        </p>
      )}
      {failure && (
        <FormErrorAlert>
          {failure.retryable
            ? t("luchikey.lottery.retryHint", { error: failure.message })
            : failure.message}
        </FormErrorAlert>
      )}
      {sentCount > 0 && !failure && !drawing && (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {unsentCount > 0
            ? t("luchikey.lottery.pendingHintSplit", {
                sent: sentCount,
                unsent: unsentCount,
              })
            : t("luchikey.lottery.pendingHint")}
        </p>
      )}
      {sentCount === 0 && unsentCount > 0 && !failure && !drawing && (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {t("luchikey.lottery.remainingHint", {
            confirmed: confirmedCount,
            remaining: unsentCount,
          })}
        </p>
      )}
    </div>
  );
}
