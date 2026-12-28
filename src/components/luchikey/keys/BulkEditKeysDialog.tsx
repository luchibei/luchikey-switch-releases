import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, TriangleAlert } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { RelayAppId } from "@/config/edition";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import {
  MAX_ALLOWED_MODEL_BYTES,
  MAX_ALLOWED_MODELS,
  keyEditApi,
} from "@/lib/api/relayKeyEdit";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { relayBaseUrlFor, supportedTools } from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys, usePublicSettings } from "../account/queries";
import {
  INITIAL_BULK_EDIT_VALUES,
  buildBulkKeyUpdate,
  bulkUpdateFromForm,
  type BulkEditFormValues,
} from "./bulkEditForm";
import { formatBulkFailureLines, runBulk } from "./bulkKeyActions";
import { AllowedModelsPicker } from "./AllowedModelsPicker";
import { ExtraGroupsPicker, unavailableGroupIds } from "./ExtraGroupsPicker";
import { GroupSelector } from "./GroupSelector";
import {
  toolsUsingKey,
  unreadyToolApps,
  type ToolKeyState,
} from "./useToolKeys";

interface BulkEditKeysDialogProps {
  keys: readonly RelayApiKey[];
  open: boolean;
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  toolKeys?: Record<RelayAppId, ToolKeyState>;
  onClose: () => void;
  onSuccess: () => void;
  onPartialFailure?: (failedIds: number[]) => void;
}

export function BulkEditKeysDialog({
  keys,
  open,
  groups,
  groupRates,
  toolKeys,
  onClose,
  onSuccess,
  onPartialFailure,
}: BulkEditKeysDialogProps) {
  const [busy, setBusy] = useState(false);

  return (
    <Dialog
      open={open && keys.length > 0}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent
        className="max-w-[620px]"
        data-testid="lk-bulk-edit-keys-dialog"
      >
        {open && keys.length > 0 && (
          <BulkEditBody
            initialKeys={keys}
            groups={groups}
            groupRates={groupRates}
            toolKeys={toolKeys}
            busy={busy}
            onBusyChange={setBusy}
            onClose={onClose}
            onSuccess={onSuccess}
            onPartialFailure={onPartialFailure}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function BulkEditBody({
  initialKeys,
  groups,
  groupRates,
  toolKeys,
  busy,
  onBusyChange,
  onClose,
  onSuccess,
  onPartialFailure,
}: {
  initialKeys: readonly RelayApiKey[];
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  toolKeys?: Record<RelayAppId, ToolKeyState>;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onSuccess: () => void;
  onPartialFailure?: (failedIds: number[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const multiGroupEnabled =
    usePublicSettings().data?.apiKeyMultiGroupEnabled !== false;
  const [targets, setTargets] = useState<readonly RelayApiKey[]>(initialKeys);
  const [values, setValues] = useState<BulkEditFormValues>(
    INITIAL_BULK_EDIT_VALUES,
  );
  const [outOfGroupModels, setOutOfGroupModels] = useState<readonly string[]>(
    [],
  );
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState<string[]>([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onBusyChange(false);
    };
  }, [onBusyChange]);

  const handleOutOfGroupChange = useCallback((models: readonly string[]) => {
    setOutOfGroupModels(models);
  }, []);

  const set = <K extends keyof BulkEditFormValues>(
    field: K,
    value: BulkEditFormValues[K],
  ) => {
    setValues((current) => ({ ...current, [field]: value }));
    setError(null);
  };

  const warning = useMemo(
    () =>
      bulkChangeWarning(
        t,
        locale,
        targets,
        values,
        groups,
        toolKeys,
        multiGroupEnabled,
      ),
    [t, locale, targets, values, groups, toolKeys, multiGroupEnabled],
  );

  const allowedModelsGroupIds = useMemo(() => {
    if (values.applyGroup && values.groupId) {
      return [
        Number(values.groupId),
        ...(values.applyExtraGroups ? values.extraGroupIds : []),
      ];
    }
    if (targets.length === 0) return [];
    const perKeySets = targets.map((item) => {
      const ids = (item.groupIds ?? [item.groupId]).filter(
        (id): id is number =>
          typeof id === "number" && Number.isInteger(id) && id > 0,
      );
      return new Set(ids);
    });
    const first = perKeySets[0];
    return [...first].filter((id) => perKeySets.every((s) => s.has(id)));
  }, [
    values.applyGroup,
    values.groupId,
    values.applyExtraGroups,
    values.extraGroupIds,
    targets,
  ]);
  const disjointTargetGroups =
    !values.applyGroup &&
    targets.length > 1 &&
    allowedModelsGroupIds.length === 0;

  const ids = {
    quota: useId(),
    concurrency: useId(),
    rate5h: useId(),
    rate1d: useId(),
    rate7d: useId(),
    expiry: useId(),
    never: useId(),
    whitelist: useId(),
    blacklist: useId(),
  };

  const submit = async () => {
    if (inFlightRef.current || busy) return;
    const effectiveValues = multiGroupEnabled
      ? values
      : { ...values, applyExtraGroups: false, extraGroupIds: [] };
    if (effectiveValues.applyGroup) {
      if (groups.length === 0) {
        setError(t("luchikey.extraGroups.notLoaded"));
        return;
      }
      if (
        effectiveValues.groupId &&
        !groups.some((group) => String(group.id) === effectiveValues.groupId)
      ) {
        setError(
          t("luchikey.extraGroups.primaryUnavailable", {
            id: effectiveValues.groupId,
          }),
        );
        return;
      }
      if (
        effectiveValues.applyExtraGroups &&
        unavailableGroupIds(effectiveValues.extraGroupIds, groups).length > 0
      ) {
        setError(t("luchikey.extraGroups.unavailableHint"));
        return;
      }
    }
    const diff = bulkUpdateFromForm(effectiveValues);
    if ("problem" in diff) {
      if (diff.problem === "nothingChecked") {
        setError(t("luchikey.keyTools.bulk.nothingChecked"));
      } else if (diff.problem === "badAllowedModelsCount") {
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
    if (effectiveValues.applyAllowedModels && outOfGroupModels.length > 0) {
      setError(
        t("luchikey.keyTools.allowedModels.outOfGroupSaveError", {
          count: outOfGroupModels.length,
          defaultValue:
            "有 {{count}} 个已选模型不在当前分组中，请先移除不支持的模型或清空模型白名单后再保存。",
        }),
      );
      return;
    }

    inFlightRef.current = true;
    onBusyChange(true);
    setError(null);
    setFailures([]);
    const profile = captureProfileTarget(queryClient);

    try {
      const result = await runBulk(
        targets,
        (item) =>
          keyEditApi.update(
            item.id,
            buildBulkKeyUpdate(diff.update, item, effectiveValues),
          ),
        reportError,
      );

      if (!mountedRef.current || !isSameSessionTarget(queryClient, profile)) {
        return;
      }

      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
      for (const item of result.succeeded) {
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.keyDetail(item.id),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.accountUsage,
      });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.keyRisks,
      });

      if (result.failed.length === 0 && result.skipped.length === 0) {
        toast.success(
          t("luchikey.keyTools.bulk.editDone", {
            count: result.succeeded.length,
          }),
        );
        onSuccess();
        return;
      }

      const lines = formatBulkFailureLines(t, result);
      const remaining = [
        ...result.failed.map((f) => f.item),
        ...result.skipped,
      ];
      setFailures(lines);
      toast.error(
        t("luchikey.keyTools.bulk.partialDone", {
          success: result.succeeded.length,
          failed: result.failed.length + result.skipped.length,
        }),
      );
      setTargets(remaining);
      onPartialFailure?.(remaining.map((item) => item.id));
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) onBusyChange(false);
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
        icon={Pencil}
        title={t("luchikey.keyTools.bulk.editTitle", { count: targets.length })}
        description={t("luchikey.keyTools.bulk.editHint")}
      />
      <div className="flex min-h-0 flex-auto flex-col gap-3.5 overflow-y-auto px-7 py-2.5">
        <fieldset
          disabled={busy}
          role="presentation"
          className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
        >
          <BulkSection
            checked={values.applyGroup}
            onCheckedChange={(checked) => set("applyGroup", checked)}
            label={t("luchikey.keyEdit.group")}
          >
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.keyTools.bulk.groupHint")}
            </p>
            <GroupSelector
              groups={groups}
              value={values.groupId}
              groupRates={groupRates}
              listMaxHeightClass="max-h-[200px]"
              onChange={(value) => {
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
            {multiGroupEnabled && values.groupId && groups.length > 1 && (
              <div className="flex flex-col gap-2 pt-1">
                <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-[var(--lk-ink-2)]">
                  <Checkbox
                    checked={values.applyExtraGroups}
                    onCheckedChange={(c) => set("applyExtraGroups", c === true)}
                  />
                  {t("luchikey.keyTools.bulk.extraGroupsToggle")}
                </label>
                {values.applyExtraGroups && (
                  <ExtraGroupsPicker
                    primaryId={Number(values.groupId)}
                    value={values.extraGroupIds}
                    onChange={(next) => set("extraGroupIds", next)}
                    groups={groups}
                    groupRates={groupRates}
                    multiGroupEnabled={multiGroupEnabled}
                  />
                )}
              </div>
            )}
          </BulkSection>

          <BulkSection
            checked={values.applyStatus}
            onCheckedChange={(checked) => set("applyStatus", checked)}
            label={t("luchikey.keyEdit.status")}
          >
            <SegmentedSwitch
              ariaLabel={t("luchikey.keyEdit.status")}
              value={values.active ? "active" : "inactive"}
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
          </BulkSection>

          <BulkSection
            checked={values.applyQuota}
            onCheckedChange={(checked) => set("applyQuota", checked)}
            label={t("luchikey.keyEdit.quota")}
          >
            <Input
              id={ids.quota}
              inputMode="decimal"
              className={FIELD_CLASS}
              placeholder={t("luchikey.keyEdit.unlimited")}
              value={values.quota}
              onChange={(event) => set("quota", event.target.value)}
            />
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.keyTools.bulk.limitHint")}
            </p>
          </BulkSection>

          <BulkSection
            checked={values.applyConcurrency}
            onCheckedChange={(checked) => set("applyConcurrency", checked)}
            label={t("luchikey.keyEdit.concurrency")}
          >
            <Input
              id={ids.concurrency}
              inputMode="numeric"
              className={FIELD_CLASS}
              placeholder={t("luchikey.keyEdit.unlimited")}
              value={values.concurrencyLimit}
              onChange={(event) => set("concurrencyLimit", event.target.value)}
            />
          </BulkSection>

          <BulkSection
            checked={values.applyRate5h}
            onCheckedChange={(checked) => set("applyRate5h", checked)}
            label={t("luchikey.keyEdit.rate5h")}
          >
            <Input
              id={ids.rate5h}
              inputMode="decimal"
              className={FIELD_CLASS}
              placeholder={t("luchikey.keyEdit.unlimited")}
              value={values.rateLimit5h}
              onChange={(event) => set("rateLimit5h", event.target.value)}
            />
          </BulkSection>

          <BulkSection
            checked={values.applyRate1d}
            onCheckedChange={(checked) => set("applyRate1d", checked)}
            label={t("luchikey.keyEdit.rate1d")}
          >
            <Input
              id={ids.rate1d}
              inputMode="decimal"
              className={FIELD_CLASS}
              placeholder={t("luchikey.keyEdit.unlimited")}
              value={values.rateLimit1d}
              onChange={(event) => set("rateLimit1d", event.target.value)}
            />
          </BulkSection>

          <BulkSection
            checked={values.applyRate7d}
            onCheckedChange={(checked) => set("applyRate7d", checked)}
            label={t("luchikey.keyEdit.rate7d")}
          >
            <Input
              id={ids.rate7d}
              inputMode="decimal"
              className={FIELD_CLASS}
              placeholder={t("luchikey.keyEdit.unlimited")}
              value={values.rateLimit7d}
              onChange={(event) => set("rateLimit7d", event.target.value)}
            />
          </BulkSection>

          <BulkSection
            checked={values.applyExpiry}
            onCheckedChange={(checked) => set("applyExpiry", checked)}
            label={t("luchikey.keyEdit.expiry")}
          >
            <Input
              id={ids.expiry}
              type="datetime-local"
              step={60}
              disabled={values.neverExpires}
              className={FIELD_CLASS}
              value={values.expiryAt}
              onChange={(event) => set("expiryAt", event.target.value)}
            />
            <label
              htmlFor={ids.never}
              className="flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-[var(--lk-ink-2)]"
            >
              <Checkbox
                id={ids.never}
                checked={values.neverExpires}
                onCheckedChange={(c) => set("neverExpires", c === true)}
              />
              {t("luchikey.keyEdit.neverExpires")}
            </label>
          </BulkSection>

          <BulkSection
            checked={Boolean(values.applyAllowedModels)}
            onCheckedChange={(checked) => set("applyAllowedModels", checked)}
            label={t("luchikey.keyTools.allowedModels.label")}
          >
            {disjointTargetGroups && (
              <p className="m-0 mb-1.5 text-[12px] text-[var(--lk-status-warn-fg)]">
                {t("luchikey.keyTools.bulk.disjointGroupModels", {
                  defaultValue:
                    "所选 Key 分属不同分组且无共同分组，请先统一分组或分别修改模型白名单。",
                })}
              </p>
            )}
            <AllowedModelsPicker
              groupIds={allowedModelsGroupIds}
              value={values.allowedModels ?? []}
              onChange={(next) => set("allowedModels", next)}
              onOutOfGroupChange={handleOutOfGroupChange}
              disabled={busy}
            />
          </BulkSection>

          <BulkSection
            checked={values.applyIpWhitelist}
            onCheckedChange={(checked) => set("applyIpWhitelist", checked)}
            label={t("luchikey.keyEdit.ipWhitelist")}
          >
            <Textarea
              id={ids.whitelist}
              rows={3}
              className="rounded-[14px] font-mono text-[12.5px]"
              placeholder={t("luchikey.keyEdit.ipPlaceholder")}
              value={values.ipWhitelist}
              onChange={(event) => set("ipWhitelist", event.target.value)}
            />
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.keyTools.bulk.ipHint")}
            </p>
          </BulkSection>

          <BulkSection
            checked={values.applyIpBlacklist}
            onCheckedChange={(checked) => set("applyIpBlacklist", checked)}
            label={t("luchikey.keyEdit.ipBlacklist")}
          >
            <Textarea
              id={ids.blacklist}
              rows={3}
              className="rounded-[14px] font-mono text-[12.5px]"
              placeholder={t("luchikey.keyEdit.ipPlaceholder")}
              value={values.ipBlacklist}
              onChange={(event) => set("ipBlacklist", event.target.value)}
            />
          </BulkSection>
        </fieldset>
      </div>
      {(warning || failures.length > 0) && (
        <div className="flex flex-col gap-2 px-7 pt-2">
          {warning && (
            <p className="m-0 flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]">
              <TriangleAlert
                aria-hidden="true"
                className="lk-icon mt-px h-4 w-4 shrink-0"
              />
              <span className="min-w-0">{warning}</span>
            </p>
          )}
          {failures.length > 0 && (
            <div className="max-h-[120px] overflow-y-auto rounded-[14px] bg-[var(--lk-status-exhausted-bg)] p-3 text-[12px] text-[var(--lk-status-exhausted-fg)]">
              <p className="m-0 mb-1 font-bold">
                {t("luchikey.keyTools.bulk.retryHint")}
              </p>
              <ul className="m-0 flex list-none flex-col gap-0.5 ps-0">
                {failures.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <DialogActions error={error}>
        <PillButton
          type="button"
          variant="muted"
          disabled={busy}
          onClick={onClose}
        >
          {t("common.cancel")}
        </PillButton>
        <PillButton type="submit" loading={busy}>
          {t("luchikey.keyTools.bulk.applySubmit", { count: targets.length })}
        </PillButton>
      </DialogActions>
    </form>
  );
}

function bulkChangeWarning(
  t: ReturnType<typeof useTranslation>["t"],
  locale: string,
  targets: readonly RelayApiKey[],
  values: BulkEditFormValues,
  groups: readonly RelayGroup[],
  toolKeys: Record<RelayAppId, ToolKeyState> | undefined,
  multiGroupEnabled: boolean,
): string | null {
  if (!toolKeys || targets.length === 0) return null;
  const formatApps = (apps: readonly RelayAppId[]) =>
    formatAppList(
      apps.map((app) => APP_DISPLAY_NAME[app]),
      locale,
    );
  const inUseApps = [
    ...new Set(targets.flatMap((key) => toolsUsingKey(toolKeys, key.key))),
  ];
  const unready = unreadyToolApps(toolKeys);

  if (values.applyStatus && !values.active) {
    if (inUseApps.length > 0) {
      return t("luchikey.keyTools.bulk.disableMessage", {
        apps: formatApps(inUseApps),
      });
    }
    if (unready.length > 0) {
      return t("luchikey.keyTools.bulk.disableUnknownMessage", {
        apps: formatApps(unready),
      });
    }
  }

  if (values.applyGroup && values.groupId && inUseApps.length > 0) {
    const primary = Number(values.groupId);
    const lost = new Set<RelayAppId>();
    let baseUrlChanges = false;
    for (const key of targets) {
      const usedBy = toolsUsingKey(toolKeys, key.key);
      if (usedBy.length === 0) continue;
      const beforeTools = supportedTools(key, groups);
      const nextGroupIds =
        multiGroupEnabled && values.applyExtraGroups
          ? [
              ...new Set([
                primary,
                ...values.extraGroupIds.filter((id) => id !== primary),
              ]),
            ]
          : [
              primary,
              ...(key.groupIds ?? []).filter(
                (id) => id !== key.groupId && id !== primary,
              ),
            ];
      const nextShape = {
        groupId: primary,
        groupIds: nextGroupIds,
        group: groups.find((g) => g.id === primary) ?? null,
      };
      const afterTools = supportedTools(nextShape, groups);
      for (const app of usedBy) {
        if (beforeTools.includes(app) && !afterTools.includes(app)) {
          lost.add(app);
        }
      }
      if (relayBaseUrlFor(key, groups) !== relayBaseUrlFor(nextShape, groups)) {
        baseUrlChanges = true;
      }
    }
    if (lost.size > 0) {
      return t("luchikey.keyEdit.groupLosesTools", {
        apps: formatApps([...lost]),
      });
    }
    if (baseUrlChanges) {
      return t("luchikey.extraGroups.baseUrlChanges", {
        apps: formatApps(inUseApps),
      });
    }
  }

  return null;
}

function BulkSection({
  checked,
  onCheckedChange,
  label,
  children,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-page)] p-3">
      <label
        htmlFor={id}
        className="flex cursor-pointer items-center gap-2 text-[13px] font-bold text-[var(--lk-ink-1)]"
      >
        <Checkbox
          id={id}
          checked={checked}
          onCheckedChange={(state) => onCheckedChange(state === true)}
        />
        {label}
      </label>
      {checked && <div className="mt-2.5 flex flex-col gap-2">{children}</div>}
    </div>
  );
}
