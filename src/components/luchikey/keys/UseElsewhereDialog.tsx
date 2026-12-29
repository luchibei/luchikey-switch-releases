import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Gauge, Info, Share2 } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EDITION } from "@/config/edition";
import {
  cherryImportInput,
  openCherryStudioImport,
} from "@/lib/api/cherryImport";
import {
  runNetworkSelfCheck,
  type NetworkSelfCheckOriginResult,
} from "@/lib/api/networkSelfCheck";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { isModelAllowedByList, keyAllowedModels } from "@/lib/api/relayKeyEdit";
import {
  allowedModelsPermitCodexImage,
  codexImageGenerationInfo,
  maskKey,
} from "@/lib/luchikey/keyTools";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { usePublicSettings, useRelayStatus } from "../account/queries";
import { CopyValueButton } from "./CopyValueButton";
import { ElsewhereSnippets } from "./ElsewhereSnippets";
import { keyPlatformEntries } from "./keySnippetClients";
import { keyEndpointsForPlatform, relayApiBase } from "./keySnippets";
import { RevealKeyRow } from "./RevealKeyRow";

interface EndpointOption {
  name: string;
  endpoint: string;
  description?: string;
}

interface UseElsewhereDialogProps {
  /** 要在其他软件里用的 Key；null 时对话框关着 */
  apiKey: RelayApiKey | null;
  groups: readonly RelayGroup[];
  /** 可选：实测获得的可用模型列表 */
  verifiedModels?: readonly string[];
  onClose: () => void;
}

/**
 * 「在其他软件中使用」：多节点测速切换、多平台切换、Base URL、打码 Key 与各客户端配置片段。
 */
export function UseElsewhereDialog({
  apiKey,
  groups,
  verifiedModels,
  onClose,
}: UseElsewhereDialogProps) {
  const headingRef = useRef<HTMLDivElement>(null);
  return (
    <Dialog
      open={apiKey !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-w-[660px]"
        data-testid="lk-key-elsewhere-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          headingRef.current?.focus();
        }}
      >
        {apiKey && (
          <ElsewhereBody
            key={apiKey.id}
            apiKey={apiKey}
            groups={groups}
            verifiedModels={verifiedModels}
            headingRef={headingRef}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ElsewhereBody({
  apiKey,
  groups,
  verifiedModels,
  headingRef,
  onClose,
}: {
  apiKey: RelayApiKey;
  groups: readonly RelayGroup[];
  verifiedModels?: readonly string[];
  headingRef: React.RefObject<HTMLDivElement>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const settings = usePublicSettings();
  const relayStatus = useRelayStatus();
  const effectiveOrigin = relayStatus.data?.effectiveOrigin;
  const customEndpoints = settings.data?.customEndpoints ?? [];

  const [revealed, setRevealed] = useState(false);
  const [importingCherry, setImportingCherry] = useState(false);
  const [selectedEndpoint, setSelectedEndpoint] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [latencyByOrigin, setLatencyByOrigin] = useState<
    Record<string, NetworkSelfCheckOriginResult>
  >({});
  const [wsProbeOk, setWsProbeOk] = useState<boolean | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const defaultBaseRoot = relayApiBase(
    settings.data?.apiBaseUrl,
    effectiveOrigin,
  );

  const endpointOptions = useMemo<EndpointOption[]>(() => {
    const out: EndpointOption[] = [];
    const seen = new Set<string>();
    const push = (opt: EndpointOption) => {
      const normalized = opt.endpoint.trim().replace(/\/+$/, "");
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      out.push({ ...opt, endpoint: normalized });
    };
    push({
      name: t("luchikey.keyTools.elsewhere.endpointDefault"),
      endpoint: defaultBaseRoot,
    });
    for (const ep of customEndpoints) {
      push({
        name: ep.name,
        endpoint: ep.endpoint,
        description: ep.description,
      });
    }
    for (const origin of relayStatus.data?.availableOrigins ?? []) {
      try {
        const host = new URL(origin).host;
        push({ name: host, endpoint: origin });
      } catch {
        // ignore invalid origin
      }
    }
    return out;
  }, [defaultBaseRoot, customEndpoints, relayStatus.data?.availableOrigins, t]);

  const baseRoot =
    selectedEndpoint &&
    endpointOptions.some((opt) => opt.endpoint === selectedEndpoint)
      ? selectedEndpoint
      : defaultBaseRoot;

  const allowedModels = useMemo(() => keyAllowedModels(apiKey), [apiKey]);
  const platformEntries = keyPlatformEntries(apiKey, groups);
  const [selectedPlatform, setSelectedPlatform] = useState<string>(
    () => platformEntries[0]?.platform ?? "",
  );
  const activeEntry =
    platformEntries.find((entry) => entry.platform === selectedPlatform) ??
    platformEntries[0] ??
    null;
  const activePlatform =
    activeEntry?.platform ?? apiKey.group?.platform.trim().toLowerCase() ?? "";
  const activeGroup = activeEntry?.group ?? apiKey.group;
  const endpoints = keyEndpointsForPlatform(baseRoot, activePlatform);
  const isOpenAiPlatform = activePlatform === "openai";
  const codexImageInfo = codexImageGenerationInfo(
    apiKey,
    groups,
    settings.data
      ? {
          enabled: settings.data.codexImageFallbackEnabled,
          groupName: settings.data.codexImageFallbackGroupName,
          price: settings.data.codexImageFallbackPrice,
        }
      : undefined,
  );
  const nonOpenAiImageAllowedByModels =
    allowedModels.length === 0 ||
    allowedModelsPermitCodexImage(allowedModels) ||
    isModelAllowedByList("gemini-3.1-flash-image", allowedModels) ||
    isModelAllowedByList("grok-imagine-image-2.0", allowedModels);
  const codexAllowImage = isOpenAiPlatform
    ? Boolean(codexImageInfo.allowed) &&
      allowedModelsPermitCodexImage(allowedModels)
    : Boolean(activeGroup?.allowImageGeneration) &&
      nonOpenAiImageAllowedByModels;
  const showGeminiBase =
    activePlatform === "gemini" || activePlatform === "antigravity";

  const cherryInput = cherryImportInput({
    platform: activePlatform,
    baseRoot,
    apiKey: apiKey.key,
    siteName: EDITION.relayName,
    multiPlatform: platformEntries.length > 1,
  });

  const handleSpeedtest = async () => {
    if (probing) return;
    setProbing(true);
    try {
      const report = await runNetworkSelfCheck();
      const map: Record<string, NetworkSelfCheckOriginResult> = {};
      let best: { origin: string; ms: number } | null = null;
      for (const item of report.origins) {
        const key = item.origin.trim().replace(/\/+$/, "");
        map[key] = item;
        if (
          item.ok &&
          typeof item.latencyMs === "number" &&
          (best === null || item.latencyMs < best.ms)
        ) {
          best = { origin: key, ms: item.latencyMs };
        }
      }
      if (!mountedRef.current) return;
      setLatencyByOrigin(map);
      setWsProbeOk(report.wsProbeOk);
      if (best && endpointOptions.some((opt) => opt.endpoint === best.origin)) {
        setSelectedEndpoint(best.origin);
      }
    } catch {
      // ignore probe failure when running outside Tauri
    } finally {
      if (mountedRef.current) {
        setProbing(false);
      }
    }
  };

  const handleCherryImport = async () => {
    if (!cherryInput || importingCherry) return;
    setImportingCherry(true);
    try {
      await openCherryStudioImport(cherryInput);
      toast.success(t("luchikey.keyTools.elsewhere.cherryOpened"));
    } catch (error) {
      toast.error(
        t("luchikey.keyTools.elsewhere.cherryFailed", {
          error: relayErrorMessage(t, error),
        }),
      );
    } finally {
      setImportingCherry(false);
    }
  };

  const label = (name: string) =>
    t("luchikey.keyTools.elsewhere.copyNamed", { name });

  const cherryBanner = cherryInput ? (
    <div
      data-testid="lk-cherry-import-banner"
      className="flex flex-wrap items-center justify-between gap-2.5 rounded-[14px] bg-[var(--lk-badge-purple-bg)] px-3.5 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-badge-purple-fg)]"
    >
      <span className="min-w-[180px] flex-1">
        {t("luchikey.keyTools.elsewhere.cherryHint")}
      </span>
      <PillButton
        variant="white"
        size="sm"
        icon={ExternalLink}
        disabled={importingCherry}
        onClick={() => void handleCherryImport()}
      >
        {t("luchikey.keyTools.elsewhere.cherryImport")}
      </PillButton>
    </div>
  ) : null;

  return (
    <>
      <div ref={headingRef} tabIndex={-1} className="outline-none">
        <DialogHeading
          icon={Share2}
          tone="blue"
          title={t("luchikey.keyTools.elsewhere.title")}
          description={t("luchikey.keyTools.elsewhere.description", {
            name: apiKey.name,
          })}
        />
      </div>
      <div className="flex max-h-[min(72vh,640px)] flex-col gap-4 overflow-y-auto px-7 py-3">
        {allowedModels.length > 0 && (
          <div
            role="status"
            data-testid="lk-use-elsewhere-model-restriction"
            className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-selected)] px-3.5 py-2 text-[12px] leading-[18px] text-[var(--lk-ink-1)]"
          >
            <Info
              aria-hidden="true"
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--lk-link)]"
            />
            <span className="min-w-0">
              {t("luchikey.keyTools.elsewhere.modelRestriction", {
                models: allowedModels.join(", "),
              })}
            </span>
          </div>
        )}
        {endpointOptions.length > 1 && (
          <div
            data-testid="lk-use-elsewhere-endpoints"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-page)] px-3 py-2"
          >
            <div
              role="radiogroup"
              aria-label={t("luchikey.keyTools.elsewhere.endpointLabel")}
              onKeyDown={(event) => {
                if (endpointOptions.length === 0) return;
                const currentIndex = endpointOptions.findIndex(
                  (opt) => opt.endpoint === baseRoot,
                );
                let nextIndex = -1;
                if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                  nextIndex =
                    currentIndex >= 0
                      ? (currentIndex + 1) % endpointOptions.length
                      : 0;
                } else if (
                  event.key === "ArrowUp" ||
                  event.key === "ArrowLeft"
                ) {
                  nextIndex =
                    currentIndex >= 0
                      ? (currentIndex - 1 + endpointOptions.length) %
                        endpointOptions.length
                      : endpointOptions.length - 1;
                } else if (event.key === "Home") {
                  nextIndex = 0;
                } else if (event.key === "End") {
                  nextIndex = endpointOptions.length - 1;
                }
                if (nextIndex < 0) return;
                event.preventDefault();
                setSelectedEndpoint(endpointOptions[nextIndex].endpoint);
                const buttons =
                  event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    '[role="radio"]',
                  );
                buttons[nextIndex]?.focus();
              }}
              className="flex flex-wrap items-center gap-1.5"
            >
              <span className="me-1 text-[12px] font-semibold text-[var(--lk-ink-3)]">
                {t("luchikey.keyTools.elsewhere.endpointLabel")}
              </span>
              {endpointOptions.map((opt) => {
                const selected = opt.endpoint === baseRoot;
                const probe = latencyByOrigin[opt.endpoint];
                return (
                  <button
                    key={opt.endpoint}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    title={opt.description || opt.endpoint}
                    onClick={() => setSelectedEndpoint(opt.endpoint)}
                    className={cn(
                      "lk-choice inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-semibold motion-safe:transition-colors",
                      selected
                        ? "border-[var(--lk-link)] bg-[var(--lk-selected)] text-[var(--lk-ink-1)]"
                        : "border-[var(--lk-line)] bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:text-[var(--lk-ink-1)]",
                    )}
                  >
                    <span>{opt.name}</span>
                    {probe && (
                      <span
                        className={cn(
                          "lk-num font-mono text-[10.5px]",
                          probe.ok
                            ? "text-[var(--lk-status-ok-fg)]"
                            : "text-[var(--lk-status-warn-fg)]",
                        )}
                      >
                        {probe.ok && probe.latencyMs !== null
                          ? `${Math.round(probe.latencyMs)}ms`
                          : "×"}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <PillButton
              type="button"
              variant="outline"
              size="sm"
              icon={Gauge}
              loading={probing}
              onClick={() => void handleSpeedtest()}
            >
              {probing
                ? t("luchikey.keyTools.elsewhere.speedtesting")
                : t("luchikey.keyTools.elsewhere.speedtest")}
            </PillButton>
          </div>
        )}
        {platformEntries.length > 1 && (
          <SegmentedSwitch
            ariaLabel={t("luchikey.keyTools.elsewhere.platform")}
            value={activePlatform}
            onChange={setSelectedPlatform}
            options={platformEntries.map((entry) => ({
              value: entry.platform,
              label: formatPlatformName(entry.platform, t),
            }))}
            className="self-start"
          />
        )}
        <div className="flex flex-col gap-2">
          <ValueRow
            term={t("luchikey.keyTools.elsewhere.openaiBase")}
            value={endpoints.openai}
            action={
              <CopyValueButton
                value={endpoints.openai}
                label={label(t("luchikey.keyTools.elsewhere.openaiBase"))}
              />
            }
          />
          <ValueRow
            term={t("luchikey.keyTools.elsewhere.anthropicBase")}
            value={endpoints.anthropic}
            action={
              <CopyValueButton
                value={endpoints.anthropic}
                label={label(t("luchikey.keyTools.elsewhere.anthropicBase"))}
              />
            }
          />
          {showGeminiBase && (
            <ValueRow
              term={t("luchikey.keyTools.elsewhere.geminiBase")}
              value={endpoints.gemini}
              action={
                <CopyValueButton
                  value={endpoints.gemini}
                  label={label(t("luchikey.keyTools.elsewhere.geminiBase"))}
                />
              }
            />
          )}
          <RevealKeyRow
            label={t("luchikey.keyTools.elsewhere.key")}
            apiKey={apiKey.key}
            revealed={revealed}
            onToggleReveal={() => setRevealed((value) => !value)}
            copyLabel={label(t("luchikey.keyTools.elsewhere.key"))}
            testId="lk-key-elsewhere-key"
          />
        </div>
        <ElsewhereSnippets
          group={activeGroup}
          platform={activePlatform}
          endpoints={endpoints}
          fullKey={apiKey.key}
          shownKey={revealed ? apiKey.key : maskKey(apiKey.key)}
          allowImageGeneration={codexAllowImage}
          allowedModels={allowedModels}
          verifiedModels={verifiedModels}
          wsProbeOk={wsProbeOk}
          cherryBanner={cherryBanner}
          effectiveOrigin={effectiveOrigin}
        />
        {isOpenAiPlatform &&
          codexImageInfo.viaFallback &&
          codexImageInfo.fallbackGroupName && (
            <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
              {codexImageInfo.fallbackPrice && codexImageInfo.fallbackPrice > 0
                ? t("luchikey.tools.codexImageFallbackHintWithPrice", {
                    group: codexImageInfo.fallbackGroupName,
                    price: codexImageInfo.fallbackPrice,
                    defaultValue: `跨分组生图：${codexImageInfo.fallbackGroupName}（$${codexImageInfo.fallbackPrice}/次）`,
                  })
                : t("luchikey.tools.codexImageFallbackHint", {
                    group: codexImageInfo.fallbackGroupName,
                    defaultValue: `跨分组生图：${codexImageInfo.fallbackGroupName}`,
                  })}
            </p>
          )}
        <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
          {t("luchikey.keyTools.elsewhere.maskedHint")}
        </p>
      </div>
      <DialogActions>
        <PillButton variant="muted" onClick={onClose}>
          {t("luchikey.keyTools.elsewhere.close")}
        </PillButton>
      </DialogActions>
    </>
  );
}

/** 一行：说明 + 等宽的值 + 右边的按钮 */
function ValueRow({
  term,
  value,
  action,
  testId,
}: {
  term: string;
  value: string;
  action: ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-[14px] bg-[var(--lk-fill)] py-2 pe-2 ps-3.5">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {term}
        </p>
        <p
          data-testid={testId}
          className="m-0 break-all font-mono text-[13px] leading-5 text-[var(--lk-ink-1)]"
        >
          {value}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{action}</div>
    </div>
  );
}
