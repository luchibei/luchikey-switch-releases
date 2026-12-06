import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, KeyRound } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FieldError,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  relayAccountApi,
  type RelayApiKey,
  type RelayGroup,
} from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { toast } from "@/lib/toast";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { ApplyKeyStep } from "./ApplyKeyStep";
import {
  CreateKeyLimitFields,
  fieldErrorId,
  fieldErrorsFor,
  invalidProps,
  isValidExpiryDays,
  parseOptionalNumber,
  type CreateKeyFieldErrors,
} from "./CreateKeyLimitFields";
import { ExtraGroupsPicker, unavailableGroupIds } from "./ExtraGroupsPicker";
import { GroupSelector } from "./GroupSelector";
import { formatGroupRateLabel } from "./groupLabel";

const MAX_NAME_LENGTH = 100;

interface CreateKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: RelayGroup[];
  groupsLoading?: boolean;
  groupRates?: RelayGroupRates;
  initialGroupId?: number | null;
  /** 建好之后（刷新列表） */
  onCreated: () => void;
}

/** 新建 Key → 问「用于哪些工具」→ 写配置并切到中转站。 */
export function CreateKeyDialog({
  open,
  onOpenChange,
  groups,
  groupsLoading = false,
  groupRates,
  initialGroupId,
  onCreated,
}: CreateKeyDialogProps) {
  const { t } = useTranslation();
  const [created, setCreated] = useState<RelayApiKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (open) {
      setCreated(null);
      setApplying(false);
    }
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && (submitting || applying)) return;
        if (!next) {
          setCreated(null);
          setApplying(false);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent
        className={created ? NARROW_DIALOG_CLASS : "max-w-[620px]"}
        data-testid="lk-create-key-dialog"
      >
        {created ? (
          <ApplyKeyStep
            apiKey={created}
            groups={groups}
            onApplyingChange={setApplying}
            onDone={() => onOpenChange(false)}
          />
        ) : (
          <FormStep
            groups={groups}
            groupsLoading={groupsLoading}
            groupRates={groupRates}
            initialGroupId={initialGroupId}
            onCancel={() => onOpenChange(false)}
            onSubmittingChange={setSubmitting}
            onCreated={(key) => {
              setCreated(key);
              onCreated();
              toast.success(t("luchikey.keys.created", { name: key.name }));
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function FormStep({
  groups,
  groupsLoading = false,
  groupRates,
  initialGroupId,
  onCancel,
  onSubmittingChange,
  onCreated,
}: {
  groups: RelayGroup[];
  groupsLoading?: boolean;
  groupRates?: RelayGroupRates;
  initialGroupId?: number | null;
  onCancel: () => void;
  onSubmittingChange?: (busy: boolean) => void;
  onCreated: (key: RelayApiKey) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const ids = {
    name: useId(),
    quota: useId(),
    expiry: useId(),
    morePanel: useId(),
  };
  const [name, setName] = useState("");
  const [groupId, setGroupId] = useState<string>(() => {
    if (initialGroupId && groups.some((group) => group.id === initialGroupId)) {
      return String(initialGroupId);
    }
    return groups.length === 1 ? String(groups[0].id) : "";
  });
  // 「同时使用其他分组」（可选）
  const [extraGroupIds, setExtraGroupIds] = useState<number[]>([]);
  const [quota, setQuota] = useState("");
  const [expiry, setExpiry] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  // 整张表单的出错（没选分组、其他分组停用了、创建失败）：显示在按钮正上方
  const [error, setError] = useState<string | null>(null);
  // 只属于某个输入框的出错：显示在那个框下面，提交时聚焦第一个出错的框
  const [fieldErrors, setFieldErrors] = useState<CreateKeyFieldErrors>({});
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // 「更多选项」要先展开、框渲染出来以后才能聚焦：放在提交后的这一轮渲染之后
  useEffect(() => {
    if (!focusTarget) return;
    document.getElementById(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);
  const clearFieldError = (field: keyof CreateKeyFieldErrors) =>
    setFieldErrors((current) =>
      current[field] ? { ...current, [field]: undefined } : current,
    );
  useEffect(() => {
    onSubmittingChange?.(submitting);
    return () => onSubmittingChange?.(false);
  }, [submitting, onSubmittingChange]);
  // 分组列表晚于对话框到达时（从别处点「新建 Key」过来）：只有一个分组就替用户选上
  useEffect(() => {
    if (groupId) return;
    if (initialGroupId && groups.some((group) => group.id === initialGroupId)) {
      setGroupId(String(initialGroupId));
    } else if (groups.length === 1) {
      setGroupId(String(groups[0].id));
    }
  }, [groupId, groups, initialGroupId]);

  const selectedGroup = useMemo(
    () => groups.find((group) => String(group.id) === groupId) ?? null,
    [groups, groupId],
  );

  const quickNameChips = useMemo(() => {
    const list: string[] = [];
    if (selectedGroup?.name.trim()) {
      list.push(selectedGroup.name.trim());
    }
    list.push(
      t("luchikey.keys.quickNamePersonal"),
      t("luchikey.keys.quickNameWork"),
    );
    return Array.from(new Set(list));
  }, [selectedGroup, t]);

  const advancedBadges = useMemo(() => {
    const badges: string[] = [];
    if (extraGroupIds.length > 0) {
      badges.push(
        t("luchikey.keys.extraCountBadge", { n: extraGroupIds.length }),
      );
    }
    if (quota.trim()) {
      badges.push(t("luchikey.keys.quotaSetBadge"));
    }
    const parsedDays = parseOptionalNumber(expiry);
    if (
      parsedDays !== null &&
      parsedDays !== "bad" &&
      isValidExpiryDays(parsedDays)
    ) {
      badges.push(t("luchikey.keys.expirySetBadge", { days: parsedDays }));
    }
    return badges;
  }, [extraGroupIds.length, quota, expiry, t]);

  // 同一份表单（内容没改）再点一次用同一个幂等键：上次其实建成了、只是回应超时，也不会建两把
  const requestId = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 表单内容变了才换新键
    [name, groupId, extraGroupIds, quota, expiry],
  );

  const submit = async () => {
    if (submitting || inFlightRef.current) return;
    if (!groupId) return setError(t("luchikey.keys.needGroup"));
    const effectiveName = name.trim() || selectedGroup?.name.trim() || "";
    const nextFieldErrors = fieldErrorsFor(t, {
      name: effectiveName,
      quota,
      expiry,
    });
    setFieldErrors(nextFieldErrors);
    // 额度、有效期在「更多选项」里：出错时展开，免得错误藏在收起的面板里
    if (nextFieldErrors.quota || nextFieldErrors.expiry) setMoreOpen(true);
    // 勾着的其他分组在这期间停用了（分组列表刷新过）：先去掉并自动展开面板让用户可移除
    if (unavailableGroupIds(extraGroupIds, groups).length > 0) {
      setMoreOpen(true);
      return setError(t("luchikey.extraGroups.unavailableHint"));
    }
    const firstInvalid = (["name", "quota", "expiry"] as const).find(
      (field) => nextFieldErrors[field],
    );
    if (firstInvalid) {
      setError(null);
      setFocusTarget(ids[firstInvalid]);
      return;
    }
    const quotaValue = parseOptionalNumber(quota);
    const expiryValue = parseOptionalNumber(expiry);
    // 上面已经按同样的规则校验过，走不到这里；只为把类型收窄成数字
    if (quotaValue === "bad" || expiryValue === "bad") return;
    setError(null);
    inFlightRef.current = true;
    setSubmitting(true);
    const target = captureProfileTarget(queryClient);
    try {
      const primary = Number(groupId);
      const extras = extraGroupIds.filter((id) => id !== primary);
      const key = await relayAccountApi.createKey({
        name: effectiveName,
        groupId: primary,
        groupIds: extras.length > 0 ? [primary, ...extras] : null,
        quota: quotaValue,
        expiresInDays: expiryValue,
        requestId,
      });
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      onCreated(key);
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setError(
        t("luchikey.keys.createFailed", { error: relayErrorMessage(t, err) }),
      );
      reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogHeading
        icon={KeyRound}
        title={t("luchikey.keys.createTitle")}
        description={t("luchikey.keys.createGroupHint")}
      />
      <div className="flex max-h-[min(70vh,580px)] flex-col gap-3 overflow-y-auto px-7 py-2.5">
        <fieldset
          disabled={submitting}
          role="presentation"
          className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
        >
          <div className="flex flex-col gap-1.5">
            <Label className={FIELD_LABEL_CLASS}>
              {t("luchikey.keys.createGroup")}
            </Label>
            <GroupSelector
              groups={groups}
              value={groupId}
              groupRates={groupRates}
              loading={groupsLoading}
              disabled={submitting}
              listMaxHeightClass="max-h-none"
              onChange={(value) => {
                setGroupId(value);
                // 选成主分组的那个不再算「其他分组」
                setExtraGroupIds((current) =>
                  current.filter((id) => String(id) !== value),
                );
                setError(null);
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.name} className={FIELD_LABEL_CLASS}>
              {t("luchikey.keys.createName")}
            </Label>
            <Input
              id={ids.name}
              maxLength={MAX_NAME_LENGTH}
              className={FIELD_CLASS}
              placeholder={
                selectedGroup
                  ? t("luchikey.keys.createNameAutoPlaceholder", {
                      group: selectedGroup.name,
                    })
                  : t("luchikey.keys.createNamePlaceholder")
              }
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                clearFieldError("name");
              }}
              {...invalidProps(ids.name, fieldErrors.name)}
            />
            {fieldErrors.name && (
              <FieldError id={fieldErrorId(ids.name)}>
                {fieldErrors.name}
              </FieldError>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              {quickNameChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => {
                    setName(chip);
                    clearFieldError("name");
                  }}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium motion-safe:transition-colors",
                    name.trim() === chip
                      ? "border-[var(--lk-link)] bg-[var(--lk-selected)] text-[var(--lk-ink-1)]"
                      : "border-[var(--lk-line)] bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:border-[var(--lk-line-strong)] hover:text-[var(--lk-ink-1)]",
                  )}
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>

          <div className="lk-panel p-1.5">
            <button
              type="button"
              aria-expanded={moreOpen}
              aria-controls={ids.morePanel}
              onClick={() => setMoreOpen((open) => !open)}
              className="flex w-full items-center justify-between gap-2 rounded-[14px] px-3 py-2 text-start text-[13px] font-bold text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill)]"
            >
              <span className="min-w-0 truncate">
                {t("luchikey.keys.moreOptions")}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {!moreOpen &&
                  advancedBadges.map((badge) => (
                    <span
                      key={badge}
                      className="rounded-full bg-[var(--lk-selected)] px-2 py-0.5 text-[11px] font-semibold text-[var(--lk-ink-1)]"
                    >
                      {badge}
                    </span>
                  ))}
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    "lk-icon h-4 w-4 text-[var(--lk-ink-icon)] motion-safe:transition-transform",
                    moreOpen && "rotate-180",
                  )}
                />
              </span>
            </button>

            {moreOpen && (
              <div
                id={ids.morePanel}
                className="flex flex-col gap-3.5 px-3 pb-3 pt-2"
              >
                {groupId && (groups.length > 1 || extraGroupIds.length > 0) && (
                  <ExtraGroupsPicker
                    primaryId={Number(groupId)}
                    value={extraGroupIds}
                    onChange={setExtraGroupIds}
                    groups={groups}
                    groupRates={groupRates}
                    disabled={submitting}
                  />
                )}
                <CreateKeyLimitFields
                  ids={ids}
                  quota={quota}
                  expiry={expiry}
                  errors={fieldErrors}
                  onQuotaChange={(value) => {
                    setQuota(value);
                    clearFieldError("quota");
                  }}
                  onExpiryChange={(value) => {
                    setExpiry(value);
                    clearFieldError("expiry");
                  }}
                />
              </div>
            )}
          </div>
        </fieldset>
      </div>
      <DialogActions error={error}>
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <p className="m-0 min-w-0 flex-1 truncate text-[12px] text-[var(--lk-ink-3)]">
            {selectedGroup ? (
              <span className="font-medium text-[var(--lk-ink-2)]">
                {t("luchikey.keys.groupSelected", {
                  name: selectedGroup.name,
                  rate: formatGroupRateLabel(t, selectedGroup, groupRates),
                })}
              </span>
            ) : (
              t("luchikey.keys.groupNoneSelected")
            )}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <PillButton
              variant="muted"
              disabled={submitting}
              onClick={onCancel}
            >
              {t("luchikey.keys.cancel")}
            </PillButton>
            {/* 没选分组时不能点：左边那行已经写着「请先选择一个分组」 */}
            <PillButton type="submit" loading={submitting} disabled={!groupId}>
              {submitting
                ? t("luchikey.keys.creating")
                : t("luchikey.keys.createSubmit")}
            </PillButton>
          </div>
        </div>
      </DialogActions>
    </form>
  );
}
