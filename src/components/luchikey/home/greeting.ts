import { useTranslation } from "react-i18next";
import type { RelayAccountUser } from "@/lib/api/relayAccount";

/** 首页页头的问候按本机时间分三段：5 点起「上午好」、12 点起「下午好」、18 点起「晚上好」 */
const GREETING_START_HOURS = {
  morning: 5,
  afternoon: 12,
  evening: 18,
} as const;

type GreetingPart = keyof typeof GREETING_START_HOURS;

const GREETING_KEYS: Record<GreetingPart, string> = {
  morning: "luchikey.home.greetingMorning",
  afternoon: "luchikey.home.greetingAfternoon",
  evening: "luchikey.home.greetingEvening",
};

/** 0–23 点属于哪一段（凌晨算晚上） */
export function greetingPartOf(hour: number): GreetingPart {
  if (
    hour >= GREETING_START_HOURS.morning &&
    hour < GREETING_START_HOURS.afternoon
  ) {
    return "morning";
  }
  if (
    hour >= GREETING_START_HOURS.afternoon &&
    hour < GREETING_START_HOURS.evening
  ) {
    return "afternoon";
  }
  return "evening";
}

/** 问候里怎么称呼：有用户名用用户名，没有就用邮箱 @ 前面那段；没登录时为空 */
export function greetingNameOf(
  user: Pick<RelayAccountUser, "email" | "username"> | null | undefined,
): string {
  const username = user?.username?.trim() ?? "";
  if (username) return username;
  const email = user?.email?.trim() ?? "";
  const at = email.lastIndexOf("@");
  return at >= 0 ? email.slice(0, at) : email;
}

/** 页头副标题：「下午好，smoke」；没登录时只有问候 */
export function useHomeGreeting(
  user: Pick<RelayAccountUser, "email" | "username"> | null | undefined,
): string {
  const { t } = useTranslation();
  const greeting = t(GREETING_KEYS[greetingPartOf(new Date().getHours())]);
  const name = greetingNameOf(user);
  return name ? t("luchikey.home.greetingNamed", { greeting, name }) : greeting;
}
