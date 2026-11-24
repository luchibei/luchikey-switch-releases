import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import type { RelayAppId } from "@/config/edition";
import { formatAppList } from "@/lib/luchikey/relay";
import {
  groupTools,
  relayBaseUrlFor,
  supportedTools,
} from "@/lib/luchikey/keyTools";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useApplyRelayKey } from "../useRelayActions";
import { useRelayAccount } from "../account/RelayAccountProvider";

const MAX_EXPIRY_DAYS = 3650;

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
      <DialogContent className="max-w-md" data-testid="lk-create-key-dialog">
        {created ? (
          <ApplyStep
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
  // 分组列表晚于对话框到达时（从首页点「新建 Key」过来）：只有一个分组就替用户选上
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
    ].join(" · ");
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
      (expiryValue !== null &&
        (!Number.isInteger(expiryValue) ||
          expiryValue < 1 ||
          expiryValue > MAX_EXPIRY_DAYS))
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
      <DialogHeader>
        <DialogTitle>{t("luchikey.keys.createTitle")}</DialogTitle>
        <DialogDescription>
          {t("luchikey.keys.createGroupHint")}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4 px-6 py-3">
        <div className="space-y-1.5">
          <Label htmlFor={ids.name}>{t("luchikey.keys.createName")}</Label>
          <Input
            id={ids.name}
            autoFocus
            maxLength={100}
            placeholder={t("luchikey.keys.createNamePlaceholder")}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label>{t("luchikey.keys.createGroup")}</Label>
          <Select value={groupId} onValueChange={setGroupId}>
            <SelectTrigger aria-label={t("luchikey.keys.createGroup")}>
              <SelectValue
                placeholder={t("luchikey.keys.createGroupPlaceholder")}
              />
            </SelectTrigger>
            <SelectContent>
              {groups.map((group) => (
                <SelectItem key={group.id} value={String(group.id)}>
                  {groupLabel(group)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor={ids.quota}>{t("luchikey.keys.createQuota")}</Label>
            <Input
              id={ids.quota}
              inputMode="decimal"
              placeholder={t("luchikey.keys.createQuotaPlaceholder")}
              value={quota}
              onChange={(event) => setQuota(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={ids.expiry}>
              {t("luchikey.keys.createExpiry")}
            </Label>
            <Input
              id={ids.expiry}
              inputMode="numeric"
              placeholder={t("luchikey.keys.createExpiryPlaceholder")}
              value={expiry}
              onChange={(event) => setExpiry(event.target.value)}
            />
          </div>
        </div>
        {error && (
          <p role="alert" className="text-caption text-danger">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("luchikey.keys.cancel")}
        </Button>
        <Button type="submit" disabled={submitting}>
          {submitting && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
          {submitting
            ? t("luchikey.keys.creating")
            : t("luchikey.keys.createSubmit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ApplyStep({
  apiKey,
  groups,
  onDone,
}: {
  apiKey: RelayApiKey;
  groups: RelayGroup[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const applyKey = useApplyRelayKey();
  const tools = supportedTools(apiKey, groups);
  const [selected, setSelected] = useState<RelayAppId[]>(tools);
  const [applying, setApplying] = useState(false);

  const apply = async () => {
    setApplying(true);
    try {
      const results = await applyKey({
        apiKey: apiKey.key,
        apps: selected,
        baseUrl: relayBaseUrlFor(apiKey, groups),
      });
      if (results.every((result) => result.ok)) onDone();
    } finally {
      setApplying(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t("luchikey.keys.applyTitle", { name: apiKey.name })}
        </DialogTitle>
        <DialogDescription>
          {tools.length > 0
            ? t("luchikey.keys.applyHint")
            : t("luchikey.keys.applyNone")}
        </DialogDescription>
      </DialogHeader>
      {tools.length > 0 && (
        <div className="space-y-2 px-6 py-3">
          {tools.map((app) => (
            <label
              key={app}
              className="flex items-center gap-2 text-body text-fg-1"
            >
              <Checkbox
                checked={selected.includes(app)}
                disabled={applying}
                onCheckedChange={(value) =>
                  setSelected((current) =>
                    value === true
                      ? tools.filter(
                          (item) => item === app || current.includes(item),
                        )
                      : current.filter((item) => item !== app),
                  )
                }
              />
              {APP_DISPLAY_NAME[app]}
            </label>
          ))}
        </div>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onDone} disabled={applying}>
          {t("luchikey.keys.applySkip")}
        </Button>
        {tools.length > 0 && (
          <Button
            onClick={() => void apply()}
            disabled={applying || selected.length === 0}
          >
            {applying && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {t("luchikey.keys.applySubmit")}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
