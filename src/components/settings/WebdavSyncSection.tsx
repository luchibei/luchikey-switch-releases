import { useCallback, useEffect, useId, useRef, useState } from "react";
import { EDITION } from "@/config/edition";
import type { ReactNode } from "react";
import {
  Link2,
  UploadCloud,
  DownloadCloud,
  Loader2,
  Save,
  Check,
  Info,
  AlertTriangle,
  Trash2,
  Eye,
  EyeOff,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { DisabledReason, HelpTip } from "@/components/ui/help-tip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { providersApi, settingsApi } from "@/lib/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import type { SettingsFormState } from "@/hooks/useSettings";
import { useScopedUnsavedChangesTracker } from "@/lib/unsavedChanges";
import { extractErrorMessage } from "@/utils/errorUtils";
import type {
  RemoteSnapshotInfo,
  S3SyncSettings,
  WebDavSyncSettings,
} from "@/types";

// ─── WebDAV service presets ─────────────────────────────────

interface WebDavPreset {
  id: string;
  label: string;
  baseUrl: string;
  hint: string;
  matchPattern?: string; // substring match on URL
}

const WEBDAV_PRESETS: WebDavPreset[] = [
  {
    id: "jianguoyun",
    label: "settings.webdavSync.presets.jianguoyun",
    baseUrl: "https://dav.jianguoyun.com/dav/",
    hint: "settings.webdavSync.presets.jianguoyunHint",
    matchPattern: "jianguoyun.com",
  },
  {
    id: "nextcloud",
    label: "settings.webdavSync.presets.nextcloud",
    baseUrl: "https://your-server/remote.php/dav/files/USERNAME/",
    hint: "settings.webdavSync.presets.nextcloudHint",
    matchPattern: "remote.php/dav",
  },
  {
    id: "synology",
    label: "settings.webdavSync.presets.synology",
    baseUrl: "http://your-nas-ip:5005/",
    hint: "settings.webdavSync.presets.synologyHint",
    matchPattern: ":5005",
  },
  {
    id: "custom",
    label: "settings.webdavSync.presets.custom",
    baseUrl: "",
    hint: "",
  },
];

/** Match a URL to one of the preset providers, or "custom". */
function detectPreset(url: string): string {
  if (!url) return "custom";
  for (const preset of WEBDAV_PRESETS) {
    if (preset.matchPattern && url.includes(preset.matchPattern)) {
      return preset.id;
    }
  }
  return "custom";
}

/** Match an S3 endpoint to one of the preset providers, or "custom". */
function detectS3Preset(endpoint?: string | null): string {
  const value = endpoint?.trim().toLowerCase() ?? "";
  // No endpoint means the AWS default endpoint is in use.
  if (!value) return "aws-s3";
  if (value.includes(".r2.cloudflarestorage.com")) return "s3-r2";
  if (value.includes(".aliyuncs.com")) return "s3-oss";
  if (value.includes(".myqcloud.com")) return "s3-cos";
  if (value.includes(".myhuaweicloud.com")) return "s3-obs";
  if (value.includes("amazonaws.com")) return "aws-s3";
  return "s3-custom";
}

// ─── S3 service presets ──────────────────────────────────────

interface S3Preset {
  id: string;
  label: string;
  /** 权限要求这类说明，放进「服务商」旁的「?」。 */
  help?: string;
  /** Endpoint 输入框里的灰字：这家的地址长什么样。 */
  endpointPlaceholder?: string;
  /** 区域输入框里的灰字：一个示例值。 */
  regionPlaceholder?: string;
  /** 区域只能填固定值的服务商，灰字写明要填什么（会翻译），优先于示例值。 */
  regionPlaceholderKey?: string;
}

const S3_PRESETS: S3Preset[] = [
  {
    id: "aws-s3",
    label: "settings.s3Sync.presets.awsS3",
    help: "settings.s3Sync.presets.awsS3Hint",
    regionPlaceholder: "us-east-1",
  },
  {
    id: "s3-minio",
    label: "settings.s3Sync.presets.minio",
    endpointPlaceholder: "http://minio.local:9000",
    regionPlaceholderKey: "settings.s3Sync.presets.minioRegionPlaceholder",
  },
  {
    id: "s3-r2",
    label: "settings.s3Sync.presets.r2",
    endpointPlaceholder: "https://<account_id>.r2.cloudflarestorage.com",
    regionPlaceholderKey: "settings.s3Sync.presets.r2RegionPlaceholder",
  },
  {
    id: "s3-oss",
    label: "settings.s3Sync.presets.oss",
    endpointPlaceholder: "https://oss-<region>.aliyuncs.com",
    regionPlaceholder: "cn-hangzhou",
  },
  {
    id: "s3-cos",
    label: "settings.s3Sync.presets.cos",
    endpointPlaceholder: "https://cos.<region>.myqcloud.com",
    regionPlaceholder: "ap-guangzhou",
  },
  {
    id: "s3-obs",
    label: "settings.s3Sync.presets.obs",
    endpointPlaceholder: "https://obs.<region>.myhuaweicloud.com",
    regionPlaceholder: "cn-north-4",
  },
  {
    id: "s3-custom",
    label: "settings.s3Sync.presets.custom",
    regionPlaceholder: "us-east-1",
  },
];

/** Restore the saved preset, ignoring ids this build does not know. */
function resolveS3Preset(config?: S3SyncSettings): string {
  const saved = config?.preset;
  return saved && S3_PRESETS.some((preset) => preset.id === saved)
    ? saved
    : detectS3Preset(config?.endpoint);
}

/** Format an RFC 3339 date string for display; falls back to raw string. */
function formatDate(rfc3339: string): string {
  const d = new Date(rfc3339);
  return Number.isNaN(d.getTime()) ? rfc3339 : d.toLocaleString();
}

function formatDbCompatVersion(version?: number | null): string | null {
  return typeof version === "number" ? `db-v${version}` : null;
}

function buildPasswordPreservationKey(values: {
  baseUrl?: string | null;
  username?: string | null;
  remoteRoot?: string | null;
  profile?: string | null;
}) {
  return JSON.stringify({
    baseUrl: values.baseUrl ?? "",
    username: values.username ?? "",
    remoteRoot: values.remoteRoot ?? EDITION.syncRemoteRoot,
    profile: values.profile ?? "default",
  });
}

function buildS3SecretPreservationKey(values: {
  region?: string | null;
  bucket?: string | null;
  accessKeyId?: string | null;
  endpoint?: string | null;
  remoteRoot?: string | null;
  profile?: string | null;
}) {
  return JSON.stringify({
    region: values.region ?? "",
    bucket: values.bucket ?? "",
    accessKeyId: values.accessKeyId ?? "",
    endpoint: values.endpoint ?? "",
    remoteRoot: values.remoteRoot ?? EDITION.syncRemoteRoot,
    profile: values.profile ?? "default",
  });
}

// ─── Types ──────────────────────────────────────────────────

type ActionState =
  | "idle"
  | "testing"
  | "saving"
  | "uploading"
  | "downloading"
  | "fetching_remote"
  | "clearing";

type SyncType = "webdav" | "s3";

type DialogType = "upload" | "download" | "mutual_exclusion" | null;

interface WebdavSyncSectionProps {
  config?: WebDavSyncSettings;
  s3Config?: S3SyncSettings;
  settings?: SettingsFormState;
  onAutoSave?: (updates: Partial<SettingsFormState>) => Promise<unknown>;
}

// ─── ActionButton ───────────────────────────────────────────

/** Reusable button with loading spinner. */
function ActionButton({
  actionState,
  targetState,
  alsoActiveFor,
  icon: Icon,
  activeLabel,
  idleLabel,
  disabled,
  ...props
}: {
  actionState: ActionState;
  targetState: ActionState;
  alsoActiveFor?: ActionState[];
  icon: LucideIcon;
  activeLabel: ReactNode;
  idleLabel: ReactNode;
} & Omit<React.ComponentPropsWithoutRef<typeof Button>, "children">) {
  const isActive =
    actionState === targetState ||
    (alsoActiveFor?.includes(actionState) ?? false);
  return (
    <Button {...props} disabled={actionState !== "idle" || disabled}>
      <span className="inline-flex items-center gap-2">
        {isActive ? (
          <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />
        ) : (
          <Icon className="h-3.5 w-3.5" />
        )}
        {isActive ? activeLabel : idleLabel}
      </span>
    </Button>
  );
}

// ─── Main component ─────────────────────────────────────────

export function WebdavSyncSection({
  config,
  s3Config,
  settings,
  onAutoSave,
}: WebdavSyncSectionProps) {
  const { t } = useTranslation();
  const baseId = useId();
  const syncTypeLabelId = useId();
  const webdavPresetLabelId = useId();
  const s3PresetLabelId = useId();
  const queryClient = useQueryClient();
  const [actionState, setActionState] = useState<ActionState>("idle");
  const [dirty, setDirty] = useState(false);
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [encryptionKeyTouched, setEncryptionKeyTouched] = useState(false);
  const [showWebdavPassword, setShowWebdavPassword] = useState(false);
  const [showS3Secret, setShowS3Secret] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const justSavedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [webdavRefreshTick, setWebdavRefreshTick] = useState(0);
  const [s3RefreshTick, setS3RefreshTick] = useState(0);
  const pendingPasswordPreservationRef = useRef<{
    key: string;
    password: string;
    encryptionKey: string;
    sourceConfig: WebDavSyncSettings | undefined;
    sourceUpdatedAt: number;
  } | null>(null);
  const pendingS3SecretPreservationRef = useRef<{
    key: string;
    secretAccessKey: string;
    encryptionKey: string;
    sourceConfig: S3SyncSettings | undefined;
    sourceUpdatedAt: number;
  } | null>(null);

  // ─── Sync type selector ────────────────────────────────────
  const [syncType, setSyncType] = useState<SyncType>(() =>
    s3Config?.enabled ? "s3" : "webdav",
  );
  const [pendingSyncType, setPendingSyncType] = useState<SyncType | null>(null);

  // Sync the selector when settings load asynchronously
  useEffect(() => {
    if (s3Config?.enabled) {
      setSyncType("s3");
    }
  }, [s3Config?.enabled]);

  // Local form state — credentials are only persisted on explicit "Save".
  const [form, setForm] = useState(() => ({
    baseUrl: config?.baseUrl ?? "",
    username: config?.username ?? "",
    password: config?.password ?? "",
    remoteRoot: config?.remoteRoot ?? EDITION.syncRemoteRoot,
    profile: config?.profile ?? "default",
    autoSync: config?.autoSync ?? false,
    encryptionKey: config?.encryptionKey ?? "",
  }));

  // ─── S3 form state ─────────────────────────────────────────
  // Keep the saved preset id so an explicit choice (MinIO, whose endpoint cannot
  // be inferred) survives reopening the page; fall back to the endpoint for
  // configs saved before the preset was persisted (#6663).
  const [s3Preset, setS3Preset] = useState(() => resolveS3Preset(s3Config));
  const [s3Region, setS3Region] = useState(s3Config?.region ?? "");
  const [s3Bucket, setS3Bucket] = useState(s3Config?.bucket ?? "");
  const [s3AccessKeyId, setS3AccessKeyId] = useState(
    s3Config?.accessKeyId ?? "",
  );
  const [s3SecretAccessKey, setS3SecretAccessKey] = useState(
    s3Config?.secretAccessKey ?? "",
  );
  const [s3Endpoint, setS3Endpoint] = useState(s3Config?.endpoint ?? "");
  const [s3RemoteRoot, setS3RemoteRoot] = useState(
    s3Config?.remoteRoot ?? EDITION.syncRemoteRoot,
  );
  const [s3Profile, setS3Profile] = useState(s3Config?.profile ?? "default");
  const [s3AutoSync, setS3AutoSync] = useState(s3Config?.autoSync ?? false);
  const [s3EncryptionKey, setS3EncryptionKey] = useState(
    s3Config?.encryptionKey ?? "",
  );
  const [s3Enabled, setS3Enabled] = useState(
    s3Config ? (s3Config.enabled ?? true) : true,
  );
  const [s3SecretTouched, setS3SecretTouched] = useState(false);
  const [s3EncryptionKeyTouched, setS3EncryptionKeyTouched] = useState(false);
  const [s3Dirty, setS3Dirty] = useState(false);
  const { handlers: unsavedHandlers, clearDirty: clearUnsavedSyncDirty } =
    useScopedUnsavedChangesTracker(true);
  useEffect(() => {
    if (!dirty && !s3Dirty) {
      clearUnsavedSyncDirty();
    }
  }, [clearUnsavedSyncDirty, dirty, s3Dirty]);
  const [s3JustSaved, setS3JustSaved] = useState(false);
  const s3JustSavedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const [s3ActionState, setS3ActionState] = useState<ActionState>("idle");
  const [s3DialogType, setS3DialogType] = useState<DialogType>(null);
  const [s3RemoteInfo, setS3RemoteInfo] = useState<RemoteSnapshotInfo | null>(
    null,
  );
  const [s3ConfirmPlaintextOverwrite, setS3ConfirmPlaintextOverwrite] =
    useState(false);

  const activeS3Preset = S3_PRESETS.find((p) => p.id === s3Preset);

  // Preset selector — derived from initial URL, updated on user selection
  const [presetId, setPresetId] = useState(() =>
    detectPreset(config?.baseUrl ?? ""),
  );

  const activePreset = WEBDAV_PRESETS.find((p) => p.id === presetId);

  // Confirmation dialog state
  const [dialogType, setDialogType] = useState<DialogType>(null);
  const [remoteInfo, setRemoteInfo] = useState<RemoteSnapshotInfo | null>(null);
  const [confirmPlaintextOverwrite, setConfirmPlaintextOverwrite] =
    useState(false);
  const [autoSyncConfirmTarget, setAutoSyncConfirmTarget] = useState<
    "webdav" | "s3" | null
  >(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  // Set while a cleared config is still on its way down from the parent, so
  // the sync effect below does not refill the form from the stale `config`.
  const awaitingClearedConfigRef = useRef(false);
  const [showS3ClearConfirm, setShowS3ClearConfirm] = useState(false);
  const awaitingClearedS3ConfigRef = useRef(false);

  const closeDialog = useCallback(() => {
    setDialogType(null);
    setRemoteInfo(null);
    setConfirmPlaintextOverwrite(false);
  }, []);

  const closeS3Dialog = useCallback(() => {
    setS3DialogType(null);
    setS3RemoteInfo(null);
    setS3ConfirmPlaintextOverwrite(false);
  }, []);

  // Cleanup justSaved timer on unmount
  useEffect(() => {
    return () => {
      if (justSavedTimerRef.current) clearTimeout(justSavedTimerRef.current);
      if (s3JustSavedTimerRef.current)
        clearTimeout(s3JustSavedTimerRef.current);
    };
  }, []);

  // Sync form when config is loaded/updated from backend, but not while user is editing
  useEffect(() => {
    if (!config) {
      awaitingClearedConfigRef.current = false;
      if (pendingPasswordPreservationRef.current?.sourceConfig !== undefined) {
        pendingPasswordPreservationRef.current = null;
      }
      return;
    }
    if (dirty || awaitingClearedConfigRef.current) return;
    const settingsUpdatedAt =
      queryClient.getQueryState(["settings"])?.dataUpdatedAt ?? 0;
    const pendingWebdav = pendingPasswordPreservationRef.current;
    if (
      pendingWebdav &&
      config === pendingWebdav.sourceConfig &&
      settingsUpdatedAt === pendingWebdav.sourceUpdatedAt
    ) {
      return;
    }
    setForm(() => {
      const nextBaseUrl = config.baseUrl ?? "";
      const nextUsername = config.username ?? "";
      const nextRemoteRoot = config.remoteRoot ?? EDITION.syncRemoteRoot;
      const nextProfile = config.profile ?? "default";
      const nextKey = buildPasswordPreservationKey({
        baseUrl: nextBaseUrl,
        username: nextUsername,
        remoteRoot: nextRemoteRoot,
        profile: nextProfile,
      });
      const matchesPendingKey =
        pendingPasswordPreservationRef.current?.key === nextKey;
      const shouldPreserveRedactedPassword =
        !config.password &&
        matchesPendingKey &&
        !!pendingPasswordPreservationRef.current?.password;
      const shouldPreserveRedactedEncryptionKey =
        !config.encryptionKey &&
        matchesPendingKey &&
        !!pendingPasswordPreservationRef.current?.encryptionKey;

      const nextPassword = shouldPreserveRedactedPassword
        ? pendingPasswordPreservationRef.current!.password
        : (config.password ?? "");
      const nextEncryptionKey = shouldPreserveRedactedEncryptionKey
        ? pendingPasswordPreservationRef.current!.encryptionKey
        : (config.encryptionKey ?? "");

      pendingPasswordPreservationRef.current = null;

      return {
        baseUrl: nextBaseUrl,
        username: nextUsername,
        password: nextPassword,
        remoteRoot: nextRemoteRoot,
        profile: nextProfile,
        autoSync: config.autoSync ?? false,
        encryptionKey: nextEncryptionKey,
      };
    });
    setPasswordTouched(false);
    setEncryptionKeyTouched(false);
    setPresetId(detectPreset(config.baseUrl ?? ""));
  }, [config, dirty, queryClient, webdavRefreshTick]);

  // Sync S3 form when s3Config is loaded/updated from backend
  useEffect(() => {
    if (!s3Config) {
      awaitingClearedS3ConfigRef.current = false;
      if (pendingS3SecretPreservationRef.current?.sourceConfig !== undefined) {
        pendingS3SecretPreservationRef.current = null;
      }
      return;
    }
    if (s3Dirty || awaitingClearedS3ConfigRef.current) return;
    const settingsUpdatedAt =
      queryClient.getQueryState(["settings"])?.dataUpdatedAt ?? 0;
    const pendingS3 = pendingS3SecretPreservationRef.current;
    if (
      pendingS3 &&
      s3Config === pendingS3.sourceConfig &&
      settingsUpdatedAt === pendingS3.sourceUpdatedAt
    ) {
      return;
    }
    const nextRegion = s3Config.region ?? "";
    const nextBucket = s3Config.bucket ?? "";
    const nextAccessKeyId = s3Config.accessKeyId ?? "";
    const nextEndpoint = s3Config.endpoint ?? "";
    const nextRemoteRoot = s3Config.remoteRoot ?? EDITION.syncRemoteRoot;
    const nextProfile = s3Config.profile ?? "default";
    const nextKey = buildS3SecretPreservationKey({
      region: nextRegion,
      bucket: nextBucket,
      accessKeyId: nextAccessKeyId,
      endpoint: nextEndpoint,
      remoteRoot: nextRemoteRoot,
      profile: nextProfile,
    });
    const matchesPendingKey =
      pendingS3SecretPreservationRef.current?.key === nextKey;
    const shouldPreserveRedactedSecret =
      !s3Config.secretAccessKey &&
      matchesPendingKey &&
      !!pendingS3SecretPreservationRef.current?.secretAccessKey;
    const shouldPreserveRedactedEncryptionKey =
      !s3Config.encryptionKey &&
      matchesPendingKey &&
      !!pendingS3SecretPreservationRef.current?.encryptionKey;
    const nextSecretAccessKey = shouldPreserveRedactedSecret
      ? pendingS3SecretPreservationRef.current!.secretAccessKey
      : (s3Config.secretAccessKey ?? "");
    const nextEncryptionKey = shouldPreserveRedactedEncryptionKey
      ? pendingS3SecretPreservationRef.current!.encryptionKey
      : (s3Config.encryptionKey ?? "");
    pendingS3SecretPreservationRef.current = null;

    setS3Region(nextRegion);
    setS3Bucket(nextBucket);
    setS3AccessKeyId(nextAccessKeyId);
    setS3SecretAccessKey(nextSecretAccessKey);
    setS3Endpoint(nextEndpoint);
    setS3Preset(resolveS3Preset(s3Config));
    setS3RemoteRoot(nextRemoteRoot);
    setS3Profile(nextProfile);
    setS3AutoSync(s3Config.autoSync ?? false);
    setS3EncryptionKey(nextEncryptionKey);
    setS3Enabled(s3Config.enabled ?? true);
    setS3SecretTouched(false);
    setS3EncryptionKeyTouched(false);
  }, [queryClient, s3Config, s3Dirty, s3RefreshTick]);

  const updateField = useCallback((field: keyof typeof form, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (field === "password") {
      setPasswordTouched(true);
    }
    if (field === "encryptionKey") {
      setEncryptionKeyTouched(true);
    }
    setDirty(true);
    setJustSaved(false);
    if (justSavedTimerRef.current) {
      clearTimeout(justSavedTimerRef.current);
      justSavedTimerRef.current = null;
    }
  }, []);

  const handlePresetChange = useCallback((id: string) => {
    setPresetId(id);
    const preset = WEBDAV_PRESETS.find((p) => p.id === id);
    if (preset?.baseUrl) {
      setForm((prev) => ({ ...prev, baseUrl: preset.baseUrl }));
      setDirty(true);
      setJustSaved(false);
      if (justSavedTimerRef.current) {
        clearTimeout(justSavedTimerRef.current);
        justSavedTimerRef.current = null;
      }
    }
  }, []);

  // When user edits the URL, check if it still matches the current preset on blur
  const handleBaseUrlBlur = useCallback(() => {
    if (presetId === "custom") return;
    const detected = detectPreset(form.baseUrl);
    if (detected !== presetId) {
      setPresetId("custom");
    }
  }, [form.baseUrl, presetId]);

  const handleAutoSyncChange = useCallback(
    (checked: boolean) => {
      if (checked && !settings?.autoSyncConfirmed) {
        setAutoSyncConfirmTarget("webdav");
        return;
      }
      setForm((prev) => ({ ...prev, autoSync: checked }));
      setDirty(true);
      setJustSaved(false);
      if (justSavedTimerRef.current) {
        clearTimeout(justSavedTimerRef.current);
        justSavedTimerRef.current = null;
      }
    },
    [settings?.autoSyncConfirmed],
  );

  const handleS3AutoSyncChange = useCallback(
    (checked: boolean) => {
      if (checked && !settings?.autoSyncConfirmed) {
        setAutoSyncConfirmTarget("s3");
        return;
      }
      setS3AutoSync(checked);
      setS3Dirty(true);
      setS3JustSaved(false);
      if (s3JustSavedTimerRef.current) {
        clearTimeout(s3JustSavedTimerRef.current);
        s3JustSavedTimerRef.current = null;
      }
    },
    [settings?.autoSyncConfirmed],
  );

  const handleAutoSyncConfirm = useCallback(async () => {
    const target = autoSyncConfirmTarget;
    setAutoSyncConfirmTarget(null);
    await onAutoSave?.({ autoSyncConfirmed: true });
    if (target === "s3") {
      setS3AutoSync(true);
      setS3Dirty(true);
      setS3JustSaved(false);
      if (s3JustSavedTimerRef.current) {
        clearTimeout(s3JustSavedTimerRef.current);
        s3JustSavedTimerRef.current = null;
      }
      return;
    }
    setForm((prev) => ({ ...prev, autoSync: true }));
    setDirty(true);
    setJustSaved(false);
    if (justSavedTimerRef.current) {
      clearTimeout(justSavedTimerRef.current);
      justSavedTimerRef.current = null;
    }
  }, [autoSyncConfirmTarget, onAutoSave]);

  const buildSettings = useCallback((): WebDavSyncSettings | null => {
    const baseUrl = form.baseUrl.trim();
    if (!baseUrl) return null;
    return {
      enabled: true,
      baseUrl,
      username: form.username.trim(),
      // 未重新触碰密码时，提交空值让后端沿用已保存密码，表单里的值仅用于 UI 显示
      password: passwordTouched ? form.password : "",
      remoteRoot: form.remoteRoot.trim() || EDITION.syncRemoteRoot,
      profile: form.profile.trim() || "default",
      autoSync: form.autoSync,
      // 未重新触碰加密密钥时，提交空值让后端沿用已保存密钥
      encryptionKey: encryptionKeyTouched ? form.encryptionKey : "",
    };
  }, [form, passwordTouched, encryptionKeyTouched]);

  // ─── Handlers ───────────────────────────────────────────

  const handleTest = useCallback(async () => {
    const settings = buildSettings();
    if (!settings) {
      toast.error(t("settings.webdavSync.missingUrl"));
      return;
    }
    setActionState("testing");
    try {
      await settingsApi.webdavTestConnection(settings, !passwordTouched);
      toast.success(t("settings.webdavSync.testSuccess"));
    } catch (error) {
      toast.error(
        t("settings.webdavSync.testFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setActionState("idle");
    }
  }, [buildSettings, passwordTouched, t]);

  const handleSave = useCallback(async () => {
    const settings = buildSettings();
    if (!settings) {
      toast.error(t("settings.webdavSync.missingUrl"));
      return;
    }
    setActionState("saving");
    awaitingClearedConfigRef.current = false;
    const pendingWebdav =
      form.password || form.encryptionKey
        ? {
            key: buildPasswordPreservationKey(settings),
            password: form.password,
            encryptionKey: form.encryptionKey,
            sourceConfig: config,
            sourceUpdatedAt:
              queryClient.getQueryState(["settings"])?.dataUpdatedAt ?? 0,
          }
        : null;
    pendingPasswordPreservationRef.current = pendingWebdav;
    try {
      await settingsApi.webdavSyncSaveSettings(
        settings,
        passwordTouched,
        encryptionKeyTouched,
      );
      setDirty(false);
      setPasswordTouched(false);
      setEncryptionKeyTouched(false);
      // Show "saved" indicator for 2 seconds
      setJustSaved(true);
      if (justSavedTimerRef.current) clearTimeout(justSavedTimerRef.current);
      justSavedTimerRef.current = setTimeout(() => {
        setJustSaved(false);
        justSavedTimerRef.current = null;
      }, 2000);
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      const nextUpdatedAt =
        queryClient.getQueryState(["settings"])?.dataUpdatedAt ?? 0;
      if (
        pendingWebdav &&
        pendingPasswordPreservationRef.current === pendingWebdav &&
        nextUpdatedAt !== pendingWebdav.sourceUpdatedAt
      ) {
        setWebdavRefreshTick((n) => n + 1);
      }
    } catch (error) {
      pendingPasswordPreservationRef.current = null;
      toast.error(
        t("settings.webdavSync.saveFailed", {
          error: extractErrorMessage(error),
        }),
      );
      setActionState("idle");
      return;
    }

    // Auto-test connection after save
    setActionState("testing");
    try {
      await settingsApi.webdavTestConnection(settings, true);
      toast.success(t("settings.webdavSync.saveAndTestSuccess"));
    } catch (error) {
      toast.warning(
        t("settings.webdavSync.saveAndTestFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setActionState("idle");
    }
  }, [
    buildSettings,
    config,
    form.password,
    form.encryptionKey,
    passwordTouched,
    encryptionKeyTouched,
    queryClient,
    t,
  ]);

  /** Forget the saved WebDAV config on this device; remote data is kept. */
  const handleClearConfirm = useCallback(async () => {
    setShowClearConfirm(false);
    setActionState("clearing");
    try {
      await settingsApi.webdavSyncClearSettings();
      awaitingClearedConfigRef.current = true;
      pendingPasswordPreservationRef.current = null;
      setForm({
        baseUrl: "",
        username: "",
        password: "",
        remoteRoot: EDITION.syncRemoteRoot,
        profile: "default",
        autoSync: false,
        encryptionKey: "",
      });
      setPresetId(detectPreset(""));
      setDirty(false);
      setPasswordTouched(false);
      setEncryptionKeyTouched(false);
      setJustSaved(false);
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      toast.success(t("settings.webdavSync.clearSuccess"));
    } catch (error) {
      toast.error(
        t("settings.webdavSync.clearFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setActionState("idle");
    }
  }, [queryClient, t]);

  /** Fetch remote info, then open upload confirmation dialog. */
  const handleUploadClick = useCallback(async () => {
    if (dirty) {
      toast.error(t("settings.webdavSync.unsavedChanges"));
      return;
    }
    setActionState("fetching_remote");
    try {
      const info = await settingsApi.webdavSyncFetchRemoteInfo();
      if ("empty" in info) {
        setRemoteInfo(null);
      } else {
        if (info.layout !== "legacy") {
          if (info.encryptionStatus === "key_mismatch") {
            toast.error(t("settings.webdavSync.encryptionKeyMismatch"));
            setActionState("idle");
            return;
          }
          if (
            info.encryptionStatus === "unsupported_version" ||
            info.encryptionStatus === "malformed"
          ) {
            toast.error(t("settings.webdavSync.encryptionUnsupported"));
            setActionState("idle");
            return;
          }
        }
        setRemoteInfo(info);
      }
      setConfirmPlaintextOverwrite(false);
      setDialogType("upload");
    } catch {
      setRemoteInfo(null);
      toast.error(t("settings.webdavSync.fetchRemoteFailed"));
      setActionState("idle");
      return;
    }
    setActionState("idle");
  }, [dirty, t]);

  /** Actually perform the upload after user confirms. */
  const handleUploadConfirm = useCallback(async () => {
    if (dirty) {
      toast.error(t("settings.webdavSync.unsavedChanges"));
      return;
    }
    const allowPlaintext =
      remoteInfo?.layout !== "legacy" &&
      remoteInfo?.encryptionStatus === "missing_key" &&
      confirmPlaintextOverwrite;
    closeDialog();
    setActionState("uploading");
    try {
      if (allowPlaintext) {
        await settingsApi.webdavSyncUpload(true);
      } else {
        await settingsApi.webdavSyncUpload();
      }
      toast.success(t("settings.webdavSync.uploadSuccess"));
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
    } catch (error) {
      toast.error(
        t("settings.webdavSync.uploadFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setActionState("idle");
    }
  }, [
    closeDialog,
    confirmPlaintextOverwrite,
    dirty,
    queryClient,
    remoteInfo,
    t,
  ]);

  /** Fetch remote info, then open download confirmation dialog. */
  const handleDownloadClick = useCallback(async () => {
    if (dirty) {
      toast.error(t("settings.webdavSync.unsavedChanges"));
      return;
    }
    setActionState("fetching_remote");
    try {
      const info = await settingsApi.webdavSyncFetchRemoteInfo();
      if ("empty" in info) {
        toast.info(t("settings.webdavSync.noRemoteData"));
        return;
      }
      if (!info.compatible) {
        toast.error(
          t("settings.webdavSync.incompatibleVersion", {
            protocolVersion: info.protocolVersion,
            dbCompatVersion:
              formatDbCompatVersion(info.dbCompatVersion) ??
              t("common.unknown"),
          }),
        );
        return;
      }
      if (info.encryptionStatus === "missing_key") {
        toast.error(t("settings.webdavSync.encryptionMissingKey"));
        return;
      }
      if (info.encryptionStatus === "key_mismatch") {
        toast.error(t("settings.webdavSync.encryptionKeyMismatch"));
        return;
      }
      if (
        info.encryptionStatus === "unsupported_version" ||
        info.encryptionStatus === "malformed"
      ) {
        toast.error(t("settings.webdavSync.encryptionUnsupported"));
        return;
      }
      setRemoteInfo(info);
      setDialogType("download");
    } catch (error) {
      toast.error(
        t("settings.webdavSync.downloadFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setActionState("idle");
    }
  }, [dirty, t]);

  /** Actually perform the download after user confirms. */
  const handleDownloadConfirm = useCallback(async () => {
    if (dirty) {
      toast.error(t("settings.webdavSync.unsavedChanges"));
      return;
    }
    closeDialog();
    setActionState("downloading");
    try {
      const result = await settingsApi.webdavSyncDownload();
      const warning = result?.warning?.trim();
      if (warning) {
        toast.warning(t("settings.webdavSync.downloadSuccess"), {
          description: warning,
          duration: 8000,
          closeButton: true,
        });
      } else {
        toast.success(t("settings.webdavSync.downloadSuccess"));
      }
      await queryClient.invalidateQueries();
      void providersApi.updateTrayMenu().catch(() => {});
    } catch (error) {
      toast.error(
        t("settings.webdavSync.downloadFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setActionState("idle");
    }
  }, [closeDialog, dirty, queryClient, t]);

  // ─── S3 helpers ────────────────────────────────────────────

  const markS3Dirty = useCallback(() => {
    setS3Dirty(true);
    setS3JustSaved(false);
    if (s3JustSavedTimerRef.current) {
      clearTimeout(s3JustSavedTimerRef.current);
      s3JustSavedTimerRef.current = null;
    }
  }, []);

  const handleS3PresetChange = useCallback(
    (id: string) => {
      setS3Preset(id);
      markS3Dirty();
    },
    [markS3Dirty],
  );

  const buildS3Settings = useCallback((): S3SyncSettings => {
    return {
      enabled: s3Enabled,
      autoSync: s3AutoSync,
      region: s3Region.trim(),
      bucket: s3Bucket.trim(),
      accessKeyId: s3AccessKeyId.trim(),
      // 未重新触碰密钥时，提交空值让后端沿用已保存密钥，表单里的值仅用于 UI 显示
      secretAccessKey: s3SecretTouched ? s3SecretAccessKey : "",
      endpoint: s3Endpoint.trim() || undefined,
      remoteRoot: s3RemoteRoot.trim() || EDITION.syncRemoteRoot,
      profile: s3Profile.trim() || "default",
      preset: s3Preset,
      // 未重新触碰加密密钥时，提交空值让后端沿用已保存密钥
      encryptionKey: s3EncryptionKeyTouched ? s3EncryptionKey : "",
    };
  }, [
    s3Enabled,
    s3AutoSync,
    s3Region,
    s3Bucket,
    s3AccessKeyId,
    s3SecretAccessKey,
    s3SecretTouched,
    s3Endpoint,
    s3RemoteRoot,
    s3Profile,
    s3Preset,
    s3EncryptionKey,
    s3EncryptionKeyTouched,
  ]);

  // ─── S3 Handlers ──────────────────────────────────────────

  const handleS3Test = useCallback(async () => {
    const s3Settings = buildS3Settings();
    if (!s3Settings.bucket) {
      toast.error(t("settings.s3Sync.missingBucket"));
      return;
    }
    setS3ActionState("testing");
    try {
      await settingsApi.s3TestConnection(s3Settings, !s3SecretTouched);
      toast.success(t("settings.s3Sync.testSuccess"));
    } catch (error) {
      toast.error(
        t("settings.s3Sync.testFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setS3ActionState("idle");
    }
  }, [buildS3Settings, s3SecretTouched, t]);

  const handleS3Save = useCallback(async () => {
    const s3Settings = buildS3Settings();
    if (!s3Settings.bucket) {
      toast.error(t("settings.s3Sync.missingBucket"));
      return;
    }
    setS3ActionState("saving");
    awaitingClearedS3ConfigRef.current = false;
    const pendingS3 =
      s3SecretAccessKey || s3EncryptionKey
        ? {
            key: buildS3SecretPreservationKey(s3Settings),
            secretAccessKey: s3SecretAccessKey,
            encryptionKey: s3EncryptionKey,
            sourceConfig: s3Config,
            sourceUpdatedAt:
              queryClient.getQueryState(["settings"])?.dataUpdatedAt ?? 0,
          }
        : null;
    pendingS3SecretPreservationRef.current = pendingS3;
    try {
      await settingsApi.s3SyncSaveSettings(
        s3Settings,
        s3SecretTouched,
        s3EncryptionKeyTouched,
      );
      setS3Dirty(false);
      setS3SecretTouched(false);
      setS3EncryptionKeyTouched(false);
      setS3JustSaved(true);
      if (s3JustSavedTimerRef.current)
        clearTimeout(s3JustSavedTimerRef.current);
      s3JustSavedTimerRef.current = setTimeout(() => {
        setS3JustSaved(false);
        s3JustSavedTimerRef.current = null;
      }, 2000);
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      const nextUpdatedAt =
        queryClient.getQueryState(["settings"])?.dataUpdatedAt ?? 0;
      if (
        pendingS3 &&
        pendingS3SecretPreservationRef.current === pendingS3 &&
        nextUpdatedAt !== pendingS3.sourceUpdatedAt
      ) {
        setS3RefreshTick((n) => n + 1);
      }
    } catch (error) {
      pendingS3SecretPreservationRef.current = null;
      toast.error(
        t("settings.s3Sync.saveFailed", {
          error: extractErrorMessage(error),
        }),
      );
      setS3ActionState("idle");
      return;
    }

    // Auto-test connection after save
    setS3ActionState("testing");
    try {
      await settingsApi.s3TestConnection(s3Settings, true);
      toast.success(t("settings.s3Sync.saveAndTestSuccess"));
    } catch (error) {
      toast.warning(
        t("settings.s3Sync.saveAndTestFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setS3ActionState("idle");
    }
  }, [
    buildS3Settings,
    s3Config,
    s3SecretAccessKey,
    s3EncryptionKey,
    s3SecretTouched,
    s3EncryptionKeyTouched,
    queryClient,
    t,
  ]);

  /** Forget the saved S3 config on this device; remote data is kept. */
  const handleS3ClearConfirm = useCallback(async () => {
    setShowS3ClearConfirm(false);
    setS3ActionState("clearing");
    try {
      await settingsApi.s3SyncClearSettings();
      awaitingClearedS3ConfigRef.current = true;
      pendingS3SecretPreservationRef.current = null;
      setS3Preset("aws-s3");
      setS3Region("");
      setS3Bucket("");
      setS3AccessKeyId("");
      setS3SecretAccessKey("");
      setS3Endpoint("");
      setS3RemoteRoot(EDITION.syncRemoteRoot);
      setS3Profile("default");
      setS3AutoSync(false);
      setS3EncryptionKey("");
      setS3Enabled(true);
      setS3Dirty(false);
      setS3SecretTouched(false);
      setS3EncryptionKeyTouched(false);
      setS3JustSaved(false);
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      toast.success(t("settings.s3Sync.clearSuccess"));
    } catch (error) {
      toast.error(
        t("settings.s3Sync.clearFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setS3ActionState("idle");
    }
  }, [queryClient, t]);

  const handleS3UploadClick = useCallback(async () => {
    if (s3Dirty) {
      toast.error(t("settings.s3Sync.unsavedChanges"));
      return;
    }
    setS3ActionState("fetching_remote");
    try {
      const info = await settingsApi.s3SyncFetchRemoteInfo();
      if ("empty" in info) {
        setS3RemoteInfo(null);
      } else {
        if (info.encryptionStatus === "key_mismatch") {
          toast.error(t("settings.webdavSync.encryptionKeyMismatch"));
          setS3ActionState("idle");
          return;
        }
        if (
          info.encryptionStatus === "unsupported_version" ||
          info.encryptionStatus === "malformed"
        ) {
          toast.error(t("settings.webdavSync.encryptionUnsupported"));
          setS3ActionState("idle");
          return;
        }
        setS3RemoteInfo(info);
      }
      setS3ConfirmPlaintextOverwrite(false);
      setS3DialogType("upload");
    } catch {
      setS3RemoteInfo(null);
      toast.error(t("settings.s3Sync.fetchRemoteFailed"));
      setS3ActionState("idle");
      return;
    }
    setS3ActionState("idle");
  }, [s3Dirty, t]);

  const handleS3UploadConfirm = useCallback(async () => {
    if (s3Dirty) {
      toast.error(t("settings.s3Sync.unsavedChanges"));
      return;
    }
    const allowPlaintext =
      s3RemoteInfo?.encryptionStatus === "missing_key" &&
      s3ConfirmPlaintextOverwrite;
    closeS3Dialog();
    setS3ActionState("uploading");
    try {
      if (allowPlaintext) {
        await settingsApi.s3SyncUpload(true);
      } else {
        await settingsApi.s3SyncUpload();
      }
      toast.success(t("settings.s3Sync.uploadSuccess"));
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
    } catch (error) {
      toast.error(
        t("settings.s3Sync.uploadFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setS3ActionState("idle");
    }
  }, [
    closeS3Dialog,
    s3ConfirmPlaintextOverwrite,
    s3Dirty,
    s3RemoteInfo,
    queryClient,
    t,
  ]);

  const handleS3DownloadClick = useCallback(async () => {
    if (s3Dirty) {
      toast.error(t("settings.s3Sync.unsavedChanges"));
      return;
    }
    setS3ActionState("fetching_remote");
    try {
      const info = await settingsApi.s3SyncFetchRemoteInfo();
      if ("empty" in info) {
        toast.info(t("settings.s3Sync.noRemoteData"));
        return;
      }
      if (!info.compatible) {
        toast.error(
          t("settings.webdavSync.incompatibleVersion", {
            protocolVersion: info.protocolVersion ?? info.version,
            dbCompatVersion:
              formatDbCompatVersion(info.dbCompatVersion) ??
              t("common.unknown"),
          }),
        );
        return;
      }
      if (info.encryptionStatus === "missing_key") {
        toast.error(t("settings.webdavSync.encryptionMissingKey"));
        return;
      }
      if (info.encryptionStatus === "key_mismatch") {
        toast.error(t("settings.webdavSync.encryptionKeyMismatch"));
        return;
      }
      if (
        info.encryptionStatus === "unsupported_version" ||
        info.encryptionStatus === "malformed"
      ) {
        toast.error(t("settings.webdavSync.encryptionUnsupported"));
        return;
      }
      setS3RemoteInfo(info);
      setS3DialogType("download");
    } catch (error) {
      toast.error(
        t("settings.s3Sync.downloadFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setS3ActionState("idle");
    }
  }, [s3Dirty, t]);

  const handleS3DownloadConfirm = useCallback(async () => {
    if (s3Dirty) {
      toast.error(t("settings.s3Sync.unsavedChanges"));
      return;
    }
    closeS3Dialog();
    setS3ActionState("downloading");
    try {
      const result = await settingsApi.s3SyncDownload();
      const warning = result?.warning?.trim();
      if (warning) {
        toast.warning(t("settings.s3Sync.downloadSuccess"), {
          description: warning,
          duration: 8000,
          closeButton: true,
        });
      } else {
        toast.success(t("settings.s3Sync.downloadSuccess"));
      }
      await queryClient.invalidateQueries();
      void providersApi.updateTrayMenu().catch(() => {});
    } catch (error) {
      toast.error(
        t("settings.s3Sync.downloadFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setS3ActionState("idle");
    }
  }, [closeS3Dialog, s3Dirty, queryClient, t]);

  // ─── Sync type switching with mutual exclusion ─────────────

  const handleSyncTypeChange = useCallback(
    (value: string) => {
      const next = value as SyncType;
      if (next === syncType) return;

      // Check if the "other" type is currently enabled
      const otherEnabled =
        next === "s3"
          ? config?.enabled !== false && Boolean(config?.baseUrl?.trim())
          : s3Config?.enabled === true;

      if (otherEnabled) {
        setPendingSyncType(next);
        setDialogType("mutual_exclusion");
      } else {
        setSyncType(next);
      }
    },
    [syncType, config, s3Config],
  );

  const handleMutualExclusionConfirm = useCallback(async () => {
    if (!pendingSyncType) return;
    closeDialog();
    try {
      if (pendingSyncType === "s3") {
        // Disable WebDAV (keep the saved encryption key so re-enabling
        // doesn't silently drop it)
        const disabledWebdav: WebDavSyncSettings = {
          ...config,
          enabled: false,
          autoSync: false,
        };
        await settingsApi.webdavSyncSaveSettings(disabledWebdav, false, false);
      } else {
        // Disable S3
        const disabledS3: S3SyncSettings = {
          ...s3Config,
          enabled: false,
          autoSync: false,
        };
        await settingsApi.s3SyncSaveSettings(disabledS3, false, false);
        setS3Enabled(false);
        setS3AutoSync(false);
      }
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      setSyncType(pendingSyncType);
    } catch (error) {
      toast.error(
        t("settings.s3Sync.mutualExclusionFailed", {
          error: extractErrorMessage(error),
        }),
      );
    }
    setPendingSyncType(null);
  }, [pendingSyncType, closeDialog, config, s3Config, queryClient, t]);

  const handleMutualExclusionCancel = useCallback(() => {
    closeDialog();
    setPendingSyncType(null);
  }, [closeDialog]);

  // ─── Derived state ──────────────────────────────────────

  const isLoading = actionState !== "idle";
  const isS3Loading = s3ActionState !== "idle";
  const hasSavedConfig = Boolean(
    config?.baseUrl?.trim() && config?.username?.trim(),
  );
  const hasS3SavedConfig = Boolean(
    s3Config?.bucket?.trim() && s3Config?.accessKeyId?.trim(),
  );

  const lastSyncAt = config?.status?.lastSyncAt;
  const lastSyncDisplay = lastSyncAt
    ? new Date(lastSyncAt * 1000).toLocaleString()
    : null;
  const lastError = config?.status?.lastError?.trim();
  const showAutoSyncError =
    !!lastError && config?.status?.lastErrorSource === "auto";
  const currentRemotePath = `/${form.remoteRoot.trim() || EDITION.syncRemoteRoot}/v2/db-v6/${form.profile.trim() || "default"}`;
  const currentS3RemotePath = `${s3Bucket.trim() || "bucket"}/${s3RemoteRoot.trim() || EDITION.syncRemoteRoot}/v2/db-v6/${s3Profile.trim() || "default"}`;
  const remoteDbCompatDisplay = formatDbCompatVersion(
    remoteInfo?.dbCompatVersion,
  );
  const remoteIsLegacy = remoteInfo?.layout === "legacy";
  const remoteRequiresPlaintextConfirm = Boolean(
    remoteInfo &&
      !remoteIsLegacy &&
      remoteInfo.encryptionStatus === "missing_key",
  );
  const s3RemoteRequiresPlaintextConfirm = Boolean(
    s3RemoteInfo && s3RemoteInfo.encryptionStatus === "missing_key",
  );

  const s3LastSyncAt = s3Config?.status?.lastSyncAt;
  const s3LastSyncDisplay = s3LastSyncAt
    ? new Date(s3LastSyncAt * 1000).toLocaleString()
    : null;
  const s3LastError = s3Config?.status?.lastError?.trim();
  const s3ShowAutoSyncError =
    !!s3LastError && s3Config?.status?.lastErrorSource === "auto";

  // ─── Render ─────────────────────────────────────────────

  return (
    <section className="space-y-4" {...unsavedHandlers}>
      <header className="space-y-2">
        <h3 className="text-base font-semibold text-fg-1">
          {t("settings.webdavSync.title")}
        </h3>
      </header>

      {/* ─── Sync type selector ───────────────────────────── */}
      <div className="flex items-center gap-4">
        <span
          id={syncTypeLabelId}
          className="w-40 text-xs font-medium text-fg-1 shrink-0"
        >
          {t("settings.syncType.label")}
        </span>
        <Select
          value={syncType}
          onValueChange={handleSyncTypeChange}
          disabled={isLoading || isS3Loading}
        >
          <SelectTrigger
            aria-labelledby={syncTypeLabelId}
            className="text-xs flex-1"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="webdav">
              {t("settings.syncType.webdav")}
            </SelectItem>
            <SelectItem value="s3">{t("settings.syncType.s3")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* ─── WebDAV form ──────────────────────────────────── */}
      {syncType === "webdav" && (
        <div className="space-y-4 rounded-lg border border-border bg-subtle p-6">
          {/* Config fields */}
          <div className="space-y-3">
            {/* Service preset selector */}
            <div className="flex items-center gap-4">
              <span
                id={webdavPresetLabelId}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.webdavSync.presets.label")}
              </span>
              <Select
                value={presetId}
                onValueChange={handlePresetChange}
                disabled={isLoading}
              >
                <SelectTrigger
                  aria-labelledby={webdavPresetLabelId}
                  className="text-xs flex-1"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WEBDAV_PRESETS.map((preset) => (
                    <SelectItem key={preset.id} value={preset.id}>
                      {t(preset.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Server URL */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-webdav-baseurl`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.webdavSync.baseUrl")}
              </label>
              <Input
                id={`${baseId}-webdav-baseurl`}
                value={form.baseUrl}
                onChange={(e) => updateField("baseUrl", e.target.value)}
                onBlur={handleBaseUrlBlur}
                placeholder={t("settings.webdavSync.baseUrlPlaceholder")}
                className="text-xs flex-1"
                disabled={isLoading}
              />
            </div>

            {/* Username */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-webdav-username`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.webdavSync.username")}
              </label>
              <Input
                id={`${baseId}-webdav-username`}
                value={form.username}
                onChange={(e) => updateField("username", e.target.value)}
                placeholder={t("settings.webdavSync.usernamePlaceholder")}
                className="text-xs flex-1"
                disabled={isLoading}
              />
            </div>

            {/* Password */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-webdav-password`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.webdavSync.password")}
              </label>
              <div className="relative flex-1">
                <Input
                  id={`${baseId}-webdav-password`}
                  type={showWebdavPassword ? "text" : "password"}
                  value={form.password}
                  onChange={(e) => updateField("password", e.target.value)}
                  placeholder={t("settings.webdavSync.passwordPlaceholder")}
                  className="text-xs pr-10"
                  autoComplete="off"
                  disabled={isLoading}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-unsaved-ignore="true"
                  className="absolute right-0 top-0 h-full px-3 hover:bg-transparent"
                  onClick={() => setShowWebdavPassword((prev) => !prev)}
                  aria-label={
                    showWebdavPassword
                      ? t("settings.webdavSync.hidePassword")
                      : t("settings.webdavSync.showPassword")
                  }
                  title={
                    showWebdavPassword
                      ? t("settings.webdavSync.hidePassword")
                      : t("settings.webdavSync.showPassword")
                  }
                  disabled={isLoading}
                >
                  {showWebdavPassword ? (
                    <EyeOff className="h-4 w-4 text-fg-2" />
                  ) : (
                    <Eye className="h-4 w-4 text-fg-2" />
                  )}
                </Button>
              </div>
            </div>

            {/* Preset hint */}
            {activePreset?.hint && (
              <div className="flex items-start gap-2 pl-44 text-xs text-fg-2">
                <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>{t(activePreset.hint)}</span>
              </div>
            )}

            {/* Remote Root */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-webdav-remote-root`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.webdavSync.remoteRoot")}
              </label>
              <Input
                id={`${baseId}-webdav-remote-root`}
                value={form.remoteRoot}
                onChange={(e) => updateField("remoteRoot", e.target.value)}
                placeholder={EDITION.syncRemoteRoot}
                className="text-xs flex-1"
                disabled={isLoading}
              />
            </div>

            {/* Profile */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-webdav-profile`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.webdavSync.profile")}
              </label>
              <Input
                id={`${baseId}-webdav-profile`}
                value={form.profile}
                onChange={(e) => updateField("profile", e.target.value)}
                placeholder="default"
                className="text-xs flex-1"
                disabled={isLoading}
              />
            </div>

            {/* Cloud Data Encryption Key */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-webdav-encryption-key`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.webdavSync.encryptionKey")}
              </label>
              <div className="flex flex-1 items-center gap-2">
                <Input
                  id={`${baseId}-webdav-encryption-key`}
                  type="password"
                  value={form.encryptionKey}
                  onChange={(e) => updateField("encryptionKey", e.target.value)}
                  placeholder={t(
                    "settings.webdavSync.encryptionKeyPlaceholder",
                  )}
                  className="text-xs flex-1"
                  autoComplete="off"
                  disabled={isLoading}
                />
                {Boolean(config?.hasEncryptionKey) &&
                  !encryptionKeyTouched &&
                  !form.encryptionKey && (
                    <>
                      <span
                        data-testid="webdav-encryption-key-saved"
                        className="inline-flex shrink-0 items-center gap-1 text-xs text-success-text"
                      >
                        <Check className="h-3 w-3" />
                        {t("settings.webdavSync.saved")}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid="webdav-encryption-key-clear"
                        onClick={() => updateField("encryptionKey", "")}
                        disabled={isLoading}
                      >
                        {t("common.clear")}
                      </Button>
                    </>
                  )}
              </div>
            </div>

            <div className="flex items-start gap-4">
              <label
                htmlFor={`${baseId}-webdav-autosync`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.webdavSync.autoSync")}
                <span className="block text-badge font-normal text-fg-2">
                  {t("settings.webdavSync.autoSyncHint")}
                </span>
              </label>
              <div className="pt-1">
                <Switch
                  id={`${baseId}-webdav-autosync`}
                  checked={form.autoSync}
                  onCheckedChange={handleAutoSyncChange}
                  aria-label={t("settings.webdavSync.autoSync")}
                  disabled={isLoading}
                />
              </div>
            </div>
          </div>

          {/* Last sync time */}
          {lastSyncDisplay && (
            <p className="text-xs text-fg-2">
              {t("settings.webdavSync.lastSync", { time: lastSyncDisplay })}
            </p>
          )}
          {showAutoSyncError && (
            <div className="selectable rounded-lg border border-transparent bg-danger-soft px-3 py-2 text-xs text-danger-text">
              <p className="font-medium">
                {t("settings.webdavSync.autoSyncLastErrorTitle")}
              </p>
              <p className="mt-1 break-all whitespace-pre-wrap">{lastError}</p>
              <p className="mt-1">
                {t("settings.webdavSync.autoSyncLastErrorHint")}
              </p>
            </div>
          )}

          {/* Config buttons + save status */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <ActionButton
              type="button"
              variant="outline"
              size="sm"
              onClick={handleTest}
              actionState={actionState}
              targetState="testing"
              icon={Link2}
              activeLabel={t("settings.webdavSync.testing")}
              idleLabel={t("settings.webdavSync.test")}
            />
            <ActionButton
              type="button"
              variant="outline"
              size="sm"
              onClick={handleSave}
              actionState={actionState}
              targetState="saving"
              icon={Save}
              activeLabel={t("settings.webdavSync.saving")}
              idleLabel={t("settings.webdavSync.save")}
            />
            {hasSavedConfig && (
              <ActionButton
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowClearConfirm(true)}
                actionState={actionState}
                targetState="clearing"
                icon={Trash2}
                activeLabel={t("settings.webdavSync.clearing")}
                idleLabel={t("settings.webdavSync.clear")}
              />
            )}

            {/* Save status indicator */}
            {dirty && (
              <span className="inline-flex items-center gap-1.5 text-xs text-warning-text animate-in fade-in duration-200">
                <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                {t("settings.webdavSync.unsaved")}
              </span>
            )}
            {!dirty && justSaved && (
              <span className="inline-flex items-center gap-1.5 text-xs text-success-text animate-in fade-in duration-200">
                <Check className="h-3 w-3" />
                {t("settings.webdavSync.saved")}
              </span>
            )}
          </div>

          {/* Sync buttons */}
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <DisabledReason
              reason={
                !hasSavedConfig
                  ? t("settings.webdavSync.unsavedChanges")
                  : undefined
              }
            >
              <ActionButton
                type="button"
                size="sm"
                onClick={handleUploadClick}
                disabled={!hasSavedConfig}
                actionState={actionState}
                targetState="uploading"
                alsoActiveFor={["fetching_remote"]}
                icon={UploadCloud}
                activeLabel={
                  actionState === "fetching_remote"
                    ? t("settings.webdavSync.fetchingRemote")
                    : t("settings.webdavSync.uploading")
                }
                idleLabel={t("settings.webdavSync.upload")}
              />
            </DisabledReason>
            <DisabledReason
              reason={
                !hasSavedConfig
                  ? t("settings.webdavSync.unsavedChanges")
                  : undefined
              }
            >
              <ActionButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleDownloadClick}
                disabled={!hasSavedConfig}
                actionState={actionState}
                targetState="downloading"
                alsoActiveFor={["fetching_remote"]}
                icon={DownloadCloud}
                activeLabel={
                  actionState === "fetching_remote"
                    ? t("settings.webdavSync.fetchingRemote")
                    : t("settings.webdavSync.downloading")
                }
                idleLabel={t("settings.webdavSync.download")}
              />
            </DisabledReason>
          </div>
        </div>
      )}

      {/* ─── S3 form ──────────────────────────────────────── */}
      {syncType === "s3" && (
        <div className="space-y-4 rounded-lg border border-border bg-subtle p-6">
          <div className="space-y-3">
            {/* S3 preset selector */}
            <div className="flex items-center gap-4">
              <span className="flex w-40 shrink-0 items-center gap-1">
                <span
                  id={s3PresetLabelId}
                  className="text-xs font-medium text-fg-1"
                >
                  {t("settings.s3Sync.presets.label")}
                </span>
                {activeS3Preset?.help && (
                  <HelpTip title={t(activeS3Preset.label)}>
                    {t(activeS3Preset.help)}
                  </HelpTip>
                )}
              </span>
              <Select
                value={s3Preset}
                onValueChange={handleS3PresetChange}
                disabled={isS3Loading}
              >
                <SelectTrigger
                  aria-labelledby={s3PresetLabelId}
                  className="text-xs flex-1"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {S3_PRESETS.map((preset) => (
                    <SelectItem key={preset.id} value={preset.id}>
                      {t(preset.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Region */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-s3-region`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.s3Sync.region")}
              </label>
              <Input
                id={`${baseId}-s3-region`}
                value={s3Region}
                onChange={(e) => {
                  setS3Region(e.target.value);
                  markS3Dirty();
                }}
                placeholder={
                  activeS3Preset?.regionPlaceholderKey
                    ? t(activeS3Preset.regionPlaceholderKey)
                    : (activeS3Preset?.regionPlaceholder ?? "us-east-1")
                }
                className="text-xs flex-1"
                disabled={isS3Loading}
              />
            </div>

            {/* Bucket */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-s3-bucket`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.s3Sync.bucket")}
              </label>
              <Input
                id={`${baseId}-s3-bucket`}
                value={s3Bucket}
                onChange={(e) => {
                  setS3Bucket(e.target.value);
                  markS3Dirty();
                }}
                placeholder={t("settings.s3Sync.bucketPlaceholder")}
                className="text-xs flex-1"
                disabled={isS3Loading}
              />
            </div>

            {/* Access Key ID */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-s3-ak`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.s3Sync.accessKeyId")}
              </label>
              <Input
                id={`${baseId}-s3-ak`}
                value={s3AccessKeyId}
                onChange={(e) => {
                  setS3AccessKeyId(e.target.value);
                  markS3Dirty();
                }}
                placeholder={t("settings.s3Sync.accessKeyIdPlaceholder")}
                className="text-xs flex-1"
                disabled={isS3Loading}
              />
            </div>

            {/* Secret Access Key */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-s3-sk`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.s3Sync.secretAccessKey")}
              </label>
              <div className="relative flex-1">
                <Input
                  id={`${baseId}-s3-sk`}
                  type={showS3Secret ? "text" : "password"}
                  value={s3SecretAccessKey}
                  onChange={(e) => {
                    setS3SecretAccessKey(e.target.value);
                    setS3SecretTouched(true);
                    markS3Dirty();
                  }}
                  placeholder={t("settings.s3Sync.secretAccessKeyPlaceholder")}
                  className="text-xs pr-10"
                  autoComplete="off"
                  disabled={isS3Loading}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-unsaved-ignore="true"
                  className="absolute right-0 top-0 h-full px-3 hover:bg-transparent"
                  onClick={() => setShowS3Secret((prev) => !prev)}
                  aria-label={
                    showS3Secret
                      ? t("settings.s3Sync.hideSecret")
                      : t("settings.s3Sync.showSecret")
                  }
                  title={
                    showS3Secret
                      ? t("settings.s3Sync.hideSecret")
                      : t("settings.s3Sync.showSecret")
                  }
                  disabled={isS3Loading}
                >
                  {showS3Secret ? (
                    <EyeOff className="h-4 w-4 text-fg-2" />
                  ) : (
                    <Eye className="h-4 w-4 text-fg-2" />
                  )}
                </Button>
              </div>
            </div>

            {/* Endpoint (optional) */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-s3-endpoint`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.s3Sync.endpoint")}
              </label>
              <Input
                id={`${baseId}-s3-endpoint`}
                value={s3Endpoint}
                onChange={(e) => {
                  setS3Endpoint(e.target.value);
                  markS3Dirty();
                }}
                placeholder={
                  activeS3Preset?.endpointPlaceholder ??
                  t("settings.s3Sync.endpointPlaceholder")
                }
                className="text-xs flex-1"
                disabled={isS3Loading}
              />
            </div>

            {/* Remote Root */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-s3-remote-root`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.s3Sync.remoteRoot")}
              </label>
              <Input
                id={`${baseId}-s3-remote-root`}
                value={s3RemoteRoot}
                onChange={(e) => {
                  setS3RemoteRoot(e.target.value);
                  markS3Dirty();
                }}
                placeholder={EDITION.syncRemoteRoot}
                className="text-xs flex-1"
                disabled={isS3Loading}
              />
            </div>

            {/* Profile */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-s3-profile`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.s3Sync.profile")}
              </label>
              <Input
                id={`${baseId}-s3-profile`}
                value={s3Profile}
                onChange={(e) => {
                  setS3Profile(e.target.value);
                  markS3Dirty();
                }}
                placeholder="default"
                className="text-xs flex-1"
                disabled={isS3Loading}
              />
            </div>

            {/* Cloud Data Encryption Key */}
            <div className="flex items-center gap-4">
              <label
                htmlFor={`${baseId}-s3-encryption-key`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.webdavSync.encryptionKey")}
              </label>
              <div className="flex flex-1 items-center gap-2">
                <Input
                  id={`${baseId}-s3-encryption-key`}
                  type="password"
                  value={s3EncryptionKey}
                  onChange={(e) => {
                    setS3EncryptionKey(e.target.value);
                    setS3EncryptionKeyTouched(true);
                    markS3Dirty();
                  }}
                  placeholder={t(
                    "settings.webdavSync.encryptionKeyPlaceholder",
                  )}
                  className="text-xs flex-1"
                  autoComplete="off"
                  disabled={isS3Loading}
                />
                {Boolean(s3Config?.hasEncryptionKey) &&
                  !s3EncryptionKeyTouched &&
                  !s3EncryptionKey && (
                    <>
                      <span
                        data-testid="s3-encryption-key-saved"
                        className="inline-flex shrink-0 items-center gap-1 text-xs text-success-text"
                      >
                        <Check className="h-3 w-3" />
                        {t("settings.webdavSync.saved")}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid="s3-encryption-key-clear"
                        onClick={() => {
                          setS3EncryptionKey("");
                          setS3EncryptionKeyTouched(true);
                          markS3Dirty();
                        }}
                        disabled={isS3Loading}
                      >
                        {t("common.clear")}
                      </Button>
                    </>
                  )}
              </div>
            </div>

            {/* Auto Sync toggle */}
            <div className="flex items-start gap-4">
              <label
                htmlFor={`${baseId}-s3-autosync`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.s3Sync.autoSync")}
                <span className="block text-badge font-normal text-fg-2">
                  {t("settings.s3Sync.autoSyncHint")}
                </span>
              </label>
              <div className="pt-1">
                <Switch
                  id={`${baseId}-s3-autosync`}
                  checked={s3AutoSync}
                  onCheckedChange={handleS3AutoSyncChange}
                  aria-label={t("settings.s3Sync.autoSync")}
                  disabled={isS3Loading}
                />
              </div>
            </div>

            {/* Enabled toggle */}
            <div className="flex items-start gap-4">
              <label
                htmlFor={`${baseId}-s3-enabled`}
                className="w-40 text-xs font-medium text-fg-1 shrink-0"
              >
                {t("settings.s3Sync.enabled")}
              </label>
              <div className="pt-1">
                <Switch
                  id={`${baseId}-s3-enabled`}
                  checked={s3Enabled}
                  onCheckedChange={(checked) => {
                    setS3Enabled(checked);
                    markS3Dirty();
                  }}
                  aria-label={t("settings.s3Sync.enabled")}
                  disabled={isS3Loading}
                />
              </div>
            </div>
          </div>

          {/* Last sync time */}
          {s3LastSyncDisplay && (
            <p className="text-xs text-fg-2">
              {t("settings.s3Sync.lastSync", { time: s3LastSyncDisplay })}
            </p>
          )}
          {s3ShowAutoSyncError && (
            <div className="selectable rounded-lg border border-transparent bg-danger-soft px-3 py-2 text-xs text-danger-text">
              <p className="font-medium">
                {t("settings.s3Sync.autoSyncLastErrorTitle")}
              </p>
              <p className="mt-1 break-all whitespace-pre-wrap">
                {s3LastError}
              </p>
              <p className="mt-1">
                {t("settings.s3Sync.autoSyncLastErrorHint")}
              </p>
            </div>
          )}

          {/* Config buttons + save status */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <ActionButton
              type="button"
              variant="outline"
              size="sm"
              onClick={handleS3Test}
              actionState={s3ActionState}
              targetState="testing"
              icon={Link2}
              activeLabel={t("settings.s3Sync.testing")}
              idleLabel={t("settings.s3Sync.test")}
            />
            <ActionButton
              type="button"
              variant="outline"
              size="sm"
              onClick={handleS3Save}
              actionState={s3ActionState}
              targetState="saving"
              icon={Save}
              activeLabel={t("settings.s3Sync.saving")}
              idleLabel={t("settings.s3Sync.save")}
            />
            {hasS3SavedConfig && (
              <ActionButton
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowS3ClearConfirm(true)}
                actionState={s3ActionState}
                targetState="clearing"
                icon={Trash2}
                activeLabel={t("settings.s3Sync.clearing")}
                idleLabel={t("settings.s3Sync.clear")}
              />
            )}

            {/* Save status indicator */}
            {s3Dirty && (
              <span className="inline-flex items-center gap-1.5 text-xs text-warning-text animate-in fade-in duration-200">
                <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                {t("settings.s3Sync.unsaved")}
              </span>
            )}
            {!s3Dirty && s3JustSaved && (
              <span className="inline-flex items-center gap-1.5 text-xs text-success-text animate-in fade-in duration-200">
                <Check className="h-3 w-3" />
                {t("settings.s3Sync.saved")}
              </span>
            )}
          </div>

          {/* Sync buttons */}
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <DisabledReason
              reason={
                !hasS3SavedConfig
                  ? t("settings.s3Sync.unsavedChanges")
                  : undefined
              }
            >
              <ActionButton
                type="button"
                size="sm"
                onClick={handleS3UploadClick}
                disabled={!hasS3SavedConfig}
                actionState={s3ActionState}
                targetState="uploading"
                alsoActiveFor={["fetching_remote"]}
                icon={UploadCloud}
                activeLabel={
                  s3ActionState === "fetching_remote"
                    ? t("settings.s3Sync.fetchingRemote")
                    : t("settings.s3Sync.uploading")
                }
                idleLabel={t("settings.s3Sync.upload")}
              />
            </DisabledReason>
            <DisabledReason
              reason={
                !hasS3SavedConfig
                  ? t("settings.s3Sync.unsavedChanges")
                  : undefined
              }
            >
              <ActionButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleS3DownloadClick}
                disabled={!hasS3SavedConfig}
                actionState={s3ActionState}
                targetState="downloading"
                alsoActiveFor={["fetching_remote"]}
                icon={DownloadCloud}
                activeLabel={
                  s3ActionState === "fetching_remote"
                    ? t("settings.s3Sync.fetchingRemote")
                    : t("settings.s3Sync.downloading")
                }
                idleLabel={t("settings.s3Sync.download")}
              />
            </DisabledReason>
          </div>
        </div>
      )}

      {/* ─── WebDAV Upload confirmation dialog ───────────── */}
      <Dialog
        open={dialogType === "upload"}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
      >
        <DialogContent className="max-w-sm" zIndex="alert">
          <DialogHeader className="space-y-3 border-b-0 bg-transparent pb-0">
            <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
              <AlertTriangle className="h-5 w-5 text-danger-text" />
              {t("settings.webdavSync.confirmUpload.title")}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-3 text-sm leading-relaxed">
                <p>{t("settings.webdavSync.confirmUpload.content")}</p>
                <ul className="list-disc pl-5 space-y-1 text-fg-2">
                  <li>{t("settings.webdavSync.confirmUpload.dbItem")}</li>
                  <li>{t("settings.webdavSync.confirmUpload.skillsItem")}</li>
                </ul>
                <p className="text-fg-2">
                  {t("settings.webdavSync.confirmUpload.targetPath")}
                  {":"}{" "}
                  <code className="break-all text-xs bg-subtle px-1.5 py-0.5 rounded">
                    {currentRemotePath}
                  </code>
                </p>
                {remoteInfo && (
                  <div className="rounded-lg border border-border bg-subtle p-3 space-y-2">
                    <p className="text-xs font-medium text-fg-1">
                      {t("settings.webdavSync.confirmUpload.existingData")}
                    </p>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs text-fg-2">
                      <dt className="font-medium text-fg-1">
                        {t("settings.webdavSync.confirmUpload.deviceName")}
                      </dt>
                      <dd className="min-w-0">
                        <code className="break-all bg-subtle px-1.5 py-0.5 rounded">
                          {remoteInfo.deviceName}
                        </code>
                      </dd>
                      <dt className="font-medium text-fg-1">
                        {t("settings.webdavSync.confirmUpload.createdAt")}
                      </dt>
                      <dd>{formatDate(remoteInfo.createdAt)}</dd>
                      <dt className="font-medium text-fg-1">
                        {t("settings.webdavSync.confirmUpload.path")}
                      </dt>
                      <dd className="min-w-0">
                        <code className="break-all bg-subtle px-1.5 py-0.5 rounded">
                          {remoteInfo.remotePath}
                        </code>
                      </dd>
                      {remoteDbCompatDisplay && (
                        <>
                          <dt className="font-medium text-fg-1">
                            {t("settings.webdavSync.confirmUpload.dbCompat")}
                          </dt>
                          <dd>{remoteDbCompatDisplay}</dd>
                        </>
                      )}
                    </dl>
                  </div>
                )}
                {remoteInfo && !remoteIsLegacy && (
                  <p className="text-danger-text font-medium">
                    {t("settings.webdavSync.confirmUpload.warning")}
                  </p>
                )}
                {remoteInfo && remoteIsLegacy && (
                  <p className="font-medium text-warning-text">
                    {t("settings.webdavSync.confirmUpload.legacyNotice")}
                  </p>
                )}
                {remoteRequiresPlaintextConfirm && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 space-y-2">
                    <p className="text-xs font-medium text-danger-text">
                      {t(
                        "settings.webdavSync.confirmUpload.plaintextDowngradeWarning",
                      )}
                    </p>
                    <label className="flex items-start gap-2 cursor-pointer text-xs text-fg-1">
                      <input
                        type="checkbox"
                        checked={confirmPlaintextOverwrite}
                        onChange={(e) =>
                          setConfirmPlaintextOverwrite(e.target.checked)
                        }
                        className="ui-checkbox mt-0.5 shrink-0"
                      />
                      <span>
                        {t(
                          "settings.webdavSync.confirmUpload.plaintextDowngradeCheckbox",
                        )}
                      </span>
                    </label>
                  </div>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2 border-t-0 bg-transparent pt-2 sm:justify-end">
            <Button variant="outline" onClick={closeDialog}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={handleUploadConfirm}
              disabled={
                remoteRequiresPlaintextConfirm && !confirmPlaintextOverwrite
              }
            >
              {t("settings.webdavSync.confirmUpload.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── WebDAV Download confirmation dialog ─────────── */}
      <Dialog
        open={dialogType === "download"}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
      >
        <DialogContent className="max-w-sm" zIndex="alert">
          <DialogHeader className="space-y-3 border-b-0 bg-transparent pb-0">
            <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
              <AlertTriangle className="h-5 w-5 text-danger-text" />
              {t("settings.webdavSync.confirmDownload.title")}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-3 text-sm leading-relaxed">
                {remoteInfo && (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-fg-2">
                    <dt className="font-medium text-fg-1">
                      {t("settings.webdavSync.confirmDownload.deviceName")}
                    </dt>
                    <dd className="min-w-0">
                      <code className="break-all text-xs bg-subtle px-1.5 py-0.5 rounded">
                        {remoteInfo.deviceName}
                      </code>
                    </dd>
                    <dt className="font-medium text-fg-1">
                      {t("settings.webdavSync.confirmDownload.createdAt")}
                    </dt>
                    <dd>{formatDate(remoteInfo.createdAt)}</dd>
                    <dt className="font-medium text-fg-1">
                      {t("settings.webdavSync.confirmDownload.path")}
                    </dt>
                    <dd className="min-w-0">
                      <code className="break-all text-xs bg-subtle px-1.5 py-0.5 rounded">
                        {remoteInfo.remotePath}
                      </code>
                    </dd>
                    {remoteDbCompatDisplay && (
                      <>
                        <dt className="font-medium text-fg-1">
                          {t("settings.webdavSync.confirmDownload.dbCompat")}
                        </dt>
                        <dd>{remoteDbCompatDisplay}</dd>
                      </>
                    )}
                    <dt className="font-medium text-fg-1">
                      {t("settings.webdavSync.confirmDownload.artifacts")}
                    </dt>
                    <dd className="break-all">
                      {remoteInfo.artifacts.join(",")}
                    </dd>
                  </dl>
                )}
                {remoteInfo?.layout === "legacy" && (
                  <p className="font-medium text-warning-text">
                    {t("settings.webdavSync.confirmDownload.legacyNotice")}
                  </p>
                )}
                <p className="text-danger-text font-medium">
                  {t("settings.webdavSync.confirmDownload.warning")}
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2 border-t-0 bg-transparent pt-2 sm:justify-end">
            <Button variant="outline" onClick={closeDialog}>
              {t("common.cancel")}
            </Button>
            <Button variant="destructive" onClick={handleDownloadConfirm}>
              {t("settings.webdavSync.confirmDownload.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── S3 Upload confirmation dialog ───────────────── */}
      <Dialog
        open={s3DialogType === "upload"}
        onOpenChange={(open) => {
          if (!open) closeS3Dialog();
        }}
      >
        <DialogContent className="max-w-sm" zIndex="alert">
          <DialogHeader className="space-y-3 border-b-0 bg-transparent pb-0">
            <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
              <AlertTriangle className="h-5 w-5 text-danger-text" />
              {t("settings.s3Sync.confirmUpload.title")}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-3 text-sm leading-relaxed">
                <p>{t("settings.s3Sync.confirmUpload.content")}</p>
                <ul className="list-disc pl-5 space-y-1 text-fg-2">
                  <li>{t("settings.s3Sync.confirmUpload.dbItem")}</li>
                  <li>{t("settings.s3Sync.confirmUpload.skillsItem")}</li>
                </ul>
                <p className="text-fg-2">
                  {t("settings.s3Sync.confirmUpload.targetPath")}
                  {":"}{" "}
                  <code className="break-all text-xs bg-subtle px-1.5 py-0.5 rounded">
                    {currentS3RemotePath}
                  </code>
                </p>
                {s3RemoteInfo && (
                  <div className="rounded-lg border border-border bg-subtle p-3 space-y-2">
                    <p className="text-xs font-medium text-fg-1">
                      {t("settings.s3Sync.confirmUpload.existingData")}
                    </p>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs text-fg-2">
                      <dt className="font-medium text-fg-1">
                        {t("settings.s3Sync.confirmUpload.deviceName")}
                      </dt>
                      <dd className="min-w-0">
                        <code className="break-all bg-subtle px-1.5 py-0.5 rounded">
                          {s3RemoteInfo.deviceName}
                        </code>
                      </dd>
                      <dt className="font-medium text-fg-1">
                        {t("settings.s3Sync.confirmUpload.createdAt")}
                      </dt>
                      <dd>{formatDate(s3RemoteInfo.createdAt)}</dd>
                    </dl>
                  </div>
                )}
                {s3RemoteInfo && (
                  <p className="text-danger-text font-medium">
                    {t("settings.s3Sync.confirmUpload.warning")}
                  </p>
                )}
                {s3RemoteRequiresPlaintextConfirm && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 space-y-2">
                    <p className="text-xs font-medium text-danger-text">
                      {t(
                        "settings.webdavSync.confirmUpload.plaintextDowngradeWarning",
                      )}
                    </p>
                    <label className="flex items-start gap-2 cursor-pointer text-xs text-fg-1">
                      <input
                        type="checkbox"
                        checked={s3ConfirmPlaintextOverwrite}
                        onChange={(e) =>
                          setS3ConfirmPlaintextOverwrite(e.target.checked)
                        }
                        className="ui-checkbox mt-0.5 shrink-0"
                      />
                      <span>
                        {t(
                          "settings.webdavSync.confirmUpload.plaintextDowngradeCheckbox",
                        )}
                      </span>
                    </label>
                  </div>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2 border-t-0 bg-transparent pt-2 sm:justify-end">
            <Button variant="outline" onClick={closeS3Dialog}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={handleS3UploadConfirm}
              disabled={
                s3RemoteRequiresPlaintextConfirm && !s3ConfirmPlaintextOverwrite
              }
            >
              {t("settings.s3Sync.confirmUpload.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── S3 Download confirmation dialog ─────────────── */}
      <Dialog
        open={s3DialogType === "download"}
        onOpenChange={(open) => {
          if (!open) closeS3Dialog();
        }}
      >
        <DialogContent className="max-w-sm" zIndex="alert">
          <DialogHeader className="space-y-3 border-b-0 bg-transparent pb-0">
            <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
              <AlertTriangle className="h-5 w-5 text-danger-text" />
              {t("settings.s3Sync.confirmDownload.title")}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-3 text-sm leading-relaxed">
                {s3RemoteInfo && (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-fg-2">
                    <dt className="font-medium text-fg-1">
                      {t("settings.s3Sync.confirmDownload.deviceName")}
                    </dt>
                    <dd className="min-w-0">
                      <code className="break-all text-xs bg-subtle px-1.5 py-0.5 rounded">
                        {s3RemoteInfo.deviceName}
                      </code>
                    </dd>
                    <dt className="font-medium text-fg-1">
                      {t("settings.s3Sync.confirmDownload.createdAt")}
                    </dt>
                    <dd>{formatDate(s3RemoteInfo.createdAt)}</dd>
                    <dt className="font-medium text-fg-1">
                      {t("settings.s3Sync.confirmDownload.artifacts")}
                    </dt>
                    <dd className="break-all">
                      {s3RemoteInfo.artifacts.join(",")}
                    </dd>
                  </dl>
                )}
                <p className="text-danger-text font-medium">
                  {t("settings.s3Sync.confirmDownload.warning")}
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2 border-t-0 bg-transparent pt-2 sm:justify-end">
            <Button variant="outline" onClick={closeS3Dialog}>
              {t("common.cancel")}
            </Button>
            <Button variant="destructive" onClick={handleS3DownloadConfirm}>
              {t("settings.s3Sync.confirmDownload.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Mutual exclusion confirmation dialog ────────── */}
      <Dialog
        open={dialogType === "mutual_exclusion"}
        onOpenChange={(open) => {
          if (!open) handleMutualExclusionCancel();
        }}
      >
        <DialogContent className="max-w-sm" zIndex="alert">
          <DialogHeader className="space-y-3 border-b-0 bg-transparent pb-0">
            <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
              <AlertTriangle className="h-5 w-5 text-danger-text" />
              {t("settings.s3Sync.mutualExclusionTitle")}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-3 text-sm leading-relaxed">
                <p>{t("settings.s3Sync.mutualExclusionMessage")}</p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2 border-t-0 bg-transparent pt-2 sm:justify-end">
            <Button variant="outline" onClick={handleMutualExclusionCancel}>
              {t("common.cancel")}
            </Button>
            <Button variant="solid" onClick={handleMutualExclusionConfirm}>
              {t("common.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Auto-sync confirmation dialog ────────────────── */}
      <ConfirmDialog
        isOpen={autoSyncConfirmTarget !== null}
        variant="info"
        title={t("confirm.autoSync.title")}
        message={t("confirm.autoSync.message")}
        confirmText={t("confirm.autoSync.confirm")}
        onConfirm={() => void handleAutoSyncConfirm()}
        onCancel={() => setAutoSyncConfirmTarget(null)}
      />

      {/* ─── Clear WebDAV config confirmation dialog ──────── */}
      <ConfirmDialog
        isOpen={showClearConfirm}
        variant="destructive"
        title={t("settings.webdavSync.clearConfirm.title")}
        message={t("settings.webdavSync.clearConfirm.message")}
        confirmText={t("settings.webdavSync.clearConfirm.confirm")}
        onConfirm={() => void handleClearConfirm()}
        onCancel={() => setShowClearConfirm(false)}
      />

      {/* ─── Clear S3 config confirmation dialog ──────────── */}
      <ConfirmDialog
        isOpen={showS3ClearConfirm}
        variant="destructive"
        title={t("settings.s3Sync.clearConfirm.title")}
        message={t("settings.s3Sync.clearConfirm.message")}
        confirmText={t("settings.s3Sync.clearConfirm.confirm")}
        onConfirm={() => void handleS3ClearConfirm()}
        onCancel={() => setShowS3ClearConfirm(false)}
      />
    </section>
  );
}
