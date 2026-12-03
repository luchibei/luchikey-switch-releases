import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Pencil, RotateCw, TriangleAlert } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { keyEditApi } from "@/lib/api/relayKeyEdit";
import type { RelayAppId } from "@/config/edition";
import { formatUsd } from "@/lib/luchikey/format";
import { relayBaseUrlFor, supportedTools } from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys, retryTransient } from "../account/queries";
import {
  formValuesFromKey,
  groupsChanged,
  keyUpdateFromForm,
  MAX_KEY_NAME_LENGTH,
  type KeyFormValues,
} from "./editKeyForm";
import { ExtraGroupsPicker, unavailableGroupIds } from "./ExtraGroupsPicker";
import { GroupSelector } from "./GroupSelector";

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
}

/** 打开编辑对话框时直接聚焦的输入框 */
export type EditKeyFocusField = "quota" | "expiry";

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
}: Omit<EditKeyDialogProps, "apiKey"> & {
  apiKey: RelayApiKey;
  initial: KeyFormValues;
  onSavingChange?: (busy: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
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
    resetQuota: useId(),
    never: useId(),
  };
  // 从「调整额度」「续期」打开：表单出来时把焦点放到那个输入框上（只在打开时做一次）
  const focusId = focusField ? ids[focusField] : null;
  useEffect(() => {
    if (!focusId) return;
    const input = document.getElementById(focusId);
    if (input instanceof HTMLInputElement && !input.disabled) {
      input.focus();
      // 日期框没有可选中的文字
      if (input.type !== "date") input.select();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在表单出来时聚焦一次
  }, []);
  // 打开时的样子是比较的基准（父组件每次渲染都会重新算一份 initial）
  const [baseline] = useState(initial);
  const [values, setValues] = useState(initial);
  const [moreOpen, setMoreOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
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
      setError(t(`luchikey.keyEdit.${diff.problem}`));
      return;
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

  const selectedPrimary = groups.find(
    (group) => String(group.id) === values.groupId,
  );
  const showOpenAiTier =
    [
      selectedPrimary,
      ...values.extraGroupIds.map((id) =>
        groups.find((group) => group.id === id),
      ),
    ].some((group) => group?.platform.trim().toLowerCase() === "openai") ||
    values.openaiServiceTier !== "default";

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex max-h-[min(68vh,560px)] flex-col gap-4 overflow-y-auto px-7 py-3">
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
          <Field label={t("luchikey.keyEdit.group")}>
            <GroupSelector
              groups={groups}
              value={values.groupId}
              groupRates={groupRates}
              loading={groupsLoading}
              disabled={saving}
              listMaxHeightClass="max-h-[min(190px,26vh)]"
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
          <ExtraGroupsPicker
            primaryId={values.groupId ? Number(values.groupId) : null}
            value={values.extraGroupIds}
            onChange={(next) => set("extraGroupIds", next)}
            groups={groups}
            groupRates={groupRates}
            disabled={saving}
          />
          <Field label={t("luchikey.keyEdit.status")}>
            <SegmentedSwitch
              ariaLabel={t("luchikey.keyEdit.status")}
              value={values.active ? "active" : "inactive"}
              disabled={saving}
              options={[
                { value: "active", label: t("luchikey.keyEdit.statusActive") },
                {
                  value: "inactive",
                  label: t("luchikey.keyEdit.statusInactive"),
                },
              ]}
              onChange={(value) => set("active", value === "active")}
              className="self-start"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id={ids.quota} label={t("luchikey.keyEdit.quota")}>
              <Input
                id={ids.quota}
                inputMode="decimal"
                className={FIELD_CLASS}
                placeholder={t("luchikey.keyEdit.unlimited")}
                value={values.quota}
                onChange={(event) => set("quota", event.target.value)}
              />
              <CheckRow
                id={ids.resetQuota}
                checked={values.resetQuota}
                onChange={(checked) => set("resetQuota", checked)}
              >
                {t("luchikey.keyEdit.resetQuota", {
                  amount: formatUsd(apiKey.quotaUsed, locale),
                })}
              </CheckRow>
            </Field>
            <Field id={ids.expiry} label={t("luchikey.keyEdit.expiry")}>
              <Input
                id={ids.expiry}
                type="date"
                className={FIELD_CLASS}
                disabled={saving || values.neverExpires}
                value={values.expiryDate}
                onChange={(event) => set("expiryDate", event.target.value)}
              />
              <CheckRow
                id={ids.never}
                checked={values.neverExpires}
                onChange={(checked) => set("neverExpires", checked)}
              >
                {t("luchikey.keyEdit.neverExpires")}
              </CheckRow>
            </Field>
          </div>
          <MoreSettings
            open={moreOpen}
            onToggle={() => setMoreOpen((open) => !open)}
            values={values}
            set={set}
            showOpenAiTier={showOpenAiTier}
          />
        </fieldset>
        {warning && (
          <p className="m-0 flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]">
            <TriangleAlert
              aria-hidden="true"
              className="lk-icon mt-px h-4 w-4 shrink-0"
            />
            <span className="min-w-0">{warning}</span>
          </p>
        )}
        {error && <FormErrorAlert>{error}</FormErrorAlert>}
      </div>
      <DialogActions>
        <PillButton variant="muted" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </PillButton>
        <PillButton type="submit" loading={saving}>
          {saving ? t("luchikey.keyEdit.saving") : t("luchikey.keyEdit.save")}
        </PillButton>
      </DialogActions>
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

/** 「更多设置」：IP 名单、并发、三个时段的花费上限（默认收着） */
function MoreSettings({
  open,
  onToggle,
  values,
  set,
  showOpenAiTier = true,
}: {
  open: boolean;
  onToggle: () => void;
  values: KeyFormValues;
  set: <K extends keyof KeyFormValues>(
    field: K,
    value: KeyFormValues[K],
  ) => void;
  showOpenAiTier?: boolean;
}) {
  const { t } = useTranslation();
  const panelId = useId();
  const ids = {
    whitelist: useId(),
    blacklist: useId(),
    concurrency: useId(),
    rate5h: useId(),
    rate1d: useId(),
    rate7d: useId(),
    resetRate: useId(),
  };
  const limitInput = (
    id: string,
    field: "concurrencyLimit" | "rateLimit5h" | "rateLimit1d" | "rateLimit7d",
    label: string,
  ) => (
    <Field id={id} label={label}>
      <Input
        id={id}
        inputMode={field === "concurrencyLimit" ? "numeric" : "decimal"}
        className={FIELD_CLASS}
        placeholder={t("luchikey.keyEdit.unlimited")}
        value={values[field]}
        onChange={(event) => set(field, event.target.value)}
      />
    </Field>
  );
  return (
    <div className="lk-panel p-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className="flex w-full items-center justify-between rounded-[16px] px-3 py-2 text-start text-[13.5px] font-bold text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill)]"
      >
        {t("luchikey.keyEdit.more")}
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "lk-icon h-4 w-4 text-[var(--lk-ink-icon)] motion-safe:transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div
          id={panelId}
          className="flex flex-col gap-3 rounded-[16px] bg-[var(--lk-page)] p-3"
        >
          <Field id={ids.whitelist} label={t("luchikey.keyEdit.ipWhitelist")}>
            <Textarea
              id={ids.whitelist}
              rows={3}
              className="rounded-[14px] font-mono text-[12.5px]"
              placeholder={t("luchikey.keyEdit.ipPlaceholder")}
              value={values.ipWhitelist}
              onChange={(event) => set("ipWhitelist", event.target.value)}
            />
          </Field>
          <Field id={ids.blacklist} label={t("luchikey.keyEdit.ipBlacklist")}>
            <Textarea
              id={ids.blacklist}
              rows={2}
              className="rounded-[14px] font-mono text-[12.5px]"
              placeholder={t("luchikey.keyEdit.ipPlaceholder")}
              value={values.ipBlacklist}
              onChange={(event) => set("ipBlacklist", event.target.value)}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            {limitInput(
              ids.concurrency,
              "concurrencyLimit",
              t("luchikey.keyEdit.concurrency"),
            )}
            {limitInput(
              ids.rate5h,
              "rateLimit5h",
              t("luchikey.keyEdit.rate5h"),
            )}
            {limitInput(
              ids.rate1d,
              "rateLimit1d",
              t("luchikey.keyEdit.rate1d"),
            )}
            {limitInput(
              ids.rate7d,
              "rateLimit7d",
              t("luchikey.keyEdit.rate7d"),
            )}
          </div>
          <CheckRow
            id={ids.resetRate}
            checked={values.resetRateLimitUsage}
            onChange={(checked) => set("resetRateLimitUsage", checked)}
          >
            {t("luchikey.keyEdit.resetRateLimit")}
          </CheckRow>
          {showOpenAiTier && (
            <Field label={t("luchikey.openaiTier.label")}>
              <SegmentedSwitch
                ariaLabel={t("luchikey.openaiTier.label")}
                value={values.openaiServiceTier}
                options={[
                  {
                    value: "default",
                    label: t("luchikey.openaiTier.tierDefault"),
                  },
                  {
                    value: "priority",
                    label: t("luchikey.openaiTier.tierPriority"),
                  },
                  {
                    value: "ultrafast",
                    label: t("luchikey.openaiTier.tierUltrafast"),
                  },
                ]}
                onChange={(value) =>
                  set(
                    "openaiServiceTier",
                    value as "default" | "priority" | "ultrafast",
                  )
                }
                className="self-start"
              />
              <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                {t("luchikey.openaiTier.hint")}
              </p>
            </Field>
          )}
        </div>
      )}
    </div>
  );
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

function CheckRow({
  id,
  checked,
  onChange,
  children,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(state) => onChange(state === true)}
      />
      <Label
        htmlFor={id}
        className="text-[12.5px] font-medium leading-[18px] text-[var(--lk-ink-2)]"
      >
        {children}
      </Label>
    </div>
  );
}
