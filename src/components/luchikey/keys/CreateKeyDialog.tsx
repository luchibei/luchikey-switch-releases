import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, KeyRound } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
  SegmentedSwitch,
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
import { ExtraGroupsPicker, unavailableGroupIds } from "./ExtraGroupsPicker";
import { GroupSelector } from "./GroupSelector";
import { formatGroupRateLabel } from "./groupLabel";

const MAX_EXPIRY_DAYS = 3650;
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

const STRICT_DECIMAL_RE = /^\d+(?:\.\d+)?$/;

function parseOptionalNumber(raw: string): number | null | "bad" {
  const value = raw.trim();
  if (!value) return null;
  if (!STRICT_DECIMAL_RE.test(value)) return "bad";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : "bad";
}

/** 有效期要是 1–3650 的整数天 */
function isValidExpiryDays(days: number): boolean {
  return Number.isInteger(days) && days >= 1 && days <= MAX_EXPIRY_DAYS;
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
  const [openaiServiceTier, setOpenaiServiceTier] = useState<
    "default" | "priority" | "ultrafast"
  >("default");
  const [moreOpen, setMoreOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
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

  const supportsOpenaiTier = useMemo(() => {
    const selected = [
      selectedGroup,
      ...extraGroupIds.map((id) => groups.find((group) => group.id === id)),
    ];
    return selected.some(
      (group) => group?.platform.trim().toLowerCase() === "openai",
    );
  }, [selectedGroup, extraGroupIds, groups]);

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
    if (supportsOpenaiTier && openaiServiceTier !== "default") {
      badges.push(t("luchikey.keys.tierSetBadge"));
    }
    return badges;
  }, [
    extraGroupIds.length,
    quota,
    expiry,
    supportsOpenaiTier,
    openaiServiceTier,
    t,
  ]);

  // 同一份表单（内容没改）再点一次用同一个幂等键：上次其实建成了、只是回应超时，也不会建两把
  const requestId = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 表单内容变了才换新键
    [name, groupId, extraGroupIds, quota, expiry, openaiServiceTier],
  );

  const submit = async () => {
    if (submitting || inFlightRef.current) return;
    if (!groupId) return setError(t("luchikey.keys.needGroup"));
    const effectiveName = name.trim() || selectedGroup?.name.trim() || "";
    if (!effectiveName) return setError(t("luchikey.keys.needName"));
    const quotaValue = parseOptionalNumber(quota);
    const expiryValue = parseOptionalNumber(expiry);
    // 勾着的其他分组在这期间停用了（分组列表刷新过）：先去掉并自动展开面板让用户可移除
    if (unavailableGroupIds(extraGroupIds, groups).length > 0) {
      setMoreOpen(true);
      return setError(t("luchikey.extraGroups.unavailableHint"));
    }
    if (quotaValue === "bad" || (quotaValue !== null && quotaValue < 0)) {
      return setError(t("luchikey.keys.badQuota"));
    }
    if (
      expiryValue === "bad" ||
      (expiryValue !== null && !isValidExpiryDays(expiryValue))
    ) {
      return setError(t("luchikey.keys.badExpiry"));
    }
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
        ...(supportsOpenaiTier &&
          openaiServiceTier !== "default" && {
            openaiDefaultServiceTier: openaiServiceTier,
            openaiDefaultFastMode: true,
          }),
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
              onChange={(event) => setName(event.target.value)}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              {quickNameChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setName(chip)}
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
                <div className="grid grid-cols-2 gap-3">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor={ids.quota} className={FIELD_LABEL_CLASS}>
                      {t("luchikey.keys.createQuota")}
                    </Label>
                    <Input
                      id={ids.quota}
                      inputMode="decimal"
                      className={FIELD_CLASS}
                      placeholder={t("luchikey.keys.createQuotaPlaceholder")}
                      value={quota}
                      onChange={(event) => setQuota(event.target.value)}
                    />
                    <p className="m-0 text-[11px] leading-4 text-[var(--lk-ink-3)]">
                      {t("luchikey.keys.createQuota1to1Hint")}
                    </p>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor={ids.expiry} className={FIELD_LABEL_CLASS}>
                      {t("luchikey.keys.createExpiry")}
                    </Label>
                    <Input
                      id={ids.expiry}
                      inputMode="numeric"
                      className={FIELD_CLASS}
                      placeholder={t("luchikey.keys.createExpiryPlaceholder")}
                      value={expiry}
                      onChange={(event) => setExpiry(event.target.value)}
                    />
                  </div>
                </div>
                {supportsOpenaiTier && (
                  <div className="flex flex-col gap-1.5">
                    <Label className={FIELD_LABEL_CLASS}>
                      {t("luchikey.openaiTier.label")}
                    </Label>
                    <SegmentedSwitch
                      ariaLabel={t("luchikey.openaiTier.label")}
                      value={openaiServiceTier}
                      disabled={submitting}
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
                        setOpenaiServiceTier(
                          value as "default" | "priority" | "ultrafast",
                        )
                      }
                      className="self-start"
                    />
                    <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                      {t("luchikey.openaiTier.hint")}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </fieldset>
        {error && <FormErrorAlert>{error}</FormErrorAlert>}
      </div>
      <DialogActions>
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
            <PillButton type="submit" loading={submitting}>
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
