import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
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
import { toast } from "@/lib/toast";
import { formatAppList } from "@/lib/luchikey/relay";
import { groupTools } from "@/lib/luchikey/keyTools";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { ApplyKeyStep } from "./ApplyKeyStep";
import {
  KEY_DIALOG_CLASS,
  KeyDialogFooter,
  KeyDialogHeader,
  KeyFormAlert,
} from "./keyDialogParts";

const MAX_EXPIRY_DAYS = 3650;
const MAX_NAME_LENGTH = 100;
/** 分组下拉里分组名、倍率、工具之间的分隔 */
const GROUP_LABEL_SEPARATOR = " · ";

interface CreateKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: RelayGroup[];
  /** 建好之后（刷新列表） */
  onCreated: () => void;
}

/** 新建 Key → 问「用于哪些工具」→ 写配置并切到中转站。 */
export function CreateKeyDialog({
  open,
  onOpenChange,
  groups,
  onCreated,
}: CreateKeyDialogProps) {
  const { t } = useTranslation();
  const [created, setCreated] = useState<RelayApiKey | null>(null);

  useEffect(() => {
    if (open) setCreated(null);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={KEY_DIALOG_CLASS}
        data-testid="lk-create-key-dialog"
      >
        {created ? (
          <ApplyKeyStep
            apiKey={created}
            groups={groups}
            onDone={() => onOpenChange(false)}
          />
        ) : (
          <FormStep
            groups={groups}
            onCancel={() => onOpenChange(false)}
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

function parseOptionalNumber(raw: string): number | null | "bad" {
  const value = raw.trim();
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : "bad";
}

/** 有效期要是 1–3650 的整数天 */
function isValidExpiryDays(days: number): boolean {
  return Number.isInteger(days) && days >= 1 && days <= MAX_EXPIRY_DAYS;
}

function FormStep({
  groups,
  onCancel,
  onCreated,
}: {
  groups: RelayGroup[];
  onCancel: () => void;
  onCreated: (key: RelayApiKey) => void;
}) {
  const { t, i18n } = useTranslation();
  const { reportError } = useRelayAccount();
  const ids = { name: useId(), quota: useId(), expiry: useId() };
  const [name, setName] = useState("");
  const [groupId, setGroupId] = useState<string>(
    groups.length === 1 ? String(groups[0].id) : "",
  );
  const [quota, setQuota] = useState("");
  const [expiry, setExpiry] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // 分组列表晚于对话框到达时（从别处点「新建 Key」过来）：只有一个分组就替用户选上
  useEffect(() => {
    if (!groupId && groups.length === 1) setGroupId(String(groups[0].id));
  }, [groupId, groups]);
  // 同一份表单（内容没改）再点一次用同一个幂等键：上次其实建成了、只是回应超时，也不会建两把
  const requestId = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 表单内容变了才换新键
    [name, groupId, quota, expiry],
  );

  const groupLabel = (group: RelayGroup) => {
    const tools = groupTools(group);
    return [
      group.name,
      t("luchikey.keys.rate", { rate: group.rateMultiplier }),
      tools.length > 0
        ? formatAppList(
            tools.map((app) => APP_DISPLAY_NAME[app]),
            i18n.language,
          )
        : t("luchikey.keys.noTools"),
    ].join(GROUP_LABEL_SEPARATOR);
  };

  const submit = async () => {
    const quotaValue = parseOptionalNumber(quota);
    const expiryValue = parseOptionalNumber(expiry);
    if (!name.trim()) return setError(t("luchikey.keys.needName"));
    if (!groupId) return setError(t("luchikey.keys.needGroup"));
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
    setSubmitting(true);
    try {
      const key = await relayAccountApi.createKey({
        name: name.trim(),
        groupId: Number(groupId),
        quota: quotaValue,
        expiresInDays: expiryValue,
        requestId,
      });
      onCreated(key);
    } catch (err) {
      setError(
        t("luchikey.keys.createFailed", { error: relayErrorMessage(t, err) }),
      );
      reportError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <KeyDialogHeader
        icon={KeyRound}
        title={t("luchikey.keys.createTitle")}
        description={t("luchikey.keys.createGroupHint")}
      />
      <div className="flex flex-col gap-4 px-7 py-3">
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
          <Select value={groupId} onValueChange={setGroupId}>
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
                  {groupLabel(group)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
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
        {error && <KeyFormAlert>{error}</KeyFormAlert>}
      </div>
      <KeyDialogFooter>
        <PillButton variant="muted" onClick={onCancel}>
          {t("luchikey.keys.cancel")}
        </PillButton>
        <PillButton type="submit" loading={submitting}>
          {submitting
            ? t("luchikey.keys.creating")
            : t("luchikey.keys.createSubmit")}
        </PillButton>
      </KeyDialogFooter>
    </form>
  );
}
