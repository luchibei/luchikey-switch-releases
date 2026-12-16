import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ChevronDown } from "lucide-react";
import { isInvitePool, type LotteryPool } from "@/lib/api/relayLottery";
import { cn } from "@/lib/utils";
import { poolRuleText } from "./lotteryText";

/** 这个奖池要展示哪几条规则（同网页 LotteryView.vue 的规则折叠） */
function poolRuleLines(
  t: TFunction,
  pool: LotteryPool,
  ruleText: string,
): readonly string[] {
  const invite = isInvitePool(pool);
  return [
    ruleText,
    ...(invite ? [t("luchikey.lottery.rules.inviteOnce")] : []),
    ...(!invite || pool.mode === "invite_recharge"
      ? [t("luchikey.lottery.rules.credit")]
      : []),
    t("luchikey.lottery.rules.refund"),
  ];
}

/** 奖池卡底部可折叠的「赠送与抽奖规则」（默认收起） */
export function PoolRules({ pool }: { pool: LotteryPool }) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const lines = poolRuleLines(t, pool, poolRuleText(t, pool, i18n.language));
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="m-0">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded((value) => !value)}
          className="inline-flex items-center gap-1.5 rounded-full px-1 py-0.5 text-[12.5px] font-bold leading-[18px] text-[var(--lk-link)] hover:bg-[var(--lk-fill)] motion-safe:transition-colors"
        >
          {t("luchikey.lottery.rules.toggle")}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "lk-icon h-3.5 w-3.5 motion-safe:transition-transform",
              expanded && "rotate-180",
            )}
          />
        </button>
      </h3>
      {expanded && (
        <ul
          id={bodyId}
          className="m-0 flex list-disc flex-col gap-1 rounded-[var(--lk-radius-inner)] bg-[var(--lk-fill)] py-2.5 pe-3 ps-7 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
        >
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
