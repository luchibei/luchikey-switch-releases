import { useCallback, useEffect, useRef, useState } from "react";
import { copyText } from "@/lib/clipboard";
import { copySecret } from "@/lib/luchikey/secretClipboard";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";

const COPY_FEEDBACK_MS = 1500;

interface CopyFeedbackOptions {
  /** 敏感内容（绑定码、密钥、恢复码等）跳过 Windows 剪贴板历史与云同步 */
  secret?: boolean;
  successMessage?: string;
  errorMessage?: string | ((error: unknown) => string);
}

/** 统一剪贴板复制：短暂切换已复制图标状态，并做成功/失败提示。 */
export function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const copy = useCallback(
    async (text: string, options?: CopyFeedbackOptions): Promise<boolean> => {
      try {
        if (options?.secret) {
          await copySecret(text);
        } else {
          await copyText(text);
        }
        setCopied(true);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          setCopied(false);
          timerRef.current = null;
        }, COPY_FEEDBACK_MS);
        if (options?.successMessage) {
          toast.success(options.successMessage);
        }
        return true;
      } catch (error) {
        const message =
          typeof options?.errorMessage === "function"
            ? options.errorMessage(error)
            : options?.errorMessage;
        toast.error(message || extractErrorMessage(error) || String(error));
        return false;
      }
    },
    [],
  );

  return { copied, copy };
}
