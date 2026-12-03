import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff, Share2 } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  IconCircleButton,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { maskKey } from "@/lib/luchikey/keyTools";
import { usePublicSettings } from "../account/queries";
import { CopyValueButton } from "./CopyValueButton";
import { ElsewhereSnippets } from "./ElsewhereSnippets";
import { defaultSnippet, keyEndpoints, relayApiBase } from "./keySnippets";

interface UseElsewhereDialogProps {
  /** 要在其他软件里用的 Key；null 时对话框关着 */
  apiKey: RelayApiKey | null;
  groups: readonly RelayGroup[];
  onClose: () => void;
}

/**
 * 「在其他软件中使用」：Base URL（OpenAI 兼容的带 /v1，Anthropic 的不带）、这把 Key（默认打码，
 * 可以显示完整的）和几种常用写法。复制出去的总是完整的 Key，走不进剪贴板历史的复制。
 */
export function UseElsewhereDialog({
  apiKey,
  groups,
  onClose,
}: UseElsewhereDialogProps) {
  return (
    <Dialog
      open={apiKey !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-w-[580px]"
        data-testid="lk-key-elsewhere-dialog"
      >
        {apiKey && (
          <ElsewhereBody
            key={apiKey.id}
            apiKey={apiKey}
            groups={groups}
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
  onClose,
}: {
  apiKey: RelayApiKey;
  groups: readonly RelayGroup[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const settings = usePublicSettings();
  const [revealed, setRevealed] = useState(false);
  const endpoints = keyEndpoints(
    relayApiBase(settings.data?.apiBaseUrl),
    apiKey,
    groups,
  );
  const shownKey = revealed ? apiKey.key : maskKey(apiKey.key);
  const label = (name: string) =>
    t("luchikey.keyTools.elsewhere.copyNamed", { name });

  return (
    <>
      <DialogHeading
        icon={Share2}
        tone="blue"
        title={t("luchikey.keyTools.elsewhere.title")}
        description={t("luchikey.keyTools.elsewhere.description", {
          name: apiKey.name,
        })}
      />
      <div className="flex max-h-[min(62vh,520px)] flex-col gap-4 overflow-y-auto px-7 py-3">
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
          <ValueRow
            term={t("luchikey.keyTools.elsewhere.key")}
            value={shownKey}
            testId="lk-key-elsewhere-key"
            action={
              <>
                <IconCircleButton
                  aria-label={t(
                    revealed
                      ? "luchikey.keyTools.elsewhere.hide"
                      : "luchikey.keyTools.elsewhere.reveal",
                  )}
                  aria-pressed={revealed}
                  size={32}
                  variant="white"
                  icon={revealed ? EyeOff : Eye}
                  onClick={() => setRevealed((value) => !value)}
                />
                <CopyValueButton
                  value={apiKey.key}
                  secret
                  label={label(t("luchikey.keyTools.elsewhere.key"))}
                />
              </>
            }
          />
        </div>
        <ElsewhereSnippets
          endpoints={endpoints}
          fullKey={apiKey.key}
          shownKey={shownKey}
          initialSnippet={defaultSnippet(apiKey, groups)}
        />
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
