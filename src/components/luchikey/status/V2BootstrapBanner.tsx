import { useTranslation } from "react-i18next";
import type { V2Coverage } from "@/lib/api/relayStatus";

/**
 * 网关第一次启用被动监控时会在后台补齐 90 分钟到 30 天的历史窗口：这时在 KPI 上方说明一下，
 * 带进度条（照网页 ChannelStatusV2View 的回填横幅）。
 */
export function V2BootstrapBanner({
  coverage,
}: {
  coverage: V2Coverage | undefined;
}) {
  const { t } = useTranslation();
  const bootstrap = coverage?.bootstrap;
  if (!bootstrap?.active) return null;
  const raw = Number.isFinite(bootstrap.progressPercent)
    ? bootstrap.progressPercent
    : 0;
  const percent = Math.min(100, Math.max(0, Math.round(raw)));
  return (
    <section
      aria-label={t("luchikey.statusV2.bootstrap.title")}
      className="lk-row flex flex-col gap-2 rounded-[20px] bg-[var(--lk-notice-bg)] px-4 py-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[13.5px] font-bold text-[var(--lk-ink-1)]">
            {t("luchikey.statusV2.bootstrap.title")}
          </p>
          <p className="m-0 mt-0.5 text-[12.5px] text-[var(--lk-ink-2)]">
            {t("luchikey.statusV2.bootstrap.body")}
          </p>
        </div>
        <span className="lk-num shrink-0 text-[12.5px] font-bold text-[var(--lk-ink-1)]">
          {t("luchikey.statusV2.bootstrap.progress", { percent })}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={t("luchikey.statusV2.bootstrap.aria")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="lk-progressbar h-1.5 overflow-hidden rounded-full bg-[var(--lk-fill)]"
      >
        <span
          className="lk-progressbar-fill block h-full w-full origin-left rounded-full bg-[var(--lk-chart-past)] motion-safe:transition-transform motion-safe:duration-500"
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      </div>
    </section>
  );
}
