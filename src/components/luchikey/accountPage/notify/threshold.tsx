import type { Profile } from "@/lib/api/relayProfile";

/*
 * 提醒金额（美元）：输入框里的字怎么认、存着的值怎么写回输入框、现在实际按多少提醒。
 * 算法和网关一致（`balance_notify_service.go` 的 resolveUserEffectiveThreshold）。
 */

/** 最多填多少美元：网关不设上限，再大的数多半是手误 */
export const THRESHOLD_MAX_USD = 100_000;
/** 金额最多几位小数（到分） */
const MAX_DECIMALS = 2;
const CENTS = 10 ** MAX_DECIMALS;

/** 整数、带小数点的数（`12.`、`.5` 也认）；正负号、千分位、科学计数法都不认 */
const AMOUNT_PATTERN = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
// 中文输入法常打出全角数字、全角句点和「。」：先换成半角再认
const FULL_WIDTH_DIGIT = /[０-９]/g;
const FULL_WIDTH_OFFSET = 0xfee0;
const DECIMAL_MARKS = /[．。]/g;
/** 输入框前面已经印了 $，用户再打一个也认 */
const LEADING_CURRENCY = /^[\s$＄]+/;
const MINUS_SIGNS = /^[-－]/;

export type ThresholdProblem = "format" | "negative" | "tooLarge" | "decimals";

export type ThresholdInput =
  | { kind: "empty" }
  | { kind: "value"; value: number }
  | { kind: "invalid"; problem: ThresholdProblem };

function invalid(problem: ThresholdProblem): ThresholdInput {
  return { kind: "invalid", problem };
}

function normalize(text: string): string {
  return text
    .replace(FULL_WIDTH_DIGIT, (digit) =>
      String.fromCharCode(digit.charCodeAt(0) - FULL_WIDTH_OFFSET),
    )
    .replace(DECIMAL_MARKS, ".")
    .replace(LEADING_CURRENCY, "")
    .trim();
}

/** 认输入框里的字：空着、一个合法的金额，或者哪里不对 */
export function parseThreshold(text: string): ThresholdInput {
  const cleaned = normalize(text);
  if (cleaned === "") return { kind: "empty" };
  const negative = MINUS_SIGNS.test(cleaned);
  const digits = negative ? cleaned.slice(1).trim() : cleaned;
  if (!AMOUNT_PATTERN.test(digits)) return invalid("format");
  // 负数单独说：比「格式不对」清楚
  if (negative) return invalid("negative");
  const fraction = digits.split(".")[1] ?? "";
  if (fraction.length > MAX_DECIMALS) return invalid("decimals");
  const value = Number(digits);
  if (!Number.isFinite(value)) return invalid("format");
  if (value > THRESHOLD_MAX_USD) return invalid("tooLarge");
  return { kind: "value", value };
}

/** 存着的值写回输入框：没设是空；去掉浮点的尾巴（12.5，不是 12.500000001） */
export function thresholdText(value: number | null): string {
  return value === null ? "" : String(Number(value.toFixed(MAX_DECIMALS)));
}

/** 按分比较两个金额（浮点数直接比会差一点点） */
export function sameAmount(a: number, b: number): boolean {
  return Math.round(a * CENTS) === Math.round(b * CENTS);
}

/** 输入框里的草稿折成自己设的金额：空和 0 是「用站点默认值」（null）；打错了按保存着的算 */
function ownThreshold(draft: string | null, saved: number | null) {
  if (draft === null) return saved;
  const parsed = parseThreshold(draft);
  if (parsed.kind === "invalid") return saved;
  return parsed.kind === "value" && parsed.value > 0 ? parsed.value : null;
}

/**
 * 现在实际按多少美元提醒：自己设的优先，没设用站点默认值；0 或更小是不提醒。
 * 管理员设成按百分比时是累计充值 × 百分比（还没充过值时网关直接把这个数当美元用）。
 * `draft` 是输入框里还没保存的内容：合法的话按它算，句子跟着输入变。
 */
export function effectiveThreshold(
  notify: Profile["balanceNotify"],
  siteDefault: number,
  totalRecharged: number,
  draft: string | null,
): number {
  if (notify.thresholdType === "percentage") {
    const percent = notify.threshold ?? siteDefault;
    return totalRecharged > 0 ? (totalRecharged * percent) / 100 : percent;
  }
  return ownThreshold(draft, notify.threshold) ?? siteDefault;
}
