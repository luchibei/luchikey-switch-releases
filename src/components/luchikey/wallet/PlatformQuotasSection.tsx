import { useTranslation } from "react-i18next";
import { Shield } from "lucide-react";
import {
  hasConfiguredQuota,
  hasResetCountdown,
} from "@/lib/luchikey/platformQuota";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { usePlatformQuotas } from "../account/subscriptionQueries";
import { PlatformQuotaBars } from "./PlatformQuotaBars";
import { useSharedMinuteClock } from "./useSharedMinuteClock";

export function PlatformQuotasSection() {
  const { t } = useTranslation();
  const query = usePlatformQuotas();
  const quotas = query.data ?? [];
  // 任一档限额不为 null（含 limit <= 0 表示禁用）即显示
  const configured = quotas.filter(hasConfiguredQuota);
  const needsCountdown = hasResetCountdown(configured);
  const nowMs = useSharedMinuteClock(needsCountdown);

  if (configured.length === 0) return null;

  return (
    <section data-testid="lk-platform-quotas" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield
            className="h-4 w-4 text-[var(--lk-link)]"
            aria-hidden="true"
          />
          <h2 className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]">
            {t("luchikey.subscriptions.platformQuotasTitle")}
          </h2>
        </div>
        <span className="text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.subscriptions.platformQuotasHint")}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {configured.map((item) => (
          <div
            key={item.platform}
            className="lk-row flex flex-col gap-2.5 rounded-[20px] p-4"
          >
            <div className="text-[13.5px] font-bold text-[var(--lk-ink-1)]">
              {formatPlatformName(item.platform, t)}
            </div>
            <PlatformQuotaBars quota={item} nowMs={nowMs} />
          </div>
        ))}
      </div>
    </section>
  );
}
