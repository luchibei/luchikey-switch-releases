import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  relayAccountApi,
  type RelayApiKey,
  type RelayGroup,
} from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { toast } from "@/lib/toast";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { ApplyKeyStep } from "./ApplyKeyStep";
import { ExtraGroupsPicker, unavailableGroupIds } from "./ExtraGroupsPicker";
import { groupLabel } from "./groupLabel";

const MAX_EXPIRY_DAYS = 3650;
const MAX_NAME_LENGTH = 100;

interface CreateKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: RelayGroup[];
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
        className={NARROW_DIALOG_CLASS}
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
  groupRates,
  initialGroupId,
  onCancel,
  onSubmittingChange,
  onCreated,
}: {
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  initialGroupId?: number | null;
  onCancel: () => void;
  onSubmittingChange?: (busy: boolean) => void;
  onCreated: (key: RelayApiKey) => void;
}) {
  const { t, i18n } = useTranslation();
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
  const ids = { name: useId(), quota: useId(), expiry: useId() };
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
  // 同一份表单（内容没改）再点一次用同一个幂等键：上次其实建成了、只是回应超时，也不会建两把
  const requestId = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 表单内容变了才换新键
    [name, groupId, extraGroupIds, quota, expiry, openaiServiceTier],
  );

  const submit = async () => {
    if (submitting || inFlightRef.current) return;
    const quotaValue = parseOptionalNumber(quota);
    const expiryValue = parseOptionalNumber(expiry);
    if (!name.trim()) return setError(t("luchikey.keys.needName"));
    if (!groupId) return setError(t("luchikey.keys.needGroup"));
    // 勾着的其他分组在这期间停用了（分组列表刷新过）：先去掉
    if (unavailableGroupIds(extraGroupIds, groups).length > 0) {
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
        name: name.trim(),
        groupId: primary,
        groupIds: extras.length > 0 ? [primary, ...extras] : null,
        quota: quotaValue,
        expiresInDays: expiryValue,
        requestId,
        ...(openaiServiceTier !== "default" && {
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
      <div className="flex max-h-[min(54vh,480px)] flex-col gap-4 overflow-y-auto px-7 py-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.name} className={FIELD_LABEL_CLASS}>
            {t("luchikey.keys.createName")}
          </Label>
          <Input
            id={ids.name}
            autoFocus
            maxLength={MAX_NAME_LENGTH}
            className={FIELD_CLASS}
            placeholder={t("luchikey.keys.createNamePlaceholder")}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label className={FIELD_LABEL_CLASS}>
            {t("luchikey.keys.createGroup")}
          </Label>
          <Select
            value={groupId}
            onValueChange={(value) => {
              setGroupId(value);
              // 选成主分组的那个不再算「其他分组」
              setExtraGroupIds((current) =>
                current.filter((id) => String(id) !== value),
              );
            }}
          >
            <SelectTrigger
              aria-label={t("luchikey.keys.createGroup")}
              className={FIELD_CLASS}
            >
              <SelectValue
                placeholder={t("luchikey.keys.createGroupPlaceholder")}
              />
            </SelectTrigger>
            <SelectContent className="rounded-2xl p-1 shadow-v7-lg">
              {groups.map((group) => (
                <SelectItem
                  key={group.id}
                  value={String(group.id)}
                  className="rounded-xl py-2"
                >
                  {groupLabel(t, group, i18n.language, groupRates)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {groupId && groups.length > 1 && (
          <ExtraGroupsPicker
            primaryId={Number(groupId)}
            value={extraGroupIds}
            onChange={setExtraGroupIds}
            groups={groups}
            groupRates={groupRates}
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
        <div className="flex flex-col gap-1.5">
          <Label className={FIELD_LABEL_CLASS}>
            {t("luchikey.openaiTier.label")}
          </Label>
          <SegmentedSwitch
            ariaLabel={t("luchikey.openaiTier.label")}
            value={openaiServiceTier}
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
        {error && <FormErrorAlert>{error}</FormErrorAlert>}
      </div>
      <DialogActions>
        <PillButton variant="muted" disabled={submitting} onClick={onCancel}>
          {t("luchikey.keys.cancel")}
        </PillButton>
        <PillButton type="submit" loading={submitting}>
          {submitting
            ? t("luchikey.keys.creating")
            : t("luchikey.keys.createSubmit")}
        </PillButton>
      </DialogActions>
    </form>
  );
}
