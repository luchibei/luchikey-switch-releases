import { useTranslation } from "react-i18next";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FieldError,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MAX_QUOTA_USD } from "./editKeyForm";

const MAX_EXPIRY_DAYS = 3650;
const STRICT_DECIMAL_RE = /^\d+(?:\.\d+)?$/;

/** 新建 Key 时只属于某个输入框的出错（显示在框下面） */
export interface CreateKeyFieldErrors {
  name?: string;
  customKey?: string;
  quota?: string;
  expiry?: string;
  concurrencyLimit?: string;
  rateLimit5h?: string;
  rateLimit1d?: string;
  rateLimit7d?: string;
  ipWhitelist?: string;
  ipBlacklist?: string;
}

/** 空 = 不限（null）；不是非负的十进制数或超过上限 = "bad" */
export function parseOptionalNumber(
  raw: string,
  max: number = MAX_QUOTA_USD,
): number | null | "bad" {
  const value = raw.trim();
  if (!value) return null;
  if (!STRICT_DECIMAL_RE.test(value)) return "bad";
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed <= max ? parsed : "bad";
}

/** 有效期要是 1–3650 的整数天 */
export function isValidExpiryDays(days: number): boolean {
  return Number.isInteger(days) && days >= 1 && days <= MAX_EXPIRY_DAYS;
}

/** 名称、额度、有效期哪几个不对（一次全找出来，各自显示在框下面）；都对时是空对象 */
export function fieldErrorsFor(
  t: (key: string) => string,
  values: { name: string; quota: string; expiry: string },
): CreateKeyFieldErrors {
  const quota = parseOptionalNumber(values.quota);
  const expiry = parseOptionalNumber(values.expiry);
  return {
    ...(values.name ? {} : { name: t("luchikey.keys.needName") }),
    ...(quota === "bad" || (quota !== null && quota < 0)
      ? { quota: t("luchikey.keys.badQuota") }
      : {}),
    ...(expiry === "bad" || (expiry !== null && !isValidExpiryDays(expiry))
      ? { expiry: t("luchikey.keys.badExpiry") }
      : {}),
  };
}

/** 出错说明的 id：输入框用 aria-describedby 指向它 */
export const fieldErrorId = (inputId: string) => `${inputId}-error`;

/** 输入框出错时要带的属性：红边（上游 fieldClass 认 aria-invalid）+ 读屏念出原因 */
export function invalidProps(inputId: string, error: string | undefined) {
  return {
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? fieldErrorId(inputId) : undefined,
  };
}

/** 「更多选项」里的额度上限输入框 */
export function CreateKeyQuotaField({
  id,
  quota,
  error,
  onQuotaChange,
}: {
  id: string;
  quota: string;
  error?: string;
  onQuotaChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {t("luchikey.keys.createQuota")}
      </Label>
      <Input
        id={id}
        inputMode="decimal"
        className={FIELD_CLASS}
        placeholder={t("luchikey.keys.createQuotaPlaceholder")}
        value={quota}
        onChange={(event) => onQuotaChange(event.target.value)}
        {...invalidProps(id, error)}
      />
      {error && <FieldError id={fieldErrorId(id)}>{error}</FieldError>}
      <p className="m-0 text-badge font-normal leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.keys.createQuota1to1Hint")}
      </p>
    </div>
  );
}
