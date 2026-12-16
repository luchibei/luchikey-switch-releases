import { useTranslation } from "react-i18next";
import { PillButton } from "@/components/luchikey/kit";
import { extractRedeemCode } from "./redeemCode";

/** 从会员代充商店回到应用后显示一次的提示条：方便一键粘贴兑换码 */
export function ShopReturnHint({
  disabled,
  onPasteCode,
  onDenied,
  onNotCode,
  onDismiss,
}: {
  disabled: boolean;
  onPasteCode: (code: string) => void;
  onDenied: () => void;
  onNotCode: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      const code = extractRedeemCode(text);
      if (code) {
        onPasteCode(code);
      } else {
        onNotCode();
      }
    } catch {
      onDenied();
    }
  };

  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12.5px] leading-[18px] text-[var(--lk-status-warn-fg)]"
    >
      <span className="min-w-0 flex-[1_1_180px] font-medium">
        {t("luchikey.wallet.shopReturnHint")}
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        <PillButton
          size="sm"
          disabled={disabled}
          onClick={() => void handlePaste()}
        >
          {t("luchikey.wallet.shopReturnPaste")}
        </PillButton>
        <PillButton variant="link" size="sm" onClick={onDismiss}>
          {t("luchikey.wallet.shopReturnDismiss")}
        </PillButton>
      </div>
    </div>
  );
}
