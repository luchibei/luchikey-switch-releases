import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { History, RotateCw } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { isRelayError } from "@/lib/api/relayAccount";
import { statusApi, type V1ListData } from "@/lib/api/relayStatus";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { relayQueryKeys, useRelaySignedIn } from "../account/queries";
import { TONE_FOR_HEALTH, formatLatency } from "./statusFormat";
import { v1HealthReasonText } from "./v1Format";

type V1Item = V1ListData["items"][number];

function isUnsupportedError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.status === 404 || error.kind === "notFound" || error.status === 501)
  );
}

/** V1 渠道降级检查历史弹窗（monitor.v1DegradationChecks） */
export function V1DegradationDialog({
  item,
  open,
  locale,
  onOpenChange,
}: {
  item: V1Item;
  open: boolean;
  locale: string;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const signedIn = useRelaySignedIn();
  const query = useQuery({
    queryKey: [...relayQueryKeys.channelStatus, "v1-degradation", item.id],
    queryFn: () => statusApi.v1DegradationChecks(item.id),
    enabled: signedIn && open && item.id > 0,
    staleTime: 60_000,
    retry: false,
  });

  const items = query.data?.items ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[82vh] max-w-[560px]">
        <DialogHeading
          icon={History}
          tone="amber"
          title={t("luchikey.status.degradation.title", { name: item.name })}
          description={t("luchikey.status.degradation.subtitle")}
        />
        <div className="min-h-0 flex-auto overflow-y-auto px-7 py-2">
          {query.isLoading ? (
            <p
              role="status"
              className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]"
            >
              {t("luchikey.status.degradation.loading")}
            </p>
          ) : query.isError ? (
            isUnsupportedError(query.error) ? (
              <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
                {t("luchikey.status.degradation.unsupported")}
              </p>
            ) : (
              <div className="flex flex-col items-center gap-3 py-6 text-center">
                <p className="m-0 text-[13px] text-[var(--lk-status-exhausted-fg)]">
                  {t("luchikey.status.degradation.loadFailed", {
                    error: relayErrorMessage(t, query.error),
                  })}
                </p>
                <PillButton
                  size="sm"
                  variant="outline"
                  icon={RotateCw}
                  loading={query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  {t("luchikey.status.retry")}
                </PillButton>
              </div>
            )
          ) : items.length === 0 ? (
            <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
              {t("luchikey.status.degradation.empty")}
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {items.map((check, index) => {
                const reasonText =
                  v1HealthReasonText(t, check.reason) ?? check.reason;
                return (
                  <li
                    key={check.id ?? `${check.checkedAt ?? "row"}-${index}`}
                    className="lk-panel flex flex-col gap-1.5 rounded-[14px] px-3.5 py-2.5 text-[12.5px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <StatusPill
                          tone={TONE_FOR_HEALTH[check.health]}
                          size="sm"
                        >
                          {t(`luchikey.statusV2.health.${check.health}`)}
                        </StatusPill>
                        {check.model && (
                          <span className="truncate font-semibold text-[var(--lk-ink-1)]">
                            {check.model}
                          </span>
                        )}
                        {check.questionTitle && (
                          <span className="truncate text-[11.5px] text-[var(--lk-ink-3)]">
                            {check.questionTitle}
                          </span>
                        )}
                      </div>
                      <div className="lk-num flex items-center gap-2 text-[12px] text-[var(--lk-ink-3)]">
                        {check.latencyMs !== null && (
                          <span>
                            {t("luchikey.status.degradation.latencyLabel")}{" "}
                            {formatLatency(check.latencyMs)}
                          </span>
                        )}
                        {check.checkedAt && (
                          <span>{formatDateTime(check.checkedAt, locale)}</span>
                        )}
                      </div>
                    </div>
                    {reasonText && (
                      <p className="m-0 text-[12px] text-[var(--lk-ink-2)]">
                        <span className="text-[var(--lk-ink-3)]">
                          {t("luchikey.status.degradation.reasonPrefix", {
                            label: t("luchikey.status.degradation.reasonLabel"),
                            defaultValue: locale.toLowerCase().startsWith("zh")
                              ? "{{label}}："
                              : "{{label}}: ",
                          })}
                        </span>
                        {reasonText}
                      </p>
                    )}
                    {check.message && (
                      <p
                        className={
                          check.health === "down"
                            ? "m-0 break-words text-[12px] leading-4 text-[var(--lk-status-exhausted-fg)]"
                            : "m-0 break-words text-[12px] leading-4 text-[var(--lk-ink-3)]"
                        }
                      >
                        {check.message}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <DialogActions>
          <PillButton variant="muted" onClick={() => onOpenChange(false)}>
            {t("luchikey.status.degradation.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
