import { useTranslation } from "react-i18next";
import { ClipboardPaste } from "lucide-react";
import { IconCircleButton } from "@/components/luchikey/kit";
import { extractRedeemCode } from "./redeemCode";

/** 兑换码输入框旁的「粘贴」按钮：只在用户点击时读剪贴板 */
export function RedeemPasteButton({
  disabled,
  onPasteCode,
  onDenied,
  onNotCode,
}: {
  disabled: boolean;
  onPasteCode: (code: string) => void;
  onDenied: () => void;
  onNotCode: () => void;
}) {
  const { t } = useTranslation();

  const handleClick = async () => {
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
    <IconCircleButton
      type="button"
      variant="soft"
      size={44}
      icon={ClipboardPaste}
      disabled={disabled}
      aria-label={t("luchikey.wallet.paste")}
      onClick={() => void handleClick()}
    />
  );
}
