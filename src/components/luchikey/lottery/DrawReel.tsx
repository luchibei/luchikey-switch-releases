import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "framer-motion";
import { FastForward } from "lucide-react";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import type { LotteryDraw, LotteryPrize } from "@/lib/api/relayLottery";
import { cn } from "@/lib/utils";
import { PRIZE_ICON, PRIZE_TONE } from "./PrizeGrid";
import { prizeValueText } from "./lotteryText";
import {
  WINNER_INDEX,
  createReel,
  landingFraction,
  reelOffset,
  type ReelPrize,
} from "./reel";

/** 卡片宽度、间距（像素） */
const CARD_WIDTH = 84;
const CARD_GAP = 8;
/** 一行滚多久、行间错开多久（秒）：比网页的 5.6 秒短，连抽不拖沓 */
const ROW_DURATION_S = 2.4;
const ROW_STAGGER_S = 0.12;
/** 量不到容器宽度时按这个算 */
const FALLBACK_WIDTH = 320;

interface ReelRow {
  id: number;
  cards: readonly ReelPrize[];
  fraction: number;
}

interface ReelPlan {
  /** 按哪一批排的（换了一批才重排） */
  draws: readonly LotteryDraw[];
  rows: readonly ReelRow[];
}

function planReel(
  draws: readonly LotteryDraw[],
  prizes: readonly LotteryPrize[],
): ReelPlan {
  return {
    draws,
    rows: draws.map((draw) => ({
      id: draw.id,
      cards: createReel(prizes, draw.prize),
      fraction: landingFraction(),
    })),
  };
}

export interface DrawReelProps {
  draws: readonly LotteryDraw[];
  /** 奖池里的奖品（按权重排卡片；没有时整行都是中奖奖品） */
  prizes: readonly LotteryPrize[];
  /** 播完或点了「跳过动画」 */
  onDone: () => void;
}

/**
 * 揭晓动画：每个结果一行卡片向左滚动，停在中奖的那张上（纯装饰，排列和停靠位置不代表概率）。
 * 系统设了减少动态效果时调用方不放这个组件。卡片对读屏隐藏，播完由结果列表播报。
 */
export function DrawReel({ draws, prizes, onDone }: DrawReelProps) {
  const { t } = useTranslation();
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  // 卡片和停靠位置只在这一批开始时排一次：抽完会刷新奖池（库存、概率变了 prizes 就是新数组），
  // 跟着重排会让滚到一半的行跳回去重滚
  const [plan, setPlan] = useState(() => planReel(draws, prizes));
  if (plan.draws !== draws) setPlan(planReel(draws, prizes));
  const { rows } = plan;
  // 停下来的行（按结果 id 记：同一行再报一次完成也只算一次）
  const finished = useRef<ReadonlySet<number>>(new Set());

  useLayoutEffect(() => {
    const measured = boxRef.current?.clientWidth ?? 0;
    if (measured > 0) setWidth(measured);
  }, []);

  const rowDone = (id: number) => {
    if (finished.current.has(id)) return;
    finished.current = new Set([...finished.current, id]);
    if (rows.every((row) => finished.current.has(row.id))) onDone();
  };

  return (
    <div className="flex flex-col gap-2 px-7 pb-1 pt-1">
      <div
        ref={boxRef}
        aria-busy="true"
        aria-label={t("luchikey.lottery.reel.label")}
        role="group"
        data-testid="lk-lottery-reel"
        className="relative flex flex-col gap-2 overflow-hidden rounded-[var(--lk-radius-inner)] bg-[var(--lk-fill)] py-2"
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 start-1/2 z-10 w-0.5 -translate-x-1/2 bg-[var(--lk-link)]"
        />
        {rows.map((row, index) => (
          <motion.div
            key={row.id}
            aria-hidden="true"
            className="flex w-max gap-2"
            initial={{ x: 0 }}
            animate={{
              x: -(
                reelOffset(WINNER_INDEX, CARD_WIDTH, CARD_GAP, row.fraction) -
                width / 2
              ),
            }}
            transition={{
              duration: ROW_DURATION_S,
              delay: index * ROW_STAGGER_S,
              ease: [0.12, 0.6, 0.2, 1],
            }}
            onAnimationComplete={() => rowDone(row.id)}
          >
            {row.cards.map((card, cardIndex) => (
              <ReelCard key={cardIndex} prize={card} />
            ))}
          </motion.div>
        ))}
      </div>
      <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.lottery.reel.note")}
      </p>
      <div className="flex justify-center">
        <PillButton
          variant="soft"
          size="sm"
          icon={FastForward}
          onClick={onDone}
        >
          {t("luchikey.lottery.reel.skip")}
        </PillButton>
      </div>
    </div>
  );
}

function ReelCard({ prize }: { prize: ReelPrize }) {
  const { t, i18n } = useTranslation();
  return (
    <div
      className={cn(
        "lk-row flex shrink-0 flex-col items-center gap-1 px-1.5 py-2 text-center",
      )}
      style={{ width: CARD_WIDTH }}
    >
      <RoundBadge
        icon={PRIZE_ICON[prize.kind]}
        tone={PRIZE_TONE[prize.kind]}
        size={28}
      />
      <span className="lk-num w-full truncate text-[11.5px] font-bold leading-4 text-[var(--lk-ink-1)]">
        {prizeValueText(t, prize, i18n.language)}
      </span>
    </div>
  );
}
