import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Activity, Check, Copy, PlugZap } from "lucide-react";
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
import { relayBaseUrlFor, supportedTools } from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import { extractErrorMessage } from "@/utils/errorUtils";
import { useApplyRelayKey } from "../useRelayActions";
import { KeyTestResultLine } from "./KeyTestResultLine";
import { useKeyTests } from "./useKeyTests";

const TOOL_MARK_SIZE = 32;

interface ApplyKeyStepProps {
  apiKey: RelayApiKey;
  groups: RelayGroup[];
  onApplyingChange?: (busy: boolean) => void;
  onDone: () => void;
}

/**
 * 新建对话框的第二步：先能复制这把 Key、测一下连接；再问「用于哪些工具」，选好后写配置并切到中转站。
 */
export function ApplyKeyStep({
  apiKey,
  groups,
  onApplyingChange,
  onDone,
}: ApplyKeyStepProps) {
  const { t, i18n } = useTranslation();
  const applyKey = useApplyRelayKey();
  const tools = supportedTools(apiKey, groups);
  const [selected, setSelected] = useState<RelayAppId[]>(tools);
  const [applying, setApplying] = useState(false);
  const inFlightRef = useRef(false);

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
    try {
      const results = await applyKey({
        apiKey: apiKey.key,
        apps: selected,
        baseUrl: relayBaseUrlFor(apiKey, groups),
      });
      if (results.every((result) => result.ok)) onDone();
    } catch (error) {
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
    } finally {
      inFlightRef.current = false;
      setApplying(false);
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
            : t("luchikey.keys.applyNone")
        }
      />
      <NewKeyQuickActions apiKey={apiKey} />
      {tools.length > 0 && (
        <div className="flex max-h-[min(50vh,420px)] flex-col gap-2 overflow-y-auto px-7 py-3">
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
              <span className="min-w-0 truncate text-[14px] font-bold text-[var(--lk-ink-1)]">
                {APP_DISPLAY_NAME[app]}
              </span>
            </label>
          ))}
        </div>
      )}
      <DialogActions>
        <PillButton variant="muted" onClick={onDone} disabled={applying}>
          {t("luchikey.keys.applySkip")}
        </PillButton>
        {tools.length > 0 && (
          <PillButton
            loading={applying}
            disabled={selected.length === 0}
            onClick={() => void apply()}
          >
            {t("luchikey.keys.applySubmit")}
          </PillButton>
        )}
      </DialogActions>
    </>
  );
}

/** 刚建好的 Key：「复制 Key」「测试连接」，测试结果就地显示 */
function NewKeyQuickActions({ apiKey }: { apiKey: RelayApiKey }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const tests = useKeyTests();
  const state = tests.stateOf(apiKey.id);
  const test = () => void tests.run(apiKey.id);
  return (
    <div className="flex flex-col gap-2 px-7 pt-1">
      <div className="flex flex-wrap items-center gap-2">
        <PillButton
          variant="outline"
          size="sm"
          icon={copied ? Check : Copy}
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
      </div>
      <KeyTestResultLine apiKey={apiKey} state={state} onRetry={test} />
    </div>
  );
}
