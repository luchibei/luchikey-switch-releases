import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { IconCircleButton, useCopyFeedback } from "@/components/luchikey/kit";
import { groupSecret } from "./otpauth";

/**
 * 二维码旁边：怎么扫，扫不了时手动添加要填的三项（账户、密钥、基于时间），密钥四个一组、带复制。
 * 复制只在用户点了按钮时做；提示里不带密钥。
 */
export function ManualEntry({
  account,
  secret,
}: {
  account: string;
  secret: string;
}) {
  const { t } = useTranslation();
  const { copied, protection, copy } = useCopyFeedback();

  const copySecret = () => {
    void copy(secret, {
      secret: true,
      successMessage: t("luchikey.twoFactor.setup.secretCopied"),
      fallbackMessage: t("luchikey.twoFactor.setup.secretCopiedFallback"),
      // 原因里可能带着剪贴板的系统报错，不往界面上放；用户可以手动选中复制
      errorMessage: t("luchikey.twoFactor.copyFailed"),
    });
  };

  return (
    <div className="flex min-w-0 flex-1 basis-[240px] flex-col gap-2.5">
      <p className="m-0 text-[13px] leading-[19px] text-[var(--lk-ink-2)]">
        {t("luchikey.twoFactor.setup.scanTip")}
      </p>
      <p className="m-0 text-[12.5px] font-bold leading-[18px] text-[var(--lk-ink-2)]">
        {t("luchikey.twoFactor.setup.manualTitle")}
      </p>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 text-[12.5px] leading-[18px]">
        <dt className="text-[var(--lk-ink-3)]">
          {t("luchikey.twoFactor.setup.account")}
        </dt>
        <dd className="m-0 min-w-0 break-all text-[var(--lk-ink-1)]">
          {account}
        </dd>
        <dt className="text-[var(--lk-ink-3)]">
          {t("luchikey.twoFactor.setup.key")}
        </dt>
        <dd className="m-0 flex min-w-0 items-center gap-1">
          <code className="lk-num min-w-0 select-all break-all font-mono text-[13px] font-semibold leading-[19px] tracking-[0.04em] text-[var(--lk-ink-1)]">
            {groupSecret(secret)}
          </code>
          <IconCircleButton
            icon={copied ? Check : Copy}
            size={32}
            variant="ghost"
            aria-label={t("luchikey.twoFactor.setup.copySecret")}
            onClick={copySecret}
          />
        </dd>
        <dt className="text-[var(--lk-ink-3)]">
          {t("luchikey.twoFactor.setup.type")}
        </dt>
        <dd className="m-0 text-[var(--lk-ink-1)]">
          {t("luchikey.twoFactor.setup.typeValue")}
        </dd>
      </dl>
      {protection === "fallback" && (
        <p
          role="status"
          data-testid="lk-totp-secret-copy-fallback"
          className="m-0 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12px] leading-[17px] text-[var(--lk-status-warn-fg)]"
        >
          {t("luchikey.twoFactor.setup.secretCopiedFallback")}
        </p>
      )}
    </div>
  );
}
