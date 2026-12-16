import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

interface CaptchaImageProps {
  imageDataUrl: string | undefined;
  loading: boolean;
  failed: boolean;
  disabled?: boolean;
  onRefresh: () => void;
}

/**
 * 验证码图片：整块是按钮，点一下换一张。右下角的小圆钮只是提示「能换」（装饰）；
 * 没加载出来时显示重试图标，加载中转圈（系统要求减少动态效果时不转）。
 */
export function CaptchaImage({
  imageDataUrl,
  loading,
  failed,
  disabled = false,
  onRefresh,
}: CaptchaImageProps) {
  const { t } = useTranslation();
  const label = failed
    ? t("luchikey.login.captchaFailed")
    : t("luchikey.login.captchaRefresh");
  const showImage = Boolean(imageDataUrl) && !failed;

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onRefresh}
      aria-label={label}
      title={label}
      className={cn(
        "lk-shadow-hairline relative flex h-10 w-[120px] shrink-0 items-center justify-center overflow-hidden rounded-[14px] bg-[var(--lk-panel)] text-[var(--lk-ink-3)]",
        "motion-safe:transition-colors disabled:cursor-not-allowed disabled:opacity-60",
        !disabled && "hover:bg-[var(--lk-fill-hover)]",
        failed && "text-[var(--lk-danger-fg)]",
      )}
    >
      {showImage ? (
        <>
          <img
            src={imageDataUrl}
            alt={t("luchikey.login.captcha")}
            draggable={false}
            className={cn(
              "h-full w-full object-cover",
              loading && "opacity-40",
            )}
          />
          <span
            aria-hidden="true"
            className="lk-shadow-card absolute bottom-1 end-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--lk-raised)] text-[var(--lk-ink-icon)]"
          >
            <RefreshCw className="lk-icon h-3 w-3" />
          </span>
        </>
      ) : failed ? (
        <RefreshCw className="lk-icon h-4 w-4" aria-hidden="true" />
      ) : (
        <Loader2
          className="lk-icon h-4 w-4 motion-safe:animate-spin"
          aria-label={t("luchikey.login.captchaLoading")}
        />
      )}
    </button>
  );
}
