import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TriangleAlert } from "lucide-react";
import {
  DialogHeading,
  NARROW_DIALOG_CLASS,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useV3Incidents } from "../account/statusQueries";

export function IncidentsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const query = useV3Incidents(page, open);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={NARROW_DIALOG_CLASS}>
        <DialogHeading
          icon={TriangleAlert}
          tone="amber"
          title={t("luchikey.status.incidentsTitle")}
          description={t("luchikey.status.subtitleV3")}
        />
        <div className="flex max-h-[min(60vh,460px)] flex-col gap-2.5 overflow-y-auto px-6 pb-5 pt-2">
          {query.isLoading && (
            <p className="text-[13px] text-[var(--lk-ink-3)]">…</p>
          )}
          {!query.isLoading && (query.data?.items.length ?? 0) === 0 && (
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
                  {item.endedAt ? item.endedAt : t("luchikey.status.ongoing")}
                </StatusPill>
              </div>
              <div className="mt-1 text-[11.5px] text-[var(--lk-ink-3)]">
                {item.startedAt} ·{" "}
                {t("luchikey.status.durationSlots", { n: item.downSlots })}
              </div>
              {item.topError && (
                <div className="mt-1 rounded-lg bg-[var(--lk-surface-2)] px-2 py-1 font-mono text-[11px] text-[var(--lk-ink-2)]">
                  {item.topError}
                </div>
              )}
            </div>
          ))}
          {query.data && query.data.total > query.data.pageSize && (
            <div className="flex justify-end gap-2 pt-2">
              <PillButton
                size="sm"
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                &lt;
              </PillButton>
              <PillButton
                size="sm"
                variant="outline"
                disabled={page * query.data.pageSize >= query.data.total}
                onClick={() => setPage((p) => p + 1)}
              >
                &gt;
              </PillButton>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
