import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Activity, PlugZap, Share2 } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  DialogActions,
  DialogHeading,
  PillButton,
  ToolMark,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { RelayAppId } from "@/config/edition";
import { toast } from "@/lib/toast";
import {
  codexImageGenerationInfo,
  relayBaseUrlFor,
  supportedTools,
} from "@/lib/luchikey/keyTools";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { usePublicSettings, useRelayDashboard } from "../account/queries";
import {
  defaultClaudeRelaySelection,
  formatAppList,
} from "@/lib/luchikey/relay";
import { extractErrorMessage } from "@/utils/errorUtils";
import { useApplyRelayKey } from "../useRelayActions";
import { CopyMorphGlyph } from "./CopyValueButton";
import { KeyTestResultLine } from "./KeyTestResultLine";
import { RevealKeyRow } from "./RevealKeyRow";
import { useKeyTests } from "./useKeyTests";

const TOOL_MARK_SIZE = 32;

function useSafeReportError(): (error: unknown) => void {
  return useRelayErrorReporter();
}

interface ApplyKeyStepProps {
  apiKey: RelayApiKey;
  groups: RelayGroup[];
  onApplyingChange?: (busy: boolean) => void;
  onUseElsewhere?: (apiKey: RelayApiKey) => void;
  onDone: () => void;
}

/**
 * 新建对话框的第二步：展示打码 Key（可看原文、复制）、测试连接、在其他软件中使用；
 * 若分组支持本机工具，则询问「用于哪些工具」，选好后写配置并切到中转站。
 */
export function ApplyKeyStep({
  apiKey,
  groups,
  onApplyingChange,
  onUseElsewhere,
  onDone,
}: ApplyKeyStepProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useSafeReportError();
  const applyKey = useApplyRelayKey();
  const publicSettings = usePublicSettings().data;
  const tools = supportedTools(apiKey, groups);
  const codexImageInfo = codexImageGenerationInfo(
    apiKey,
    groups,
    publicSettings
      ? {
          enabled: publicSettings.codexImageFallbackEnabled,
          groupName: publicSettings.codexImageFallbackGroupName,
          price: publicSettings.codexImageFallbackPrice,
        }
      : undefined,
  );
  const codexImageSupport = codexImageInfo.allowed;
  const [selected, setSelected] = useState<RelayAppId[]>(() =>
    defaultClaudeRelaySelection(tools),
  );
  const [applying, setApplying] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onApplyingChange?.(applying);
    return () => onApplyingChange?.(false);
  }, [applying, onApplyingChange]);

  // 勾选后仍按工具的固定顺序排，不按点的先后
  const toggle = (app: RelayAppId, checked: boolean) =>
    setSelected((current) =>
      checked
        ? tools.filter((item) => item === app || current.includes(item))
        : current.filter((item) => item !== app),
    );

  const apply = async () => {
    if (inFlightRef.current || applying) return;
    inFlightRef.current = true;
    setApplying(true);
    const target = captureProfileTarget(queryClient);
    try {
      const results = await applyKey({
        apiKey: apiKey.key,
        apps: selected,
        baseUrl: relayBaseUrlFor(apiKey, groups),
        codexAllowImageGeneration: selected.includes("codex")
          ? codexImageSupport
          : undefined,
      });
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (results.every((result) => result.ok)) onDone();
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      // 各工具的失败在 applyKey 里已经提示过；走到这里是意料之外的错
      toast.error(
        t("luchikey.setup.failed", {
          app: formatAppList(
            selected.map((app) => APP_DISPLAY_NAME[app]),
            i18n.language,
          ),
          error: extractErrorMessage(error) || String(error),
        }),
      );
      reportError?.(error);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setApplying(false);
    }
  };

  return (
    <>
      <DialogHeading
        icon={PlugZap}
        tone="green"
        title={t("luchikey.keys.applyTitle", { name: apiKey.name })}
        description={
          tools.length > 0
            ? t("luchikey.keys.applyHint")
            : t("luchikey.keyTools.applyStep.noToolsHint")
        }
      />
      <div className="flex max-h-[min(70vh,560px)] flex-col gap-3 overflow-y-auto px-7 py-2">
        <div className="flex flex-col gap-1.5">
          <RevealKeyRow
            label={t("luchikey.keyTools.applyStep.keyLabel")}
            apiKey={apiKey.key}
            revealed={revealed}
            onToggleReveal={() => setRevealed((value) => !value)}
            copyLabel={t("luchikey.keyTools.elsewhere.copyNamed", {
              name: t("luchikey.keyTools.applyStep.keyLabel"),
            })}
            testId="lk-apply-step-key"
            truncate
          />
          <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
            {t("luchikey.keyTools.elsewhere.maskedHint")}
          </p>
        </div>
        <NewKeyQuickActions
          apiKey={apiKey}
          applying={applying}
          onUseElsewhere={
            tools.length > 0 && onUseElsewhere
              ? () => onUseElsewhere(apiKey)
              : undefined
          }
        />
        {tools.length > 0 && (
          <div className="flex flex-col gap-2 pt-1">
            {tools.map((app) => (
              <label
                key={app}
                data-app={app}
                className="lk-tool-tile flex cursor-pointer items-center gap-3 py-2 pe-4 ps-3.5"
              >
                <Checkbox
                  checked={selected.includes(app)}
                  disabled={applying}
                  onCheckedChange={(checked) => toggle(app, checked)}
                />
                <ToolMark app={app} size={TOOL_MARK_SIZE} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-bold text-[var(--lk-ink-1)]">
                    {APP_DISPLAY_NAME[app]}
                  </span>
                  {app === "codex" && codexImageSupport !== undefined && (
                    <span className="block truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
                      {codexImageSupport
                        ? codexImageInfo.viaFallback &&
                          codexImageInfo.fallbackGroupName
                          ? codexImageInfo.fallbackPrice &&
                            codexImageInfo.fallbackPrice > 0
                            ? t(
                                "luchikey.tools.codexImageFallbackHintWithPrice",
                                {
                                  group: codexImageInfo.fallbackGroupName,
                                  price: codexImageInfo.fallbackPrice,
                                  defaultValue: `跨分组生图：${codexImageInfo.fallbackGroupName}（$${codexImageInfo.fallbackPrice}/次）`,
                                },
                              )
                            : t("luchikey.tools.codexImageFallbackHint", {
                                group: codexImageInfo.fallbackGroupName,
                                defaultValue: `跨分组生图：${codexImageInfo.fallbackGroupName}`,
                              })
                          : t("luchikey.tools.codexImageApplySupportedHint")
                        : t("luchikey.tools.codexImageApplyTextOnlyHint")}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </div>
        )}
      </div>
      <DialogActions>
        {tools.length > 0 ? (
          <>
            <PillButton variant="muted" onClick={onDone} disabled={applying}>
              {t("luchikey.keys.applySkip")}
            </PillButton>
            <PillButton
              loading={applying}
              disabled={selected.length === 0}
              onClick={() => void apply()}
            >
              {t("luchikey.keys.applySubmit")}
            </PillButton>
          </>
        ) : (
          <>
            <PillButton variant="muted" onClick={onDone} disabled={applying}>
              {t("luchikey.keyTools.applyStep.done")}
            </PillButton>
            {onUseElsewhere && (
              <PillButton
                disabled={applying}
                onClick={() => onUseElsewhere(apiKey)}
              >
                {t("luchikey.keyTools.applyStep.useElsewhere")}
              </PillButton>
            )}
          </>
        )}
      </DialogActions>
    </>
  );
}

/** 刚建好的 Key：「复制 Key」「测试连接」「在其他软件中使用」，测试结果就地显示 */
function NewKeyQuickActions({
  apiKey,
  applying,
  onUseElsewhere,
}: {
  apiKey: RelayApiKey;
  applying: boolean;
  onUseElsewhere?: () => void;
}) {
  const { t } = useTranslation();
  const reportError = useSafeReportError();
  const dashboard = useRelayDashboard();
  const { copied, copy } = useCopyFeedback();
  const tests = useKeyTests(reportError);
  const state = tests.stateOf(apiKey.id);
  const test = () => void tests.run(apiKey.id);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <PillButton
          variant="outline"
          size="sm"
          icon={CopyMorphGlyph}
          data-copied={copied ? "true" : "false"}
          className="lk-copy-btn"
          onClick={() =>
            void copy(apiKey.key, {
              secret: true,
              successMessage: t("luchikey.keys.copied"),
              errorMessage: (error) =>
                t("luchikey.keys.copyFailed", {
                  error: extractErrorMessage(error) || String(error),
                }),
            })
          }
        >
          {t("luchikey.keyTools.applyStep.copyKey")}
        </PillButton>
        <PillButton
          variant="outline"
          size="sm"
          icon={Activity}
          loading={state.phase === "running"}
          onClick={test}
        >
          {t("luchikey.keyTools.test.button")}
        </PillButton>
        {onUseElsewhere && (
          <PillButton
            variant="outline"
            size="sm"
            icon={Share2}
            disabled={applying}
            onClick={onUseElsewhere}
          >
            {t("luchikey.keyTools.applyStep.useElsewhere")}
          </PillButton>
        )}
      </div>
      <KeyTestResultLine
        apiKey={apiKey}
        state={state}
        accountBalance={dashboard.data?.availableBalance}
        onRetry={test}
      />
    </div>
  );
}
