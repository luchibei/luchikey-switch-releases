import { useTranslation } from "react-i18next";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FieldError,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fieldErrorId, invalidProps } from "./CreateKeyLimitFields";

export interface KeyLimitInputValues {
  concurrencyLimit: string;
  rateLimit5h: string;
  rateLimit1d: string;
  rateLimit7d: string;
  ipWhitelist: string;
  ipBlacklist: string;
}

export interface KeyLimitInputIds {
  concurrencyLimit: string;
  rateLimit5h: string;
  rateLimit1d: string;
  rateLimit7d: string;
  ipWhitelist: string;
  ipBlacklist: string;
}

export type KeyLimitInputErrors = Partial<
  Record<keyof KeyLimitInputValues, string>
>;

/** 并发上限、5h/1d/7d 花费上限与 IP 白/黑名单输入框（新建 Key 与编辑 Key 共用） */
export function KeyLimitInputs({
  ids,
  values,
  errors = {},
  disabled = false,
  onChange,
}: {
  ids: KeyLimitInputIds;
  values: KeyLimitInputValues;
  errors?: KeyLimitInputErrors;
  disabled?: boolean;
  onChange: <K extends keyof KeyLimitInputValues>(
    field: K,
    value: KeyLimitInputValues[K],
  ) => void;
}) {
  const { t } = useTranslation();

  const numericFields: Array<{
    field: "concurrencyLimit" | "rateLimit5h" | "rateLimit1d" | "rateLimit7d";
    label: string;
    mode: "numeric" | "decimal";
  }> = [
    {
      field: "concurrencyLimit",
      label: t("luchikey.keyEdit.concurrency"),
      mode: "numeric",
    },
    {
      field: "rateLimit5h",
      label: t("luchikey.keyEdit.rate5h"),
      mode: "decimal",
    },
    {
      field: "rateLimit1d",
      label: t("luchikey.keyEdit.rate1d"),
      mode: "decimal",
    },
    {
      field: "rateLimit7d",
      label: t("luchikey.keyEdit.rate7d"),
      mode: "decimal",
    },
  ];

  const ipFields: Array<{
    field: "ipWhitelist" | "ipBlacklist";
    label: string;
    rows: number;
  }> = [
    {
      field: "ipWhitelist",
      label: t("luchikey.keyEdit.ipWhitelist"),
      rows: 3,
    },
    {
      field: "ipBlacklist",
      label: t("luchikey.keyEdit.ipBlacklist"),
      rows: 3,
    },
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 min-[520px]:grid-cols-2">
        {numericFields.map(({ field, label, mode }) => (
          <div key={field} className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={ids[field]} className={FIELD_LABEL_CLASS}>
              {label}
            </Label>
            <Input
              id={ids[field]}
              inputMode={mode}
              disabled={disabled}
              className={FIELD_CLASS}
              placeholder={t("luchikey.keyEdit.unlimited")}
              value={values[field]}
              onChange={(event) => onChange(field, event.target.value)}
              {...invalidProps(ids[field], errors[field])}
            />
            {errors[field] && (
              <FieldError id={fieldErrorId(ids[field])}>
                {errors[field]}
              </FieldError>
            )}
          </div>
        ))}
      </div>
      {ipFields.map(({ field, label, rows }) => (
        <div key={field} className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={ids[field]} className={FIELD_LABEL_CLASS}>
            {label}
          </Label>
          <Textarea
            id={ids[field]}
            rows={rows}
            disabled={disabled}
            className="rounded-[14px] font-mono text-[12.5px]"
            placeholder={t("luchikey.keyEdit.ipPlaceholder")}
            value={values[field]}
            onChange={(event) => onChange(field, event.target.value)}
            {...invalidProps(ids[field], errors[field])}
          />
          {errors[field] && (
            <FieldError id={fieldErrorId(ids[field])}>
              {errors[field]}
            </FieldError>
          )}
        </div>
      ))}
    </div>
  );
}
