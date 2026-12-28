import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
  isImeComposing,
} from "@/components/luchikey/kit";
import { useMountedRef } from "@/hooks/useMountedRef";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { profileApi, type Profile } from "@/lib/api/relayProfile";
import { formatUsd } from "@/lib/luchikey/format";
import {
  isSignedOutError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import { cn } from "@/lib/utils";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  enqueueProfileWrite,
  isSameSessionTarget,
  isStaleProfileTargetError,
} from "../../account/accountQueries";
import { RowNote } from "../parts";
import { FieldError, describedBy } from "./NoteParts";
import {
  applyProfileChange,
  stopProfileRefetch,
  withNotify,
} from "./profileCache";
import {
  THRESHOLD_MAX_USD,
  parseThreshold,
  sameAmount,
  thresholdText,
  type ThresholdProblem,
} from "./threshold";

interface ThresholdFieldProps {
  profile: Profile;
  /** 站点默认的提醒金额（美元） */
  siteDefault: number;
  /** 输入框里还没保存的内容；null 是没在改（显示保存着的值） */
  draft: string | null;
  onDraftChange: (draft: string | null) => void;
  /** 上面那句「余额低于 $X 时…」的 id：读屏聚焦输入框时一起念 */
  sentenceId: string;
}

/**
 * 提醒金额：美元的输入框，失焦或回车时保存（值变了才发请求）；设过自己的金额时有「恢复默认」
 * （发 0，网关清掉自己的金额）。管理员设成按百分比时只读：用户存的是美元，存进去会被当成百分比。
 */
export function ThresholdField(props: ThresholdFieldProps) {
  const notify = props.profile.balanceNotify;
  if (notify.thresholdType === "percentage") {
    return (
      <PercentageThreshold percent={notify.threshold ?? props.siteDefault} />
    );
  }
  return <FixedThreshold {...props} />;
}

function PercentageThreshold({ percent }: { percent: number }) {
  const { t } = useTranslation();
  const formatted = Number(percent.toFixed(2));
  return (
    <div className="flex flex-col gap-1">
      <p className="lk-num m-0 text-[14px] font-bold leading-5 text-[var(--lk-ink-1)]">
        {t("luchikey.notify.threshold.percentage", {
          n: formatted,
        })}
      </p>
      <RowNote>{t("luchikey.notify.threshold.percentageHint")}</RowNote>
      <ContactSupportLink
        className="self-start"
        topic={t("luchikey.contact.topics.notifyPercentage")}
        detail={t("luchikey.notify.threshold.percentage", { n: formatted })}
        label={t("luchikey.notify.threshold.askSupport")}
      />
    </div>
  );
}

function FixedThreshold({
  profile,
  siteDefault,
  draft,
  onDraftChange,
  sentenceId,
}: ThresholdFieldProps) {
  const { t, i18n } = useTranslation();
  const ids = { input: useId(), help: useId(), error: useId() };
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocusToInput = useRef(false);
  const saved = profile.balanceNotify.threshold;
  const { saving, saveError, clearSaveError, save } = useThresholdSave();
  // 失焦、回车之后才说哪里不对（边打边说太早）；说过一次以后跟着输入更新
  const [checked, setChecked] = useState(false);

  // 保存着的值变了（刚保存成功、刷新后拿到网页上改过的）：输入框回到显示保存着的值。
  // 保存成功时不马上清草稿：新资料到之前框里还是刚填的字，不会闪回旧值
  useEffect(() => {
    onDraftChange(null);
    setChecked(false);
  }, [saved, onDraftChange]);

  // 键盘按「恢复默认」成功后按钮会消失：把焦点放回金额输入框，不掉回 <body>
  useEffect(() => {
    if (
      restoreFocusToInput.current &&
      saving === null &&
      saved === null &&
      (!document.activeElement || document.activeElement === document.body)
    ) {
      restoreFocusToInput.current = false;
      inputRef.current?.focus();
    } else if (saving === null) {
      restoreFocusToInput.current = false;
    }
  }, [saving, saved]);

  const text = draft ?? thresholdText(saved);
  const parsed = parseThreshold(text);
  const problem =
    checked && parsed.kind === "invalid"
      ? problemText(t, parsed.problem, i18n.language)
      : null;
  const error = problem ?? saveError;

  const commit = async () => {
    if (draft === null || saving !== null) return;
    const next = parseThreshold(draft);
    if (next.kind === "invalid") {
      setChecked(true);
      return;
    }
    const value = next.kind === "value" ? next.value : 0;
    // 没变（「空着」和「没设」也算没变）：不发请求，框里回到保存着的写法
    if (sameAmount(value, saved ?? 0)) {
      onDraftChange(null);
      setChecked(false);
      return;
    }
    await save(value, "amount");
  };

  const restoreDefault = async () => {
    if (saving !== null) return;
    restoreFocusToInput.current = true;
    await save(0, "default");
  };

  const revert = () => {
    onDraftChange(null);
    setChecked(false);
    clearSaveError();
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={ids.input} className={FIELD_LABEL_CLASS}>
        {t("luchikey.notify.threshold.label")}
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-[168px] max-w-full">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 start-3.5 flex items-center text-[14px] font-semibold text-[var(--lk-ink-3)]"
          >
            $
          </span>
          <Input
            ref={inputRef}
            id={ids.input}
            inputMode="decimal"
            autoComplete="off"
            className={cn(FIELD_CLASS, "lk-num ps-7")}
            placeholder={
              siteDefault > 0
                ? t("luchikey.notify.threshold.placeholder", {
                    amount: siteDefault.toFixed(2),
                  })
                : undefined
            }
            value={text}
            readOnly={saving !== null}
            aria-busy={saving !== null || undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy(
              sentenceId,
              error && ids.error,
              ids.help,
            )}
            onChange={(event) => {
              onDraftChange(event.target.value);
              clearSaveError();
            }}
            onBlur={() => void commit()}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void commit();
              } else if (event.key === "Escape" && draft !== null) {
                event.preventDefault();
                revert();
              }
            }}
          />
        </div>
        {saved !== null && (
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCcw}
            loading={saving === "default"}
            disabled={saving !== null}
            // 按下时不让输入框先失焦：失焦会先把框里的草稿存掉
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void restoreDefault()}
          >
            {t("luchikey.notify.threshold.restoreDefault")}
          </PillButton>
        )}
      </div>
      {error ? <FieldError id={ids.error}>{error}</FieldError> : null}
      <p
        id={ids.help}
        className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]"
      >
        {siteDefault > 0
          ? t("luchikey.notify.threshold.help", {
              amount: formatUsd(siteDefault, i18n.language),
            })
          : t("luchikey.notify.threshold.helpNoDefault")}
      </p>
    </div>
  );
}

function problemText(
  t: TFunction,
  problem: ThresholdProblem,
  locale: string,
): string {
  switch (problem) {
    case "negative":
      return t("luchikey.notify.threshold.errorNegative");
    case "decimals":
      return t("luchikey.notify.threshold.errorDecimals");
    case "tooLarge":
      return t("luchikey.notify.threshold.errorTooLarge", {
        amount: formatUsd(THRESHOLD_MAX_USD, locale),
      });
    default:
      return t("luchikey.notify.threshold.errorFormat");
  }
}

type SaveKind = "amount" | "default";

/**
 * 存提醒金额（0 是恢复站点默认值）。同一时间只发一个请求并排进资料写队列；失败的原因留在输入框下面，
 * 登录失效交给 `reportError`。
 */
function useThresholdSave() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const [saving, setSaving] = useState<SaveKind | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const mountedRef = useMountedRef();

  const save = async (value: number, kind: SaveKind): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(kind);
    setSaveError(null);
    const target = captureProfileTarget(queryClient);
    try {
      await enqueueProfileWrite(
        queryClient,
        async () => {
          await stopProfileRefetch(queryClient);
          const updated = await profileApi.update({
            balanceNotifyThreshold: value,
          });
          applyProfileChange(
            queryClient,
            updated,
            withNotify({ threshold: value > 0 ? value : null }),
            target,
          );
        },
        target,
      );
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.success(
        value > 0
          ? t("luchikey.notify.threshold.saved", {
              amount: formatUsd(value, i18n.language),
            })
          : t("luchikey.notify.threshold.restored"),
      );
    } catch (error) {
      if (
        isStaleProfileTargetError(error) ||
        !isSameSessionTarget(queryClient, target)
      ) {
        return;
      }
      reportError(error);
      if (mountedRef.current && !isSignedOutError(error)) {
        setSaveError(
          t("luchikey.notify.threshold.saveFailed", {
            reason: relayErrorMessage(t, error),
          }),
        );
      }
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setSaving(null);
    }
  };

  return {
    saving,
    saveError,
    clearSaveError: () => setSaveError(null),
    save,
  };
}
