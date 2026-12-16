import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { IconCircleButton, useCopyFeedback } from "@/components/luchikey/kit";
import { extractErrorMessage } from "@/utils/errorUtils";

interface CopyValueButtonProps {
  /** 要复制的内容 */
  value: string;
  /** 按钮的名字（读屏、悬停提示），如「复制 Base URL」 */
  label: string;
  /** 含 Key 的内容：跳过 Windows 剪贴板历史与云同步 */
  secret?: boolean;
}

/** 小圆的「复制」按钮：复制后短暂变成对勾，成功、失败都有提示 */
export function CopyValueButton({
  value,
  label,
  secret = false,
}: CopyValueButtonProps) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  return (
    <IconCircleButton
      aria-label={label}
      size={32}
      variant="white"
      icon={copied ? Check : Copy}
      onClick={() =>
        void copy(value, {
          secret,
          successMessage: t("luchikey.keyTools.elsewhere.copied"),
          errorMessage: (error) =>
            t("luchikey.keyTools.elsewhere.copyFailed", {
              error: extractErrorMessage(error) || String(error),
            }),
        })
      }
    />
  );
}
