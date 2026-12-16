import { useTranslation } from "react-i18next";
import type { StatusTone } from "@/components/luchikey/kit";

/*
 * 安全记录里网关给的几个代号（范围、处理方式）换成给人看的话，时间按界面语言显示。
 * 认不出的代号（网关以后加的）原样显示，不显示成空白。
 */

const SCOPE_KEYS: Readonly<Record<string, string>> = {
  session: "luchikey.securityRecords.scopes.session",
  user: "luchikey.securityRecords.scopes.user",
  request: "luchikey.securityRecords.scopes.request",
};

const ACTION_KEYS: Readonly<Record<string, string>> = {
  block: "luchikey.securityRecords.actions.block",
  route: "luchikey.securityRecords.actions.route",
  record: "luchikey.securityRecords.actions.record",
  observe: "luchikey.securityRecords.actions.observe",
  none: "luchikey.securityRecords.actions.none",
};

/** 拒绝最重（橙），转受限分组次之（黄），还没到阈值是提醒（蓝），只观察灰，没限制绿 */
const ACTION_TONES: Readonly<Record<string, StatusTone>> = {
  block: "exhausted",
  route: "warn",
  record: "info",
  observe: "off",
  none: "ok",
};

/** 只认表里自己的键：网关的值碰巧是 `constructor` 这类原型上的名字时不能取到函数 */
function lookup<T>(
  table: Readonly<Record<string, T>>,
  value: string,
): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, value)
    ? table[value]
    : undefined;
}

export function actionTone(action: string): StatusTone {
  return lookup(ACTION_TONES, action) ?? "off";
}

/** 年月日 时:分（按界面语言、本机时区）；没有时 null，认不出的原样给 */
function formatRecordTime(value: string | null, locale: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** 范围、处理方式、时间的显示文字 */
export function useSecurityLabels() {
  const { t, i18n } = useTranslation();
  const noValue = t("luchikey.securityRecords.noValue");
  const label = (table: Readonly<Record<string, string>>, value: string) => {
    const key = lookup(table, value);
    return key ? t(key) : value || noValue;
  };
  return {
    scope: (scope: string) => label(SCOPE_KEYS, scope),
    action: (action: string) => label(ACTION_KEYS, action),
    time: (value: string | null) => formatRecordTime(value, i18n.language),
    noValue,
  };
}
