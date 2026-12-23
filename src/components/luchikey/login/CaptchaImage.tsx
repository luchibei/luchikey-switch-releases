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
 * 验证码图片：整块是按钮，点一下换一张。网关画的是 180×52 的点阵字，原样显示、不缩放不裁边，
 * 上面也不叠任何东西——以前右下角有个刷新小圆钮，正好盖住最后一个字符，R 会看成 P。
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
      aria-busy={loading || undefined}
      onClick={onRefresh}
      aria-label={label}
      title={label}
      className={cn(
        "lk-shadow-hairline flex h-[52px] w-[180px] shrink-0 items-center justify-center overflow-hidden rounded-[14px] bg-[var(--lk-panel)] text-[var(--lk-ink-3)]",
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
            width={180}
            height={52}
            draggable={false}
            className={cn(
              "h-full w-full object-contain",
              loading && "opacity-40",
            )}
          />
          {loading && (
            <span role="status" className="sr-only">
              {t("luchikey.login.captchaLoading")}
            </span>
          )}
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
