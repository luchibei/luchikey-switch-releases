import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { AppWindow, Eye, EyeOff, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { providersApi } from "@/lib/api";
import { toast } from "@/lib/toast";
import { RELAY_APPS, type RelayAppId } from "@/config/edition";
import {
  applyRelayKey,
  checkRelayKey,
  formatAppList,
  type RelayKeyCheck,
} from "@/lib/luchikey/relay";
import { useOpenRelayConsole } from "./useOpenRelayConsole";
import { useAccountKeyBaseUrl } from "./useRelayActions";

/** 输入停下来这么久之后再去识别 Key，免得边粘贴边发请求 */
const CHECK_DEBOUNCE_MS = 500;
/** 比这还短的不可能是完整的 Key，不发请求 */
const MIN_KEY_LENGTH = 12;

type CheckState = { status: "idle" } | { status: "checking" } | RelayKeyCheck;

interface RelaySetupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 从哪个工具的页面打开的：默认勾选它 */
  initialApp: RelayAppId;
}

const appNames = (apps: readonly RelayAppId[], language: string | undefined) =>
  formatAppList(
    apps.map((app) => APP_DISPLAY_NAME[app]),
    language,
  );

/**
 * 粘贴 API Key → 识别它能用于哪些工具 → 建好中转站卡片并切过去。
 * 识别只用来预选和提示，识别不出来（网络不通等）时仍然可以手动勾选后保存。
 */
export function RelaySetupDialog({
  open,
  onOpenChange,
  initialApp,
}: RelaySetupDialogProps) {
  const { t, i18n } = useTranslation();
  const openConsole = useOpenRelayConsole();
  const queryClient = useQueryClient();
  const accountKeyBaseUrl = useAccountKeyBaseUrl();
  const keyInputId = useId();
  const activateId = useId();

  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [selected, setSelected] = useState<readonly RelayAppId[]>([initialApp]);
  const [activate, setActivate] = useState(true);
  const [check, setCheck] = useState<CheckState>({ status: "idle" });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // 只认最后一次输入对应的识别结果
  const latestKey = useRef("");

  // 每次打开都从头开始：不把上次粘贴的 Key 留在界面上
  useEffect(() => {
    if (!open) return;
    setApiKey("");
    setShowKey(false);
    setSelected([initialApp]);
    setActivate(true);
    setCheck({ status: "idle" });
    setSaving(false);
    setFormError(null);
    latestKey.current = "";
  }, [open, initialApp]);

  const trimmedKey = apiKey.trim();

  useEffect(() => {
    latestKey.current = trimmedKey;
    if (!open || trimmedKey.length < MIN_KEY_LENGTH) {
      setCheck({ status: "idle" });
      return;
    }
    setCheck({ status: "checking" });
    const timer = setTimeout(() => {
      void checkRelayKey(trimmedKey).then((result) => {
        if (latestKey.current !== trimmedKey) return;
        setCheck(result);
        if (result.status === "ok" && result.apps.length > 0) {
          setSelected(result.apps);
        }
      });
    }, CHECK_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [open, trimmedKey]);

  const toggleApp = (app: RelayAppId, checked: boolean) => {
    setFormError(null);
    setSelected((current) =>
      RELAY_APPS.filter((item) =>
        item === app ? checked : current.includes(item),
      ),
    );
  };

  const detectedApps = check.status === "ok" ? check.apps : null;

  const handleSave = async () => {
    if (!trimmedKey) {
      setFormError(t("luchikey.setup.needKey"));
      return;
    }
    if (selected.length === 0) {
      setFormError(t("luchikey.setup.needApp"));
      return;
    }
    setFormError(null);
    setSaving(true);
    try {
      // 识别还没出结果（刚粘贴就点了保存）：等这一次识别，不拿默认模型去建卡；
      // 识别出能用的工具时按识别结果来，和识别完成时自动勾选的一样
      let verified: CheckState = check;
      let apps = selected;
      if (verified.status === "idle" || verified.status === "checking") {
        verified = await checkRelayKey(trimmedKey);
        if (verified.status === "ok" && verified.apps.length > 0) {
          apps = verified.apps;
        }
        if (latestKey.current === trimmedKey) {
          setCheck(verified);
          setSelected(apps);
        }
      }
      if (verified.status === "invalid") {
        setFormError(t("luchikey.setup.invalidKey"));
        return;
      }
      const results = await applyRelayKey({
        apiKey: trimmedKey,
        apps,
        activate,
        models: verified.status === "ok" ? verified.models : undefined,
        catalog: verified.status === "ok" ? verified.catalog : undefined,
        // 是当前账号里的 Key 时按它的分组定请求地址（把以前写进去的 /antigravity 改回来）
        baseUrl: await accountKeyBaseUrl(trimmedKey),
      });

      await Promise.all(
        results.map((result) =>
          queryClient.invalidateQueries({
            queryKey: ["providers", result.appId],
          }),
        ),
      );
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      try {
        await providersApi.updateTrayMenu();
      } catch (error) {
        console.error("[luchikey] Failed to update tray menu", error);
      }

      const succeeded = results.filter((result) => result.ok);
      const failed = results.filter((result) => !result.ok);
      for (const result of failed) {
        toast.error(
          t("luchikey.setup.failed", {
            app: APP_DISPLAY_NAME[result.appId],
            error: result.error ?? t("common.unknown"),
          }),
          { duration: 8000, closeButton: true },
        );
      }
      if (succeeded.length > 0) {
        const apps = appNames(
          succeeded.map((result) => result.appId),
          i18n.language,
        );
        toast.success(
          activate
            ? t("luchikey.setup.switched", { apps })
            : t("luchikey.setup.saved", { apps }),
          {
            description: activate
              ? t("luchikey.switch.restartHint")
              : undefined,
            duration: 6000,
            closeButton: true,
          },
        );
      }
      if (failed.length === 0) {
        onOpenChange(false);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-w-md" data-testid="relay-setup-dialog">
        <DialogHeader>
          <DialogTitle>{t("luchikey.setup.title")}</DialogTitle>
          <DialogDescription>
            {t("luchikey.setup.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 py-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor={keyInputId}>
                {t("luchikey.setup.apiKeyLabel")}
              </Label>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-caption text-action-text hover:underline"
                // LuchiKey 版：控制台在应用自己的窗口里打开
                onClick={() => void openConsole("keys")}
              >
                {t("luchikey.setup.getKey")}
                <AppWindow className="h-3 w-3" aria-hidden />
              </button>
            </div>
            <div className="relative">
              <Input
                id={keyInputId}
                type={showKey ? "text" : "password"}
                value={apiKey}
                placeholder={t("luchikey.setup.apiKeyPlaceholder")}
                aria-invalid={check.status === "invalid"}
                className="pr-9 font-mono"
                autoFocus
                onChange={(event) => {
                  setFormError(null);
                  setApiKey(event.target.value);
                }}
              />
              <button
                type="button"
                className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-fg-3 hover:text-fg-1"
                aria-label={
                  showKey
                    ? t("luchikey.setup.hideKey")
                    : t("luchikey.setup.showKey")
                }
                onClick={() => setShowKey((value) => !value)}
              >
                {showKey ? (
                  <EyeOff className="h-4 w-4" aria-hidden />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden />
                )}
              </button>
            </div>
            <KeyCheckLine check={check} />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-body font-medium text-fg-1">
              {t("luchikey.setup.appsLabel")}
            </legend>
            {RELAY_APPS.map((app) => {
              const notInKey =
                detectedApps !== null &&
                detectedApps.length > 0 &&
                !detectedApps.includes(app);
              return (
                <label
                  key={app}
                  className="flex cursor-pointer items-start gap-2 text-body text-fg-1"
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={selected.includes(app)}
                    onCheckedChange={(checked) => toggleApp(app, checked)}
                    aria-label={APP_DISPLAY_NAME[app]}
                  />
                  <span>
                    {APP_DISPLAY_NAME[app]}
                    {notInKey && (
                      <span className="block text-caption text-fg-3">
                        {t("luchikey.setup.notForApp", {
                          app: APP_DISPLAY_NAME[app],
                        })}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </fieldset>

          <div className="flex items-center justify-between gap-3">
            <Label htmlFor={activateId} className="font-normal">
              {t("luchikey.setup.activate")}
            </Label>
            <Switch
              id={activateId}
              checked={activate}
              onCheckedChange={setActivate}
            />
          </div>

          {formError && (
            <p role="alert" className="text-caption text-danger-text">
              {formError}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="neutral"
            size="regular"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t("luchikey.setup.cancel")}
          </Button>
          <Button
            variant="solid"
            size="regular"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {saving
              ? t("luchikey.setup.saving")
              : activate
                ? t("luchikey.setup.save")
                : t("luchikey.setup.saveOnly")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Key 输入框下面的一行状态：识别中、识别结果或出错原因。 */
function KeyCheckLine({ check }: { check: CheckState }) {
  const { t, i18n } = useTranslation();
  if (check.status === "idle") return null;

  const base = "text-caption";
  if (check.status === "checking") {
    return (
      <p className={`${base} flex items-center gap-1.5 text-fg-3`}>
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        {t("luchikey.setup.detecting")}
      </p>
    );
  }
  if (check.status === "invalid") {
    return (
      <p role="alert" className={`${base} text-danger-text`}>
        {t("luchikey.setup.invalidKey")}
      </p>
    );
  }
  if (check.status === "error") {
    return (
      <p className={`${base} text-warning-text`}>
        {t("luchikey.setup.detectFailed", { error: check.message })}
      </p>
    );
  }
  return (
    <p className={`${base} text-fg-2`}>
      {check.apps.length > 0
        ? t("luchikey.setup.detected", {
            apps: appNames(check.apps, i18n.language),
          })
        : t("luchikey.setup.detectedNone")}
    </p>
  );
}
