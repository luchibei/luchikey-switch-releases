import { useTranslation } from "react-i18next";
import { Eye, EyeOff } from "lucide-react";
import { IconCircleButton } from "@/components/luchikey/kit";
import { maskKey } from "@/lib/luchikey/keyTools";
import { cn } from "@/lib/utils";
import { CopyValueButton } from "./CopyValueButton";

interface RevealKeyRowProps {
  label: string;
  apiKey: string;
  revealed: boolean;
  onToggleReveal: () => void;
  copyLabel: string;
  testId?: string;
  /** 单行截断（新建成功页），或自动折行（「在其他软件中使用」） */
  truncate?: boolean;
}

/** 一行 API Key：默认打码，点眼睛切换明文，复制永远复制完整 Key（不进剪贴板历史） */
export function RevealKeyRow({
  label,
  apiKey,
  revealed,
  onToggleReveal,
  copyLabel,
  testId,
  truncate = false,
}: RevealKeyRowProps) {
  const { t } = useTranslation();
  const masked = maskKey(apiKey);
  const shown = revealed ? apiKey : masked;

  return (
    <div className="flex items-center gap-3 rounded-[14px] bg-[var(--lk-fill)] py-2 pe-2 ps-3.5">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {label}
        </p>
        <p
          data-testid={testId}
          title={truncate ? masked : undefined}
          className={cn(
            "m-0 font-mono text-[13px] leading-5 text-[var(--lk-ink-1)]",
            truncate ? "truncate" : "break-all",
          )}
        >
          {shown}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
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
          onClick={onToggleReveal}
        />
        <CopyValueButton value={apiKey} secret label={copyLabel} />
      </div>
    </div>
  );
}
