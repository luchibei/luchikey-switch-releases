import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { IconCircleButton, useCopyFeedback } from "@/components/luchikey/kit";
import { cn } from "@/lib/utils";
import { extractErrorMessage } from "@/utils/errorUtils";

/**
 * 双图标叠放（Copy ↔ Check）：与按钮上的 `.lk-copy-btn` + `data-copied="true"|"false"`
 * 配合 kit.css，在 GPU 合成层执行 scale(1↔0.6) + opacity 形变（160ms spring），
 * `prefers-reduced-motion: reduce` 下 0ms 直切；模块级稳定引用避免切换时重建 DOM。
 */
export function CopyMorphGlyph({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-lk-copy-morph=""
      className={cn(
        "lk-copy-morph relative inline-flex shrink-0 items-center justify-center",
        className,
      )}
    >
      <Copy
        data-lk-copy-glyph="copy"
        className="lk-icon lk-copy-morph-copy h-full w-full"
      />
      <Check
        data-lk-copy-glyph="check"
        className="lk-icon lk-copy-morph-check absolute inset-0 h-full w-full"
      />
    </span>
  );
}

interface CopyValueButtonProps {
  /** 要复制的内容 */
  value: string;
  /** 按钮的名字（读屏、悬停提示），如「复制 Base URL」 */
  label: string;
  /** 含 Key 的内容：跳过 Windows 剪贴板历史与云同步 */
  secret?: boolean;
}

/** 小圆的「复制」按钮：复制后双图标合成层形变为对勾 + 底色轻闪，成功、失败都有提示 */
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
      icon={CopyMorphGlyph}
      data-copied={copied ? "true" : "false"}
      className="lk-copy-btn"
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
