import { useTranslation } from "react-i18next";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FieldError,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  EXPIRY_PRESETS,
  MAX_EXPIRY_DAYS,
  extendFrom,
  formatExpiryDisplay,
  fromLocalInput,
  toLocalInput,
} from "./expiryModel";

export type CreateExpiryMode = "never" | "7" | "30" | "90" | "custom";

export interface ResolvedCreateExpiry {
  days: number | null;
  expiresAt: string | null;
  error?: string;
  previewIso?: string;
}

export function resolveCreateExpiry(
  mode: CreateExpiryMode,
  customAt: string,
  t: (key: string) => string,
  now = Date.now(),
): ResolvedCreateExpiry {
  if (mode === "never") return { days: null, expiresAt: null };
  if (mode !== "custom") return { days: Number(mode), expiresAt: null };
  const iso = fromLocalInput(customAt);
  if (!iso || Date.parse(iso) <= now) {
    return {
      days: null,
      expiresAt: null,
      error: t("luchikey.keyTools.expiry.mustBeFuture"),
    };
  }
  if (Date.parse(iso) - now > MAX_EXPIRY_DAYS * 86_400_000) {
    return {
      days: null,
      expiresAt: null,
      error: t("luchikey.keyTools.expiry.tooFar"),
    };
  }
  return {
    days: null,
    expiresAt: iso,
    previewIso: iso,
  };
}

export function CreateExpiryField({
  id,
  mode,
  customAt,
  error,
  disabled = false,
  onModeChange,
  onCustomAtChange,
}: {
  id: string;
  mode: CreateExpiryMode;
  customAt: string;
  error?: string;
  disabled?: boolean;
  onModeChange: (mode: CreateExpiryMode) => void;
  onCustomAtChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const now = Date.now();
  const resolved =
    mode === "custom" ? resolveCreateExpiry(mode, customAt, t, now) : null;
  const previewDisplay = resolved?.previewIso
    ? formatExpiryDisplay(resolved.previewIso, now)
    : null;

  return (
    <div className="flex flex-col gap-1.5">
      <Label
        htmlFor={mode === "custom" ? id : undefined}
        className={FIELD_LABEL_CLASS}
      >
        {t("luchikey.keys.createExpiry")}
      </Label>
      <div className="overflow-x-auto">
        <SegmentedSwitch
          ariaLabel={t("luchikey.keyTools.expiry.presetsLabel")}
          value={mode}
          disabled={disabled}
          onChange={(value) => onModeChange(value as CreateExpiryMode)}
          options={[
            {
              value: "never",
              label: t("luchikey.keyTools.expiry.presetNever"),
            },
            ...EXPIRY_PRESETS.map((days) => ({
              value: String(days),
              label: t("luchikey.keyTools.expiry.presetDays", { days }),
            })),
            {
              value: "custom",
              label: t("luchikey.keyTools.expiry.presetCustom"),
            },
          ]}
          className="w-max"
        />
      </div>
      {mode === "custom" && (
        <div className="flex flex-col gap-1">
          <Input
            id={id}
            type="datetime-local"
            step={60}
            disabled={disabled}
            min={toLocalInput(new Date(now + 60_000).toISOString())}
            max={toLocalInput(
              new Date(now + MAX_EXPIRY_DAYS * 86_400_000).toISOString(),
            )}
            className={FIELD_CLASS}
            value={customAt}
            onChange={(event) => onCustomAtChange(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
          />
          {error ? (
            <FieldError id={`${id}-error`}>{error}</FieldError>
          ) : (
            previewDisplay && (
              <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                {t("luchikey.keyTools.expiry.createExactNote", {
                  datetime: previewDisplay.full,
                })}
              </p>
            )
          )}
        </div>
      )}
    </div>
  );
}

export function EditExpiryField({
  id,
  neverId,
  expiryAt,
  neverExpires,
  currentExpiresAt,
  disabled = false,
  onExpiryAtChange,
  onNeverExpiresChange,
}: {
  id: string;
  neverId: string;
  expiryAt: string;
  neverExpires: boolean;
  currentExpiresAt: string | null;
  disabled?: boolean;
  onExpiryAtChange: (value: string) => void;
  onNeverExpiresChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const currentDisplay = currentExpiresAt
    ? formatExpiryDisplay(currentExpiresAt)
    : null;

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {t("luchikey.keyEdit.expiry")}
      </Label>
      <Input
        id={id}
        type="datetime-local"
        step={60}
        className={FIELD_CLASS}
        disabled={disabled || neverExpires}
        value={expiryAt}
        onChange={(event) => onExpiryAtChange(event.target.value)}
      />
      <label
        htmlFor={neverId}
        className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-[var(--lk-ink-1)]"
      >
        <Checkbox
          id={neverId}
          checked={neverExpires}
          disabled={disabled}
          onCheckedChange={(checked) => onNeverExpiresChange(checked === true)}
        />
        {t("luchikey.keyEdit.neverExpires")}
      </label>
      <div className="flex flex-wrap gap-1.5">
        {EXPIRY_PRESETS.map((days) => (
          <PillButton
            key={days}
            type="button"
            variant="soft"
            size="sm"
            disabled={disabled}
            onClick={() => {
              onNeverExpiresChange(false);
              onExpiryAtChange(
                toLocalInput(extendFrom(currentExpiresAt, days)),
              );
            }}
          >
            {t("luchikey.keyTools.expiry.extend", { days })}
          </PillButton>
        ))}
      </div>
      <p
        className={cn(
          "m-0 text-[12px] leading-4",
          currentDisplay?.expired
            ? "font-medium text-[var(--lk-danger-fg)]"
            : "text-[var(--lk-ink-3)]",
        )}
      >
        {!currentDisplay
          ? t("luchikey.keyTools.expiry.currentNever")
          : currentDisplay.expired
            ? t("luchikey.keyTools.expiry.expiredAt", {
                datetime: currentDisplay.full,
              })
            : t("luchikey.keyTools.expiry.current", {
                datetime: currentDisplay.full,
              })}
      </p>
    </div>
  );
}
