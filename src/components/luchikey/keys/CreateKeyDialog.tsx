import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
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
  PasswordInput,
  PillButton,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  isRelayError,
  relayAccountApi,
  type RelayApiKey,
  type RelayGroup,
} from "@/lib/api/relayAccount";
import {
  MAX_ALLOWED_MODEL_BYTES,
  MAX_ALLOWED_MODELS,
  normalizeAllowedModels,
  validateAllowedModels,
} from "@/lib/api/relayKeyEdit";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { toast } from "@/lib/toast";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import { cn } from "@/lib/utils";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { usePublicSettings } from "../account/queries";
import { AllowedModelsPicker } from "./AllowedModelsPicker";
import { ApplyKeyStep } from "./ApplyKeyStep";
import {
  CreateKeyQuotaField,
  fieldErrorId,
  invalidProps,
  parseOptionalNumber,
  type CreateKeyFieldErrors,
} from "./CreateKeyLimitFields";
import { CUSTOM_KEY_MAX, validateCustomKey } from "./customKeyRule";
import { ipList, limitValue } from "./editKeyForm";
import {
  CreateExpiryField,
  resolveCreateExpiry,
  type CreateExpiryMode,
} from "./ExpiryField";
import { formatExpiryDisplay } from "./expiryModel";
import { ExtraGroupsPicker, unavailableGroupIds } from "./ExtraGroupsPicker";
import { GroupSelector } from "./GroupSelector";
import type { KeyScenario } from "./groupScenarios";
import { KeyLimitInputs } from "./KeyLimitInputs";
import { ScenarioPicker } from "./ScenarioPicker";
import { formatGroupRateLabel } from "./groupLabel";

const MAX_NAME_LENGTH = 100;

interface CreateKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: RelayGroup[];
  groupsLoading?: boolean;
  groupRates?: RelayGroupRates;
  initialGroupId?: number | null;
  initialAllowedModels?: readonly string[] | null;
  /** 建好之后（刷新列表，同时传回刚创建的 Key） */
  onCreated: (created: RelayApiKey) => void;
  onUseElsewhere?: (apiKey: RelayApiKey) => void;
}

/** 新建 Key → 问「用于哪些工具」→ 写配置并切到中转站。 */
export function CreateKeyDialog({
  open,
  onOpenChange,
  groups,
  groupsLoading = false,
  groupRates,
  initialGroupId,
  initialAllowedModels,
  onCreated,
  onUseElsewhere,
}: CreateKeyDialogProps) {
  const { t } = useTranslation();
  const [created, setCreated] = useState<RelayApiKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [applying, setApplying] = useState(false);

  const closeDialog = () => {
    setCreated(null);
    setApplying(false);
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) {
      setCreated(null);
      setApplying(false);
    }
  }, [open]);

  const activeCreated = open ? created : null;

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
        className={activeCreated ? NARROW_DIALOG_CLASS : "max-w-[620px]"}
        data-testid="lk-create-key-dialog"
      >
        {activeCreated ? (
          <ApplyKeyStep
            apiKey={activeCreated}
            groups={groups}
            onApplyingChange={setApplying}
            onUseElsewhere={
              onUseElsewhere
                ? (key) => {
                    closeDialog();
                    onUseElsewhere(key);
                  }
                : undefined
            }
            onDone={closeDialog}
          />
        ) : (
          <FormStep
            groups={groups}
            groupsLoading={groupsLoading}
            groupRates={groupRates}
            initialGroupId={initialGroupId}
            initialAllowedModels={initialAllowedModels}
            onCancel={closeDialog}
            onSubmittingChange={setSubmitting}
            onCreated={(key) => {
              setCreated(key);
              onCreated(key);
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
  initialAllowedModels,
  onCancel,
  onSubmittingChange,
  onCreated,
}: {
  groups: RelayGroup[];
  groupsLoading?: boolean;
  groupRates?: RelayGroupRates;
  initialGroupId?: number | null;
  initialAllowedModels?: readonly string[] | null;
  onCancel: () => void;
  onSubmittingChange?: (busy: boolean) => void;
  onCreated: (key: RelayApiKey) => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const publicSettings = usePublicSettings().data;
  const multiGroupEnabled = publicSettings?.apiKeyMultiGroupEnabled !== false;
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
    customKey: useId(),
    customKeyToggle: useId(),
    quota: useId(),
    expiry: useId(),
    concurrencyLimit: useId(),
    rateLimit5h: useId(),
    rateLimit1d: useId(),
    rateLimit7d: useId(),
    ipWhitelist: useId(),
    ipBlacklist: useId(),
    morePanel: useId(),
  };
  const [name, setName] = useState("");
  const [useCustomKey, setUseCustomKey] = useState(false);
  const [customKey, setCustomKey] = useState("");
  const [groupId, setGroupId] = useState<string>(() => {
    if (initialGroupId && groups.some((group) => group.id === initialGroupId)) {
      return String(initialGroupId);
    }
    return groups.length === 1 ? String(groups[0].id) : "";
  });
  // 「同时使用其他分组」（可选）
  const [extraGroupIds, setExtraGroupIds] = useState<number[]>([]);
  const [allowedModels, setAllowedModels] = useState<string[]>(() =>
    normalizeAllowedModels(initialAllowedModels),
  );
  const [outOfGroupModels, setOutOfGroupModels] = useState<readonly string[]>(
    [],
  );
  const handleOutOfGroupChange = useCallback((models: readonly string[]) => {
    setOutOfGroupModels(models);
  }, []);
  const [quota, setQuota] = useState("");
  const [expiryMode, setExpiryMode] = useState<CreateExpiryMode>("never");
  const [customExpiryAt, setCustomExpiryAt] = useState("");
  const [concurrencyLimit, setConcurrencyLimit] = useState("");
  const [rateLimit5h, setRateLimit5h] = useState("");
  const [rateLimit1d, setRateLimit1d] = useState("");
  const [rateLimit7d, setRateLimit7d] = useState("");
  const [ipWhitelist, setIpWhitelist] = useState("");
  const [ipBlacklist, setIpBlacklist] = useState("");
  const [activeScenario, setActiveScenario] = useState<KeyScenario | null>(
    null,
  );
  const [moreOpen, setMoreOpen] = useState(
    () => normalizeAllowedModels(initialAllowedModels).length > 0,
  );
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
    const localizedName = selectedGroup
      ? formatLocalizedGroupName(selectedGroup, i18n.language)
          .trim()
          .slice(0, MAX_NAME_LENGTH)
      : "";
    if (localizedName) {
      list.push(localizedName);
    }
    list.push(
      t("luchikey.keys.quickNamePersonal"),
      t("luchikey.keys.quickNameWork"),
    );
    return Array.from(new Set(list));
  }, [selectedGroup, i18n.language, t]);

  const advancedBadges = useMemo(() => {
    const badges: string[] = [];
    if (multiGroupEnabled && extraGroupIds.length > 0) {
      badges.push(
        t("luchikey.keys.extraCountBadge", { n: extraGroupIds.length }),
      );
    }
    if (quota.trim()) {
      badges.push(t("luchikey.keys.quotaSetBadge"));
    }
    const resolvedExpiry = resolveCreateExpiry(expiryMode, customExpiryAt, t);
    if (resolvedExpiry.days !== null) {
      badges.push(
        t("luchikey.keys.expirySetBadge", { days: resolvedExpiry.days }),
      );
    } else if (resolvedExpiry.expiresAt) {
      const display = formatExpiryDisplay(resolvedExpiry.expiresAt);
      if (display) {
        badges.push(
          t("luchikey.keyTools.expiry.exactBadge", { datetime: display.short }),
        );
      }
    }
    if (useCustomKey) {
      badges.push(t("luchikey.keyTools.customKey.badge"));
    }
    if (
      concurrencyLimit.trim() ||
      rateLimit5h.trim() ||
      rateLimit1d.trim() ||
      rateLimit7d.trim()
    ) {
      badges.push(t("luchikey.keyTools.createLimits.limitsBadge"));
    }
    if (ipWhitelist.trim() || ipBlacklist.trim()) {
      badges.push(t("luchikey.keyTools.createLimits.ipBadge"));
    }
    if (allowedModels.length > 0) {
      badges.push(
        t("luchikey.keyTools.allowedModels.badge", {
          count: allowedModels.length,
        }),
      );
    }
    return badges;
  }, [
    multiGroupEnabled,
    extraGroupIds.length,
    quota,
    expiryMode,
    customExpiryAt,
    useCustomKey,
    concurrencyLimit,
    rateLimit5h,
    rateLimit1d,
    rateLimit7d,
    ipWhitelist,
    ipBlacklist,
    allowedModels.length,
    t,
  ]);

  // 同一份表单（内容没改）再点一次用同一个幂等键：上次其实建成了、只是回应超时，也不会建两把
  const requestId = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 表单内容变了才换新键
    [
      name,
      groupId,
      extraGroupIds,
      allowedModels,
      quota,
      expiryMode,
      customExpiryAt,
      useCustomKey,
      customKey,
      concurrencyLimit,
      rateLimit5h,
      rateLimit1d,
      rateLimit7d,
      ipWhitelist,
      ipBlacklist,
    ],
  );

  const submit = async () => {
    if (submitting || inFlightRef.current) return;
    if (!groupId || !selectedGroup) {
      return setError(t("luchikey.keys.needGroup"));
    }
    const autoName = selectedGroup
      ? formatLocalizedGroupName(selectedGroup, i18n.language)
          .trim()
          .slice(0, MAX_NAME_LENGTH)
      : "";
    const effectiveName = name.trim() || autoName;
    const nextFieldErrors: CreateKeyFieldErrors = {};
    if (!effectiveName) nextFieldErrors.name = t("luchikey.keys.needName");
    const quotaParsed = parseOptionalNumber(quota);
    if (quotaParsed === "bad" || (quotaParsed !== null && quotaParsed < 0)) {
      nextFieldErrors.quota = t("luchikey.keys.badQuota");
    }
    const expiryResolved = resolveCreateExpiry(expiryMode, customExpiryAt, t);
    if (expiryResolved.error) {
      nextFieldErrors.expiry = expiryResolved.error;
    }
    if (useCustomKey) {
      const problem = validateCustomKey(customKey);
      if (problem) {
        nextFieldErrors.customKey = t(`luchikey.keyTools.customKey.${problem}`);
      }
    }
    const concurrency = limitValue(concurrencyLimit, true);
    if (concurrency === null) {
      nextFieldErrors.concurrencyLimit = t("luchikey.keyEdit.badConcurrency");
    }
    const rate5h = limitValue(rateLimit5h);
    if (rate5h === null) {
      nextFieldErrors.rateLimit5h = t("luchikey.keyEdit.badRateLimit");
    }
    const rate1d = limitValue(rateLimit1d);
    if (rate1d === null) {
      nextFieldErrors.rateLimit1d = t("luchikey.keyEdit.badRateLimit");
    }
    const rate7d = limitValue(rateLimit7d);
    if (rate7d === null) {
      nextFieldErrors.rateLimit7d = t("luchikey.keyEdit.badRateLimit");
    }
    const whitelist = ipList(ipWhitelist);
    if (whitelist === null) {
      nextFieldErrors.ipWhitelist = t("luchikey.keyEdit.badIp");
    }
    const blacklist = ipList(ipBlacklist);
    if (blacklist === null) {
      nextFieldErrors.ipBlacklist = t("luchikey.keyEdit.badIp");
    }
    setFieldErrors(nextFieldErrors);
    // 额度、有效期、自定义 Key、限额与 IP 在「更多选项」里：出错时展开，免得错误藏在收起的面板里
    if (
      nextFieldErrors.customKey ||
      nextFieldErrors.quota ||
      nextFieldErrors.expiry ||
      nextFieldErrors.concurrencyLimit ||
      nextFieldErrors.rateLimit5h ||
      nextFieldErrors.rateLimit1d ||
      nextFieldErrors.rateLimit7d ||
      nextFieldErrors.ipWhitelist ||
      nextFieldErrors.ipBlacklist
    ) {
      setMoreOpen(true);
    }
    // 勾着的其他分组在这期间停用了（分组列表刷新过）：先去掉并自动展开面板让用户可移除
    if (
      multiGroupEnabled &&
      unavailableGroupIds(extraGroupIds, groups).length > 0
    ) {
      setMoreOpen(true);
      return setError(t("luchikey.extraGroups.unavailableHint"));
    }
    if (allowedModels.length > 0) {
      const modelsErr = validateAllowedModels(allowedModels);
      if (modelsErr) {
        setMoreOpen(true);
        if (modelsErr.kind === "tooMany") {
          return setError(
            t("luchikey.keyTools.allowedModels.tooMany", {
              max: MAX_ALLOWED_MODELS,
            }),
          );
        }
        if (modelsErr.kind === "tooLong") {
          return setError(
            t("luchikey.keyTools.allowedModels.tooLong", {
              model: modelsErr.model,
              maxBytes: MAX_ALLOWED_MODEL_BYTES,
            }),
          );
        }
        return setError(t("luchikey.keyTools.allowedModels.invalidChars"));
      }
    }
    if (allowedModels.length > 0 && outOfGroupModels.length > 0) {
      setMoreOpen(true);
      return setError(
        t("luchikey.keyTools.allowedModels.outOfGroupSaveError", {
          count: outOfGroupModels.length,
          defaultValue:
            "有 {{count}} 个已选模型不在当前分组中，请先移除不支持的模型或清空模型白名单后再保存。",
        }),
      );
    }
    const firstInvalid = (
      [
        "name",
        "customKey",
        "quota",
        "expiry",
        "concurrencyLimit",
        "rateLimit5h",
        "rateLimit1d",
        "rateLimit7d",
        "ipWhitelist",
        "ipBlacklist",
      ] as const
    ).find((field) => nextFieldErrors[field]);
    if (firstInvalid) {
      setError(null);
      setFocusTarget(ids[firstInvalid]);
      return;
    }
    if (
      quotaParsed === "bad" ||
      concurrency === null ||
      rate5h === null ||
      rate1d === null ||
      rate7d === null ||
      whitelist === null ||
      blacklist === null
    ) {
      return;
    }
    setError(null);
    inFlightRef.current = true;
    setSubmitting(true);
    const target = captureProfileTarget(queryClient);
    try {
      const primary = Number(groupId);
      const extras = multiGroupEnabled
        ? extraGroupIds.filter((id) => id !== primary)
        : [];
      const payload = {
        name: effectiveName,
        groupId: primary,
        groupIds: extras.length > 0 ? [primary, ...extras] : null,
        quota: quotaParsed,
        expiresInDays: expiryResolved.days,
        ...(expiryResolved.expiresAt
          ? { expiresAt: expiryResolved.expiresAt }
          : {}),
        requestId,
        ...(useCustomKey && { customKey }),
        ...(concurrency > 0 && { concurrencyLimit: concurrency }),
        ...(rate5h > 0 && { rateLimit5h: rate5h }),
        ...(rate1d > 0 && { rateLimit1d: rate1d }),
        ...(rate7d > 0 && { rateLimit7d: rate7d }),
        ...(whitelist.length > 0 && { ipWhitelist: whitelist }),
        ...(blacklist.length > 0 && { ipBlacklist: blacklist }),
        ...(allowedModels.length > 0 && { allowedModels }),
      };
      const createdKey = await relayAccountApi.createKey(payload);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      onCreated(createdKey);
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setError(
        t("luchikey.keys.createFailed", { error: relayErrorMessage(t, err) }),
      );
      if (isRelayError(err) && err.reason === "API_KEY_EXISTS") {
        setMoreOpen(true);
        setFocusTarget(ids.customKey);
      }
      reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <form
      className="flex min-h-0 flex-auto flex-col"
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
      <div className="flex min-h-0 flex-auto flex-col gap-3 overflow-y-auto px-7 py-2.5">
        <fieldset
          disabled={submitting}
          role="presentation"
          className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
        >
          <div className="flex flex-col gap-1.5">
            <Label className={FIELD_LABEL_CLASS}>
              {t("luchikey.keys.createGroup")}
            </Label>
            <ScenarioPicker
              groups={groups}
              groupRates={groupRates}
              activeScenario={activeScenario}
              disabled={submitting}
              onSelect={(scenario, picked) => {
                setActiveScenario(scenario);
                if (picked) {
                  const value = String(picked.id);
                  if (value !== groupId) {
                    setAllowedModels([]);
                  }
                  setGroupId(value);
                  setExtraGroupIds((current) =>
                    current.filter((id) => String(id) !== value),
                  );
                  setError(null);
                }
              }}
            />
            <GroupSelector
              groups={groups}
              value={groupId}
              groupRates={groupRates}
              loading={groupsLoading}
              disabled={submitting}
              listMaxHeightClass="max-h-[240px]"
              onChange={(value) => {
                if (value !== groupId) {
                  setAllowedModels([]);
                }
                setGroupId(value);
                setActiveScenario(null);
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
                      group: formatLocalizedGroupName(
                        selectedGroup,
                        i18n.language,
                      ),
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
              <span className="shrink-0">{t("luchikey.keys.moreOptions")}</span>
              <span className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
                {!moreOpen &&
                  advancedBadges.map((badge) => (
                    <span
                      key={badge}
                      className="max-w-full truncate rounded-full bg-[var(--lk-selected)] px-2 py-0.5 text-[11px] font-semibold text-[var(--lk-ink-1)]"
                    >
                      {badge}
                    </span>
                  ))}
              </span>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  "lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-icon)] motion-safe:transition-transform",
                  moreOpen && "rotate-180",
                )}
              />
            </button>

            {moreOpen && (
              <div
                id={ids.morePanel}
                className="flex flex-col gap-3.5 px-3 pb-3 pt-2"
              >
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor={ids.customKeyToggle}
                    className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-[var(--lk-ink-1)]"
                  >
                    <Checkbox
                      id={ids.customKeyToggle}
                      checked={useCustomKey}
                      onCheckedChange={(checked) => {
                        setUseCustomKey(checked === true);
                        clearFieldError("customKey");
                      }}
                    />
                    {t("luchikey.keyTools.customKey.toggle")}
                  </label>
                  {useCustomKey && (
                    <div className="flex flex-col gap-1.5 ps-6">
                      <PasswordInput
                        id={ids.customKey}
                        maxLength={CUSTOM_KEY_MAX}
                        autoComplete="off"
                        spellCheck={false}
                        className={cn(FIELD_CLASS, "font-mono")}
                        placeholder={t(
                          "luchikey.keyTools.customKey.placeholder",
                        )}
                        value={customKey}
                        onValueChange={(value) => {
                          setCustomKey(value);
                          clearFieldError("customKey");
                        }}
                        {...invalidProps(ids.customKey, fieldErrors.customKey)}
                      />
                      {fieldErrors.customKey && (
                        <FieldError id={fieldErrorId(ids.customKey)}>
                          {fieldErrors.customKey}
                        </FieldError>
                      )}
                      <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                        {t("luchikey.keyTools.customKey.hint")}
                      </p>
                    </div>
                  )}
                </div>
                {multiGroupEnabled &&
                  groupId &&
                  (groups.length > 1 || extraGroupIds.length > 0) && (
                    <ExtraGroupsPicker
                      primaryId={Number(groupId)}
                      value={extraGroupIds}
                      onChange={setExtraGroupIds}
                      groups={groups}
                      groupRates={groupRates}
                      disabled={submitting}
                      multiGroupEnabled={multiGroupEnabled}
                    />
                  )}
                {groupId && (
                  <AllowedModelsPicker
                    groupIds={
                      multiGroupEnabled
                        ? [Number(groupId), ...extraGroupIds]
                        : [Number(groupId)]
                    }
                    value={allowedModels}
                    onChange={(next) => {
                      setAllowedModels(next);
                      setError(null);
                    }}
                    onOutOfGroupChange={handleOutOfGroupChange}
                    disabled={submitting}
                  />
                )}
                <CreateKeyQuotaField
                  id={ids.quota}
                  quota={quota}
                  error={fieldErrors.quota}
                  onQuotaChange={(value) => {
                    setQuota(value);
                    clearFieldError("quota");
                  }}
                />
                <CreateExpiryField
                  id={ids.expiry}
                  mode={expiryMode}
                  customAt={customExpiryAt}
                  error={fieldErrors.expiry}
                  disabled={submitting}
                  onModeChange={(mode) => {
                    setExpiryMode(mode);
                    clearFieldError("expiry");
                  }}
                  onCustomAtChange={(value) => {
                    setCustomExpiryAt(value);
                    clearFieldError("expiry");
                  }}
                />
                <div className="flex flex-col gap-2 border-t border-[var(--lk-line)] pt-2.5">
                  <span className="text-[12px] font-bold leading-4 text-[var(--lk-ink-2)]">
                    {t("luchikey.keyTools.createLimits.sectionTitle")}
                  </span>
                  <KeyLimitInputs
                    ids={ids}
                    values={{
                      concurrencyLimit,
                      rateLimit5h,
                      rateLimit1d,
                      rateLimit7d,
                      ipWhitelist,
                      ipBlacklist,
                    }}
                    errors={fieldErrors}
                    disabled={submitting}
                    onChange={(field, value) => {
                      clearFieldError(field);
                      if (field === "concurrencyLimit") {
                        setConcurrencyLimit(value);
                      } else if (field === "rateLimit5h") {
                        setRateLimit5h(value);
                      } else if (field === "rateLimit1d") {
                        setRateLimit1d(value);
                      } else if (field === "rateLimit7d") {
                        setRateLimit7d(value);
                      } else if (field === "ipWhitelist") {
                        setIpWhitelist(value);
                      } else {
                        setIpBlacklist(value);
                      }
                    }}
                  />
                </div>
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
                  name: formatLocalizedGroupName(selectedGroup, i18n.language),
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
            {/* 没选分组或所选分组已失效时不能点：左边那行已经写着「请先选择一个分组」 */}
            <PillButton
              type="submit"
              loading={submitting}
              disabled={!selectedGroup}
            >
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
