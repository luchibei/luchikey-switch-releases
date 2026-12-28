import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, RotateCcw, RotateCw, TriangleAlert } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  PillButton,
  SegmentedSwitch,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import {
  MAX_ALLOWED_MODEL_BYTES,
  MAX_ALLOWED_MODELS,
  keyEditApi,
} from "@/lib/api/relayKeyEdit";
import type { RelayAppId } from "@/config/edition";
import { formatUsd } from "@/lib/luchikey/format";
import {
  isInactiveKeyStatus,
  relayBaseUrlFor,
  supportedTools,
} from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import {
  useRelayAccount,
  useRelayErrorReporter,
} from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import {
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
  useRelayDashboard,
} from "../account/queries";
import { extendFrom, toLocalInput } from "./expiryModel";
import {
  formValuesFromKey,
  groupsChanged,
  hasAnyWindowAtWarn,
  keyUpdateFromForm,
  MAX_KEY_NAME_LENGTH,
  type KeyFormValues,
} from "./editKeyForm";
import { AllowedModelsPicker } from "./AllowedModelsPicker";
import { EditKeyMoreSettings } from "./EditKeyMoreSettings";
import { EditKeyRecoverNotice } from "./EditKeyRecoverNotice";
import { ExtraGroupsPicker, unavailableGroupIds } from "./ExtraGroupsPicker";
import { EditExpiryField } from "./ExpiryField";
import { GroupSelector } from "./GroupSelector";
import type { KeyQueuePolicy } from "./keyDetailsModel";
import { effectiveKeyStatus } from "./keyListModel";
import { canResetQuota, keyStatusPillTone, keyStatusText } from "./keyRowModel";
import { LimitUsageLine } from "./LimitUsageLine";
import { ResetKeyUsageDialog } from "./ResetKeyUsageDialog";
import type { ResetUsageKind } from "./useResetKeyUsage";

interface EditKeyDialogProps {
  /** 要改的 Key；null 时对话框关着 */
  apiKey: RelayApiKey | null;
  groups: RelayGroup[];
  groupsLoading?: boolean;
  groupRates?: RelayGroupRates;
  /** 正在用这把 Key 的工具（换分组、停用时提醒） */
  inUseBy: readonly RelayAppId[];
  onClose: () => void;
  /** 保存之后（刷新列表） */
  onSaved: () => void;
  /** 打开后焦点放在哪个输入框上（Key 卡上的「调整额度」「续期」） */
  focusField?: EditKeyFocusField | null;
  queuePolicy?: KeyQueuePolicy;
  queuePolicyLoading?: boolean;
  queuePolicyError?: boolean;
}

/** 打开编辑对话框时直接聚焦的输入框 */
export type EditKeyFocusField = "quota" | "expiry" | "group" | "models" | "ip";

/**
 * 编辑 Key（原生，不再去网页控制台）：名字、分组、启停、额度、到期日；「更多设置」里是 IP 名单、
 * 并发和三个时段的花费上限。只发改了的字段，改完马上生效。
 */
export function EditKeyDialog({
  apiKey,
  groups,
  groupsLoading = false,
  groupRates,
  inUseBy,
  onClose,
  onSaved,
  focusField = null,
  queuePolicy,
  queuePolicyLoading,
  queuePolicyError,
}: EditKeyDialogProps) {
  const [saving, setSaving] = useState(false);

  return (
    <Dialog
      open={apiKey !== null}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-w-[620px]" data-testid="lk-edit-key-dialog">
        {apiKey && (
          <EditKeyBody
            key={apiKey.id}
            apiKey={apiKey}
            groups={groups}
            groupsLoading={groupsLoading}
            groupRates={groupRates}
            inUseBy={inUseBy}
            onClose={onClose}
            onSavingChange={setSaving}
            onSaved={onSaved}
            focusField={focusField}
            queuePolicy={queuePolicy}
            queuePolicyLoading={queuePolicyLoading}
            queuePolicyError={queuePolicyError}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditKeyBody({
  apiKey,
  groups,
  groupsLoading,
  groupRates,
  inUseBy,
  onClose,
  onSavingChange,
  onSaved,
  focusField,
  queuePolicy,
  queuePolicyLoading,
  queuePolicyError,
}: Omit<EditKeyDialogProps, "apiKey"> & {
  apiKey: RelayApiKey;
  onSavingChange?: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const signedIn = useRelayAccount().signedIn;
  // IP 名单、并发在列表里没有：打开时取一次这把 Key 的完整设置
  const detail = useQuery({
    queryKey: relayQueryKeys.keyDetail(apiKey.id),
    queryFn: () => keyEditApi.detail(apiKey.id),
    enabled: signedIn,
    staleTime: 0,
    // 不留缓存：再打开时一定是刚取的设置，表单不会先拿旧的、取回来后又换基准
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: retryTransient,
  });
  const header = (
    <DialogHeading
      icon={Pencil}
      title={t("luchikey.keyEdit.title")}
      description={t("luchikey.keyEdit.description", { name: apiKey.name })}
    />
  );

  if (!detail.data) {
    return (
      <>
        {header}
        <div className="px-7 py-3">
          {detail.isError ? (
            <FormErrorAlert>
              {t("luchikey.keyEdit.detailFailed", {
                error: relayErrorMessage(t, detail.error),
              })}
            </FormErrorAlert>
          ) : (
            <div
              aria-hidden="true"
              className="h-[260px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          )}
        </div>
        <DialogActions>
          <PillButton variant="muted" onClick={onClose}>
            {t("common.cancel")}
          </PillButton>
          {detail.isError && (
            <PillButton
              variant="outline"
              icon={RotateCw}
              loading={detail.isFetching}
              onClick={() => void detail.refetch()}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          )}
        </DialogActions>
      </>
    );
  }

  return (
    <>
      {header}
      <EditKeyForm
        apiKey={apiKey}
        initial={formValuesFromKey(apiKey, detail.data)}
        groups={groups}
        groupsLoading={groupsLoading}
        groupRates={groupRates}
        inUseBy={inUseBy}
        onClose={onClose}
        onSavingChange={onSavingChange}
        onSaved={onSaved}
        focusField={focusField}
        queuePolicy={queuePolicy}
        queuePolicyLoading={queuePolicyLoading}
        queuePolicyError={queuePolicyError}
      />
    </>
  );
}

function EditKeyForm({
  apiKey,
  initial,
  groups,
  groupsLoading,
  groupRates,
  inUseBy,
  onClose,
  onSavingChange,
  onSaved,
  focusField,
  queuePolicy,
  queuePolicyLoading,
  queuePolicyError,
}: Omit<EditKeyDialogProps, "apiKey"> & {
  apiKey: RelayApiKey;
  initial: KeyFormValues;
  onSavingChange?: (busy: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const multiGroupEnabled =
    usePublicSettings().data?.apiKeyMultiGroupEnabled !== false;
  const dashboard = useRelayDashboard();
  const availableBalance = dashboard.data?.availableBalance;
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
    never: useId(),
  };
  const groupSectionRef = useRef<HTMLDivElement>(null);
  const modelsSectionRef = useRef<HTMLDivElement>(null);
  const moreSectionRef = useRef<HTMLDivElement>(null);
  // 从「调整额度」「续期」「更换多分组」「白名单」「IP」打开：表单出来时把焦点/滚动放到对应区域
  const focusId =
    focusField === "quota" || focusField === "expiry" ? ids[focusField] : null;
  useEffect(() => {
    if (focusField === "group") {
      groupSectionRef.current?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (focusField === "models") {
      modelsSectionRef.current?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (focusField === "ip") {
      moreSectionRef.current?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (!focusId) return;
    const input = document.getElementById(focusId);
    if (input instanceof HTMLInputElement && !input.disabled) {
      input.focus();
      if (input.type !== "date" && input.type !== "datetime-local") {
        input.select();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在表单出来时聚焦一次
  }, []);
  // 打开时的样子是比较的基准（父组件每次渲染都会重新算一份 initial）
  const [baseline, setBaseline] = useState(initial);
  const [values, setValues] = useState(initial);
  const [moreOpen, setMoreOpen] = useState(
    () => focusField === "ip" || hasAnyWindowAtWarn(apiKey),
  );
  const [resetKind, setResetKind] = useState<ResetUsageKind | null>(null);
  const [outOfGroupModels, setOutOfGroupModels] = useState<readonly string[]>(
    [],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const prevStatusRef = useRef(apiKey.status);
  const baselineActiveRef = useRef(baseline.active);
  baselineActiveRef.current = baseline.active;
  // 弹窗内清零额度后网关可能把 quota_exhausted 自动恢复成 active：同步基准与未手动改过的状态开关
  useEffect(() => {
    if (prevStatusRef.current === apiKey.status) return;
    prevStatusRef.current = apiKey.status;
    const nextActive = apiKey.status === "active";
    const prevBaselineActive = baselineActiveRef.current;
    baselineActiveRef.current = nextActive;
    setBaseline((prevBaseline) => ({ ...prevBaseline, active: nextActive }));
    setValues((prevValues) =>
      prevValues.active === prevBaselineActive
        ? { ...prevValues, active: nextActive }
        : prevValues,
    );
  }, [apiKey.status]);
  const handleOutOfGroupChange = useCallback((models: readonly string[]) => {
    setOutOfGroupModels(models);
  }, []);
  const effectiveStatus = effectiveKeyStatus(apiKey, Date.now());
  const isInactiveExpired =
    isInactiveKeyStatus(apiKey.status) && effectiveStatus === "expired";
  const recoverStatus =
    !isInactiveExpired &&
    (effectiveStatus === "quota_exhausted" || effectiveStatus === "expired")
      ? effectiveStatus
      : null;
  useEffect(() => {
    onSavingChange?.(saving);
    return () => onSavingChange?.(false);
  }, [saving, onSavingChange]);
  const set = <K extends keyof KeyFormValues>(
    field: K,
    value: KeyFormValues[K],
  ) => {
    setValues((current) => ({ ...current, [field]: value }));
    setError(null);
  };

  const warning = changeWarning(t, locale, baseline, values, groups, inUseBy);
  // 主分组已经停用或没权限了（不在能用的分组里）：下拉框里单独列一项，说清楚
  const primaryStale =
    values.groupId !== "" &&
    groups.length > 0 &&
    !groups.some((group) => String(group.id) === values.groupId);

  const save = async () => {
    if (saving || inFlightRef.current) return;
    // 分组列表没取到：看不出哪些分组还能用，这次不改分组（名字、状态等照常能改）
    if (groupsChanged(baseline, values) && groups.length === 0) {
      setError(t("luchikey.extraGroups.notLoaded"));
      return;
    }
    // 分组要变时，其中停用或没权限的分组（主分组也算）先换掉或去掉，不然网关拒绝整个修改
    if (groupsChanged(baseline, values) && groups.length > 0) {
      if (primaryStale) {
        setError(
          t("luchikey.extraGroups.primaryUnavailable", { id: values.groupId }),
        );
        return;
      }
      if (unavailableGroupIds(values.extraGroupIds, groups).length > 0) {
        setError(t("luchikey.extraGroups.unavailableHint"));
        return;
      }
    }
    const diff = keyUpdateFromForm(baseline, values);
    if ("problem" in diff) {
      // 出错的输入在「更多设置」里时把它展开
      if (["badConcurrency", "badRateLimit", "badIp"].includes(diff.problem)) {
        setMoreOpen(true);
      }
      if (diff.problem === "badAllowedModelsCount") {
        setError(
          t("luchikey.keyTools.allowedModels.tooMany", {
            max: MAX_ALLOWED_MODELS,
          }),
        );
      } else if (diff.problem === "badAllowedModelLength") {
        setError(
          t("luchikey.keyTools.allowedModels.tooLong", {
            model: diff.model ?? "",
            maxBytes: MAX_ALLOWED_MODEL_BYTES,
          }),
        );
      } else if (diff.problem === "badAllowedModelChars") {
        setError(t("luchikey.keyTools.allowedModels.invalidChars"));
      } else {
        setError(t(`luchikey.keyEdit.${diff.problem}`));
      }
      return;
    }
    if (
      outOfGroupModels.length > 0 &&
      (groupsChanged(baseline, values) ||
        diff.update.allowedModels !== undefined)
    ) {
      setError(
        t("luchikey.keyTools.allowedModels.outOfGroupSaveError", {
          count: outOfGroupModels.length,
          defaultValue:
            "有 {{count}} 个已选模型不在当前分组中，请先移除不支持的模型或清空模型白名单后再保存。",
        }),
      );
      return;
    }
    if (recoverStatus) {
      delete diff.update.status;
    }
    if (Object.keys(diff.update).length === 0) {
      onClose();
      return;
    }
    inFlightRef.current = true;
    setSaving(true);
    const target = captureProfileTarget(queryClient);
    try {
      await keyEditApi.update(apiKey.id, diff.update);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      toast.success(
        t("luchikey.keyEdit.saved", { name: diff.update.name ?? apiKey.name }),
      );
      onClose();
      onSaved();
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setError(
        t("luchikey.keyEdit.saveFailed", { error: relayErrorMessage(t, err) }),
      );
      reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <form
      className="flex min-h-0 flex-auto flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex min-h-0 flex-auto flex-col gap-4 overflow-y-auto px-7 py-3">
        {recoverStatus ? (
          <EditKeyRecoverNotice
            status={recoverStatus}
            disabled={saving}
            onExtend30d={
              recoverStatus === "expired"
                ? () => {
                    setValues((current) => ({
                      ...current,
                      neverExpires: false,
                      expiryAt: toLocalInput(extendFrom(apiKey.expiresAt, 30)),
                    }));
                    setError(null);
                  }
                : undefined
            }
            onSetNever={
              recoverStatus === "expired"
                ? () => {
                    setValues((current) => ({
                      ...current,
                      neverExpires: true,
                    }));
                    setError(null);
                  }
                : undefined
            }
          />
        ) : isInactiveExpired ? (
          <EditKeyRecoverNotice
            status="inactive_expired"
            disabled={saving}
            onExtend30d={() => {
              setValues((current) => ({
                ...current,
                active: true,
                neverExpires: false,
                expiryAt: toLocalInput(extendFrom(apiKey.expiresAt, 30)),
              }));
              setError(null);
            }}
            onSetNever={() => {
              setValues((current) => ({
                ...current,
                active: true,
                neverExpires: true,
              }));
              setError(null);
            }}
          />
        ) : null}
        <fieldset
          disabled={saving}
          role="presentation"
          className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
        >
          <Field id={ids.name} label={t("luchikey.keyEdit.name")}>
            <Input
              id={ids.name}
              maxLength={MAX_KEY_NAME_LENGTH}
              className={FIELD_CLASS}
              value={values.name}
              onChange={(event) => set("name", event.target.value)}
            />
          </Field>
          <div ref={groupSectionRef}>
            <Field label={t("luchikey.keyEdit.group")}>
              <GroupSelector
                groups={groups}
                value={values.groupId}
                groupRates={groupRates}
                loading={groupsLoading}
                disabled={saving}
                listMaxHeightClass="max-h-[240px]"
                onChange={(value) => {
                  // 选了原来的一个其他分组当主分组：它不再算「其他分组」
                  setValues((current) => ({
                    ...current,
                    groupId: value,
                    extraGroupIds: current.extraGroupIds.filter(
                      (id) => String(id) !== value,
                    ),
                  }));
                  setError(null);
                }}
              />
              {primaryStale && (
                <p className="m-0 text-[12px] leading-4 text-[var(--lk-status-warn-fg)]">
                  {t("luchikey.extraGroups.primaryUnavailable", {
                    id: values.groupId,
                  })}
                </p>
              )}
            </Field>
          </div>
          <ExtraGroupsPicker
            primaryId={values.groupId ? Number(values.groupId) : null}
            value={values.extraGroupIds}
            onChange={(next) => set("extraGroupIds", next)}
            groups={groups}
            groupRates={groupRates}
            disabled={saving}
            multiGroupEnabled={multiGroupEnabled}
          />
          <div ref={modelsSectionRef}>
            <AllowedModelsPicker
              groupIds={
                values.groupId
                  ? [Number(values.groupId), ...values.extraGroupIds]
                  : [...values.extraGroupIds]
              }
              value={values.allowedModels ?? []}
              onChange={(next) => set("allowedModels", next)}
              onOutOfGroupChange={handleOutOfGroupChange}
              disabled={saving}
            />
          </div>
          <Field label={t("luchikey.keyEdit.status")}>
            {recoverStatus ? (
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill tone={keyStatusPillTone(recoverStatus)}>
                  {keyStatusText(t, recoverStatus)}
                </StatusPill>
                <span className="text-[12px] text-[var(--lk-ink-3)]">
                  {t("luchikey.keyTools.recoverNotice.statusAutoRecover")}
                </span>
              </div>
            ) : (
              <SegmentedSwitch
                ariaLabel={t("luchikey.keyEdit.status")}
                value={values.active ? "active" : "inactive"}
                disabled={saving}
                options={[
                  {
                    value: "active",
                    label: t("luchikey.keyEdit.statusActive"),
                  },
                  {
                    value: "inactive",
                    label: t("luchikey.keyEdit.statusInactive"),
                  },
                ]}
                onChange={(value) => set("active", value === "active")}
                className="self-start"
              />
            )}
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id={ids.quota} label={t("luchikey.keyEdit.quota")}>
              <Input
                id={ids.quota}
                inputMode="decimal"
                className={FIELD_CLASS}
                placeholder={t("luchikey.keyEdit.unlimited")}
                value={values.quota}
                onChange={(event) => set("quota", event.target.value)}
              />
              {typeof availableBalance === "number" && (
                <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                  {t("luchikey.keyTools.accountBalance", {
                    amount: formatUsd(availableBalance, locale),
                  })}
                </p>
              )}
              <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                {t("luchikey.keyTools.quotaBalanceNote")}
              </p>
              {apiKey.quota > 0 && (
                <LimitUsageLine
                  kind="quota"
                  used={apiKey.quotaUsed}
                  limit={apiKey.quota}
                  status={apiKey.status}
                  precise
                />
              )}
              {canResetQuota(apiKey) && (
                <div className="flex">
                  <PillButton
                    type="button"
                    variant="soft"
                    size="sm"
                    icon={RotateCcw}
                    onClick={() => setResetKind("quota")}
                  >
                    {t("luchikey.keyTools.reset.buttonClear")}
                  </PillButton>
                </div>
              )}
            </Field>
            <EditExpiryField
              id={ids.expiry}
              neverId={ids.never}
              expiryAt={values.expiryAt}
              neverExpires={values.neverExpires}
              currentExpiresAt={apiKey.expiresAt}
              disabled={saving}
              onExpiryAtChange={(value) => set("expiryAt", value)}
              onNeverExpiresChange={(checked) => set("neverExpires", checked)}
            />
          </div>
          <div ref={moreSectionRef}>
            <EditKeyMoreSettings
              apiKey={apiKey}
              open={moreOpen}
              onToggle={() => setMoreOpen((open) => !open)}
              values={values}
              set={set}
              onResetRateUsage={() => setResetKind("rate")}
              queuePolicy={queuePolicy}
              queuePolicyLoading={queuePolicyLoading}
              queuePolicyError={queuePolicyError}
            />
          </div>
        </fieldset>
      </div>
      {warning && (
        <div className="px-7 pt-2">
          <p className="m-0 flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]">
            <TriangleAlert
              aria-hidden="true"
              className="lk-icon mt-px h-4 w-4 shrink-0"
            />
            <span className="min-w-0">{warning}</span>
          </p>
        </div>
      )}
      <DialogActions error={error}>
        <PillButton variant="muted" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </PillButton>
        <PillButton type="submit" loading={saving}>
          {saving ? t("luchikey.keyEdit.saving") : t("luchikey.keyEdit.save")}
        </PillButton>
      </DialogActions>
      <ResetKeyUsageDialog
        target={resetKind ? { apiKey, kind: resetKind } : null}
        onClose={() => setResetKind(null)}
      />
    </form>
  );
}

/** 换了分组、新分组接不了正在用它的工具；或者要停用一把正在用的 Key：说一句后果 */
function changeWarning(
  t: ReturnType<typeof useTranslation>["t"],
  locale: string,
  initial: KeyFormValues,
  values: KeyFormValues,
  groups: readonly RelayGroup[],
  inUseBy: readonly RelayAppId[],
): string | null {
  if (inUseBy.length === 0) return null;
  const names = (apps: readonly RelayAppId[]) =>
    formatAppList(
      apps.map((app) => APP_DISPLAY_NAME[app]),
      locale,
    );
  if (initial.active && !values.active) {
    return t("luchikey.keyEdit.disableInUse", { apps: names(inUseBy) });
  }
  const groupsOf = (form: KeyFormValues) => {
    const primary = form.groupId ? Number(form.groupId) : null;
    return {
      groupId: primary,
      groupIds: primary === null ? [] : [primary, ...form.extraGroupIds],
      group: null,
    };
  };
  const before = supportedTools(groupsOf(initial), groups);
  const after = supportedTools(groupsOf(values), groups);
  // 一把 Key 能接哪些工具看它全部分组（并集）；只说「原来能、现在不能」的
  const lost = inUseBy.filter(
    (app) => before.includes(app) && !after.includes(app),
  );
  if (lost.length > 0) {
    return t("luchikey.keyEdit.groupLosesTools", { apps: names(lost) });
  }
  // 全是 Antigravity 分组的 Key 走 /antigravity：分组一变请求地址也要跟着变，已经配好的工具要重配
  const urlChanges =
    relayBaseUrlFor(groupsOf(initial), groups) !==
    relayBaseUrlFor(groupsOf(values), groups);
  return urlChanges
    ? t("luchikey.extraGroups.baseUrlChanges", { apps: names(inUseBy) })
    : null;
}

function Field({
  id,
  label,
  children,
}: {
  id?: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {label}
      </Label>
      {children}
    </div>
  );
}
