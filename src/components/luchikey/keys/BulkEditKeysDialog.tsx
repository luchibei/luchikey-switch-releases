import { useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FormErrorAlert,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { keyEditApi } from "@/lib/api/relayKeyEdit";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys, usePublicSettings } from "../account/queries";
import {
  INITIAL_BULK_EDIT_VALUES,
  bulkUpdateFromForm,
  type BulkEditFormValues,
} from "./bulkEditForm";
import { formatBulkFailureLines, runBulk } from "./bulkKeyActions";
import { AllowedModelsPicker } from "./AllowedModelsPicker";
import { ExtraGroupsPicker } from "./ExtraGroupsPicker";
import { GroupSelector } from "./GroupSelector";

interface BulkEditKeysDialogProps {
  keys: readonly RelayApiKey[];
  open: boolean;
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  onClose: () => void;
  onSuccess: () => void;
}

export function BulkEditKeysDialog({
  keys,
  open,
  groups,
  groupRates,
  onClose,
  onSuccess,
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
            busy={busy}
            onBusyChange={setBusy}
            onClose={onClose}
            onSuccess={onSuccess}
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
  busy,
  onBusyChange,
  onClose,
  onSuccess,
}: {
  initialKeys: readonly RelayApiKey[];
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const multiGroupEnabled =
    usePublicSettings().data?.apiKeyMultiGroupEnabled !== false;
  const [targets, setTargets] = useState<readonly RelayApiKey[]>(initialKeys);
  const [values, setValues] = useState<BulkEditFormValues>(
    INITIAL_BULK_EDIT_VALUES,
  );
  const inFlightRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState<string[]>([]);

  const set = <K extends keyof BulkEditFormValues>(
    field: K,
    value: BulkEditFormValues[K],
  ) => {
    setValues((current) => ({ ...current, [field]: value }));
    setError(null);
  };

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
    const diff = bulkUpdateFromForm(effectiveValues);
    if ("problem" in diff) {
      if (diff.problem === "nothingChecked") {
        setError(t("luchikey.keyTools.bulk.nothingChecked"));
      } else {
        setError(t(`luchikey.keyEdit.${diff.problem}`));
      }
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
        (item) => keyEditApi.update(item.id, diff.update),
        reportError,
      );

      if (!isSameSessionTarget(queryClient, profile)) return;

      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.accountUsage,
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
      setFailures(lines);
      toast.error(
        t("luchikey.keyTools.bulk.partialDone", {
          success: result.succeeded.length,
          failed: result.failed.length + result.skipped.length,
        }),
      );
      setTargets([...result.failed.map((f) => f.item), ...result.skipped]);
    } finally {
      inFlightRef.current = false;
      onBusyChange(false);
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
        icon={Pencil}
        title={t("luchikey.keyTools.bulk.editTitle", { count: targets.length })}
        description={t("luchikey.keyTools.bulk.editHint")}
      />
      <div className="flex max-h-[min(70vh,580px)] flex-col gap-3.5 overflow-y-auto px-7 py-2.5">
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
                set("groupId", value);
                set(
                  "extraGroupIds",
                  values.extraGroupIds.filter((id) => String(id) !== value),
                );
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
            <AllowedModelsPicker
              groupIds={
                values.applyGroup && values.groupId
                  ? [
                      Number(values.groupId),
                      ...(values.applyExtraGroups ? values.extraGroupIds : []),
                    ]
                  : targets
                      .flatMap((item) => item.groupIds ?? [item.groupId])
                      .filter((id): id is number => typeof id === "number")
              }
              value={values.allowedModels ?? []}
              onChange={(next) => set("allowedModels", next)}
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

        {failures.length > 0 && (
          <div className="rounded-[14px] bg-[var(--lk-status-exhausted-bg)] p-3 text-[12px] text-[var(--lk-status-exhausted-fg)]">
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
        {error && <FormErrorAlert>{error}</FormErrorAlert>}
      </div>
      <DialogActions>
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
