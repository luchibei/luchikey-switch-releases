import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  ChevronRight,
  RotateCw,
  TriangleAlert,
} from "lucide-react";
import {
  DialogHeading,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useV3Incidents } from "../account/statusQueries";

export function IncidentsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [page, setPage] = useState(1);
  const query = useV3Incidents(page, open);

  const handleOpenChange = (next: boolean) => {
    if (!next) setPage(1);
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className={NARROW_DIALOG_CLASS}>
        <DialogHeading
          icon={TriangleAlert}
          tone="amber"
          title={t("luchikey.status.incidentsTitle")}
          description={t("luchikey.status.subtitleV3")}
        />
        <div className="flex max-h-[min(60vh,460px)] flex-col gap-2.5 overflow-y-auto px-7 pb-5 pt-2">
          {query.isLoading && (
            <p role="status" className="text-[13px] text-[var(--lk-ink-3)]">
              {t("luchikey.status.loadingIncidents")}
            </p>
          )}
          {query.isError && (
            <FormErrorAlert>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {t("luchikey.status.incidentsLoadFailed", {
                    error: relayErrorMessage(t, query.error),
                  })}
                </span>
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
            </FormErrorAlert>
          )}
          {!query.isLoading &&
            !query.isError &&
            (query.data?.items.length ?? 0) === 0 && (
              <p className="text-[13px] text-[var(--lk-ink-3)]">
                {t("luchikey.status.incidentsEmpty")}
              </p>
            )}
          {query.data?.items.map((item, idx) => (
            <div
              key={`${item.componentId}-${item.startedAt}-${idx}`}
              className="lk-row rounded-2xl p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-bold text-[var(--lk-ink-1)]">
                  {item.componentName}
                </span>
                <StatusPill tone={item.endedAt ? "off" : "exhausted"}>
                  <span className="lk-num">
                    {item.endedAt
                      ? formatDateTime(item.endedAt, locale)
                      : t("luchikey.status.ongoing")}
                  </span>
                </StatusPill>
              </div>
              <div className="lk-num mt-1 text-[11.5px] text-[var(--lk-ink-3)]">
                {formatDateTime(item.startedAt, locale)} ·{" "}
                {t("luchikey.status.durationSlots", { n: item.downSlots })}
              </div>
              {item.topError && (
                <div className="mt-1 whitespace-pre-wrap break-all rounded-lg bg-[var(--lk-fill)] px-2 py-1 font-mono text-[11px] text-[var(--lk-ink-2)]">
                  {item.topError}
                </div>
              )}
            </div>
          ))}
          {query.data && query.data.total > query.data.pageSize && (
            <div className="flex items-center justify-end gap-2 pt-2">
              <span className="lk-num mr-auto text-[12px] text-[var(--lk-ink-3)]">
                {t("luchikey.status.incidentsPage", { page })}
              </span>
              <PillButton
                size="sm"
                variant="outline"
                icon={ChevronLeft}
                aria-label={t("luchikey.status.prevPage")}
                disabled={page <= 1 || query.isFetching}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              />
              <PillButton
                size="sm"
                variant="outline"
                icon={ChevronRight}
                aria-label={t("luchikey.status.nextPage")}
                disabled={
                  page * query.data.pageSize >= query.data.total ||
                  query.isFetching
                }
                onClick={() => setPage((p) => p + 1)}
              />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
