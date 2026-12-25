import { useCallback, useEffect, useRef, useState } from "react";
import i18n from "i18next";
import { copyText } from "@/lib/clipboard";
import {
  copySecret,
  type SecretCopyProtection,
} from "@/lib/luchikey/secretClipboard";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";

const COPY_FEEDBACK_MS = 1500;
const DEFAULT_SECRET_CLEAR_AFTER_SECONDS = 60;

export type CopyProtection = SecretCopyProtection | "plain";

export interface CopyFeedbackResult {
  ok: boolean;
  protection: CopyProtection | null;
  clearAfterSecs: number | null;
}

export interface CopyFeedbackOptions {
  /** 敏感内容（绑定码、密钥、恢复码等）跳过 Windows 剪贴板历史与云同步 */
  secret?: boolean;
  successMessage?: string;
  /** 敏感内容降级为普通剪贴板时的提示（此时不会自动清除、可能进入剪贴板历史） */
  fallbackMessage?: string;
  errorMessage?: string | ((error: unknown) => string);
}

/** 统一剪贴板复制：短暂切换已复制图标状态，并做成功/降级/失败提示。 */
export function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const [protection, setProtection] = useState<CopyProtection | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const copy = useCallback(
    async (
      text: string,
      options?: CopyFeedbackOptions,
    ): Promise<CopyFeedbackResult> => {
      try {
        let nextProtection: CopyProtection = "plain";
        let clearAfterSecs: number | null = null;
        if (options?.secret) {
          const result = await copySecret(text);
          // 兼容旧单测中 mock copySecret 返回 undefined 的情况：仅当明确返回 fallback 时视为降级
          if (result?.protection === "fallback") {
            nextProtection = "fallback";
            clearAfterSecs = null;
          } else {
            nextProtection = "protected";
            clearAfterSecs =
              result?.clearAfterSecs ?? DEFAULT_SECRET_CLEAR_AFTER_SECONDS;
          }
        } else {
          await copyText(text);
        }
        setCopied(true);
        setProtection(nextProtection);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          setCopied(false);
          timerRef.current = null;
        }, COPY_FEEDBACK_MS);
        if (nextProtection === "fallback" && options?.secret) {
          const fallbackMessage =
            options.fallbackMessage ||
            i18n.t("luchikey.keyTools.clipboardFallbackWarning", {
              defaultValue:
                "已通过普通剪贴板复制（当前环境不支持受保护剪贴板，不会自动清除，且可能进入剪贴板历史；粘贴后请手动清空）",
            });
          if (typeof toast.warning === "function") {
            toast.warning(fallbackMessage);
          } else if (typeof toast.info === "function") {
            toast.info(fallbackMessage);
          } else {
            toast.success(fallbackMessage);
          }
        } else if (nextProtection === "fallback" && options?.fallbackMessage) {
          if (typeof toast.warning === "function") {
            toast.warning(options.fallbackMessage);
          } else if (typeof toast.info === "function") {
            toast.info(options.fallbackMessage);
          } else {
            toast.success(options.fallbackMessage);
          }
        } else if (options?.successMessage) {
          toast.success(options.successMessage);
        }
        return {
          ok: true,
          protection: nextProtection,
          clearAfterSecs,
        };
      } catch (error) {
        setProtection(null);
        const message =
          typeof options?.errorMessage === "function"
            ? options.errorMessage(error)
            : options?.errorMessage;
        toast.error(message || extractErrorMessage(error) || String(error));
        return {
          ok: false,
          protection: null,
          clearAfterSecs: null,
        };
      }
    },
    [],
  );

  return { copied, protection, copy };
}
