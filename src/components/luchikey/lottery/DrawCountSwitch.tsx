import { useTranslation } from "react-i18next";
import {
  SegmentedSwitch,
  type SegmentedOption,
} from "@/components/luchikey/kit";
import { DRAW_COUNTS, isDrawCount, type DrawCount } from "./drawBatch";

const COUNT_LABEL_KEYS: Record<DrawCount, string> = {
  1: "luchikey.lottery.count.single",
  3: "luchikey.lottery.count.three",
  5: "luchikey.lottery.count.five",
};

export interface DrawCountSwitchProps {
  value: DrawCount;
  onChange: (count: DrawCount) => void;
  /** 还能抽几次：不够的档位禁用，说明原因（悬停提示 + 读屏念的按钮名字） */
  available: number;
  /** 抽奖进行中、有待确认的一批时整组禁用 */
  disabled: boolean;
}

/** 单抽 / 3 连 / 5 连（每个奖池各记各的选择） */
export function DrawCountSwitch({
  value,
  onChange,
  available,
  disabled,
}: DrawCountSwitchProps) {
  const { t } = useTranslation();
  const options: readonly SegmentedOption<string>[] = DRAW_COUNTS.map(
    (count) => {
      const short = available < count;
      const label = t(COUNT_LABEL_KEYS[count]);
      if (!short) return { value: String(count), label };
      const reason = t("luchikey.lottery.needCount", { count });
      return {
        value: String(count),
        label,
        // 禁用的按钮键盘走不到：原因接在读屏念的名字后面（「5 连，可抽次数不足 5 次」），
        // 鼠标悬停另有提示
        ariaLabel: `${label}${t("luchikey.lottery.countBlocked", { reason })}`,
        disabled: true,
        title: reason,
      };
    },
  );
  return (
    <SegmentedSwitch
      options={options}
      value={String(value)}
      onChange={(next) => {
        const count = Number(next);
        if (isDrawCount(count)) onChange(count);
      }}
      ariaLabel={t("luchikey.lottery.drawCount")}
      size="md"
      // 描边款：选中的次数不和旁边藏青的「抽奖」主按钮长得一样
      tone="outline"
      disabled={disabled}
    />
  );
}
