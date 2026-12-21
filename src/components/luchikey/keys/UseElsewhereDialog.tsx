import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Share2 } from "lucide-react";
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
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { codexImageGenerationInfo, maskKey } from "@/lib/luchikey/keyTools";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { usePublicSettings, useRelayStatus } from "../account/queries";
import { CopyValueButton } from "./CopyValueButton";
import { ElsewhereSnippets } from "./ElsewhereSnippets";
import { keyPlatformEntries } from "./keySnippetClients";
import { keyEndpointsForPlatform, relayApiBase } from "./keySnippets";
import { RevealKeyRow } from "./RevealKeyRow";

interface UseElsewhereDialogProps {
  /** 要在其他软件里用的 Key；null 时对话框关着 */
  apiKey: RelayApiKey | null;
  groups: readonly RelayGroup[];
  onClose: () => void;
}

/**
 * 「在其他软件中使用」：多平台切换、Base URL、打码 Key 与各客户端配置片段。
 */
export function UseElsewhereDialog({
  apiKey,
  groups,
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
        className="max-w-[640px]"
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
  headingRef,
  onClose,
}: {
  apiKey: RelayApiKey;
  groups: readonly RelayGroup[];
  headingRef: React.RefObject<HTMLDivElement>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const settings = usePublicSettings();
  const relayStatus = useRelayStatus();
  const effectiveOrigin = relayStatus.data?.effectiveOrigin;
  const [revealed, setRevealed] = useState(false);
  const [importingCherry, setImportingCherry] = useState(false);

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
  const baseRoot = relayApiBase(settings.data?.apiBaseUrl, effectiveOrigin);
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
  const codexAllowImage = isOpenAiPlatform ? codexImageInfo.allowed : undefined;
  const showGeminiBase =
    activePlatform === "gemini" || activePlatform === "antigravity";

  const cherryInput = cherryImportInput({
    platform: activePlatform,
    baseRoot,
    apiKey: apiKey.key,
    siteName: EDITION.relayName,
    multiPlatform: platformEntries.length > 1,
  });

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
