/** 上次充值的金额和方式（本机记一下，下次默认选上）。券不记：券用一次就没了。 */
const LAST_CHOICE_KEY = "luchikey-topup-last";

interface LastChoice {
  amount: string;
  method: string;
}

export function readLastChoice(): LastChoice | null {
  try {
    const raw = localStorage.getItem(LAST_CHOICE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastChoice>;
    return typeof parsed.amount === "string" &&
      typeof parsed.method === "string"
      ? { amount: parsed.amount, method: parsed.method }
      : null;
  } catch {
    return null;
  }
}

export function saveLastChoice(choice: LastChoice): void {
  try {
    localStorage.setItem(LAST_CHOICE_KEY, JSON.stringify(choice));
  } catch {
    // 记不住只是下次要重选
  }
}
