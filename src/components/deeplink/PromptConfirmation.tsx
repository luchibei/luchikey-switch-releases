import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { getAppLabel } from "@/config/appConfig";
import { DeepLinkImportRequest } from "../../lib/api/deeplink";
import { Switch } from "../ui/switch";

function tryDecodeBase64Utf8(
  encoded: string,
): { ok: true; text: string } | { ok: false } {
  try {
    const normalized = encoded
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .replace(/\s+/g, "");
    const paddingLength = (4 - (normalized.length % 4)) % 4;
    if (paddingLength === 3) return { ok: false };
    const padded = normalized + "=".repeat(paddingLength);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, text };
  } catch {
    return { ok: false };
  }
}

export function PromptConfirmation({
  request,
  enableAfterImport,
  onEnableAfterImportChange,
  disabled = false,
}: {
  request: DeepLinkImportRequest;
  /** 导入后是否立即启用：用户在确认框里决定，链接里的 enabled 只是初始值 */
  enableAfterImport: boolean;
  onEnableAfterImportChange: (enabled: boolean) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [isContentExpanded, setIsContentExpanded] = useState(false);

  const { decodedContent, decodeError } = useMemo(() => {
    if (!request.content) return { decodedContent: "", decodeError: false };
    const result = tryDecodeBase64Utf8(request.content);
    if (!result.ok) {
      return { decodedContent: "", decodeError: true };
    }
    return { decodedContent: result.text, decodeError: false };
  }, [request.content]);
  const isLongContent = decodedContent.length > 500;

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold">{t("deeplink.prompt.title")}</h3>

      <div>
        <label className="block text-sm font-medium text-fg-2">
          {t("deeplink.prompt.app")}
        </label>
        <div className="mt-1 text-sm">
          {request.app ? getAppLabel(request.app) : null}
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium text-fg-2">
          {t("deeplink.prompt.name")}
        </label>
        <div className="mt-1 text-sm">{request.name}</div>
      </div>

      {request.description && (
        <div>
          <label className="block text-sm font-medium text-fg-2">
            {t("deeplink.prompt.description")}
          </label>
          <div className="mt-1 text-sm">{request.description}</div>
        </div>
      )}

      <div>
        <label className="block text-sm font-medium text-fg-2">
          {t("deeplink.prompt.contentPreview")}
        </label>
        {decodeError ? (
          <div
            role="alert"
            className="mt-1 rounded border border-transparent bg-danger-soft p-3 text-sm text-danger-text"
          >
            {t("deeplink.prompt.invalidContent", {
              defaultValue: "提示词内容解码失败，无法预览。",
            })}
          </div>
        ) : (
          <>
            <pre className="mt-1 max-h-48 overflow-auto bg-subtle p-2 rounded text-xs whitespace-pre-wrap border">
              {isContentExpanded || !isLongContent
                ? decodedContent
                : `${decodedContent.substring(0, 500)}...`}
            </pre>
            {isLongContent && (
              <button
                type="button"
                onClick={() => setIsContentExpanded((prev) => !prev)}
                className="mt-1 text-xs text-action hover:underline"
              >
                {isContentExpanded ? t("common.collapse") : t("common.expand")}
              </button>
            )}
          </>
        )}
      </div>

      <div className="flex items-center justify-between gap-4">
        <label
          htmlFor="deeplink-prompt-enable-after-import"
          className="text-sm font-medium"
        >
          {t("deeplink.prompt.enableAfterImport")}
        </label>
        <Switch
          id="deeplink-prompt-enable-after-import"
          checked={enableAfterImport}
          onCheckedChange={onEnableAfterImportChange}
          disabled={disabled}
        />
      </div>

      {enableAfterImport && (
        <div className="text-warning-text text-sm flex items-center gap-2">
          <span aria-hidden="true">⚠️</span>
          <span>{t("deeplink.prompt.enabledWarning")}</span>
        </div>
      )}
    </div>
  );
}
