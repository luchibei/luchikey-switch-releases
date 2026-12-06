import { useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ArrowRight, Gift, RotateCw } from "lucide-react";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import type { LotteryPool } from "@/lib/api/relayLottery";
import { usePendingDrawKeys } from "@/lib/luchikey/lotteryDrawStore";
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

function drawLabel(
  t: TFunction,
  progress: DrawProgress | null,
  pending: boolean,
  count: DrawCount,
): string {
  if (progress) {
    return progress.total > 1
      ? t("luchikey.lottery.drawingProgress", {
          done: progress.done,
          total: progress.total,
        })
      : t("luchikey.lottery.drawing");
  }
  if (pending) return t("luchikey.lottery.retryDraw");
  return count > 1
    ? t("luchikey.lottery.drawMany", { count })
    : t("luchikey.lottery.draw");
}

/** 次数选择、抽奖按钮、去充值，以及为什么抽不了 / 上次出了什么错 */
export function DrawRow({
  pool,
  userId,
  progress,
  busy,
  failure,
  onDraw,
  onTopUp,
}: DrawRowProps) {
  const { t } = useTranslation();
  const pendingKeys = usePendingDrawKeys(userId, pool.id);
  const pending = pendingKeys !== null;
  const [selected, setSelected] = useState<DrawCount>(1);
  // 奖池刷新后次数不够所选的连抽：退一档（有待确认的一批时不动）
  const clamped = clampDrawCount(selected, pool.available);
  if (!pending && clamped !== selected) setSelected(clamped);
  const count: DrawCount =
    pendingKeys && isDrawCount(pendingKeys.length)
      ? pendingKeys.length
      : clamped;
  const drawing = progress !== null;
  const blocked = blockedReason(pool);
  // 有没确认的一批时总能查询（次数可能已经扣了、奖池可能暂停了）
  const disabled =
    busy ||
    drawing ||
    userId === null ||
    (!pending && (blocked !== null || pool.available < count));

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <DrawCountSwitch
          value={count}
          onChange={setSelected}
          available={pool.available}
          disabled={busy || drawing || pending || blocked !== null}
        />
        <PillButton
          size="lg"
          icon={pending ? RotateCw : Gift}
          loading={drawing}
          disabled={disabled}
          onClick={() => onDraw(count)}
        >
          {drawLabel(t, progress, pending, count)}
        </PillButton>
        {onTopUp && (
          <PillButton
            variant="link"
            trailingIcon={ArrowRight}
            onClick={onTopUp}
          >
            {t("luchikey.lottery.topUp")}
          </PillButton>
        )}
        {blocked && !pending && !drawing && (
          <span className="text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
            {t(blocked)}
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
      {pending && !failure && !drawing && (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {t("luchikey.lottery.pendingHint")}
        </p>
      )}
    </div>
  );
}
