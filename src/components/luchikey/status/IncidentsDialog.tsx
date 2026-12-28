import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  ChevronRight,
  RotateCw,
  TriangleAlert,
} from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useV3Incidents } from "../account/statusQueries";
import { V3IncidentRow } from "./V3IncidentRow";

const P = "luchikey.status.v3.incidents";

/** 事件跳到状态条：resolve 给出要看的 end（null 不给入口），onJump 关闭对话框并跳过去 */
export interface IncidentJump {
  resolve: (startedAt: string) => number | "latest" | null;
  onJump: (
    end: number | "latest",
    component?: { id: number; name: string },
  ) => void;
}

export function IncidentsDialog({
  open,
  onOpenChange,
  jump,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  jump?: IncidentJump;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [page, setPage] = useState(1);
  const query = useV3Incidents(page, open);
  const data = query.data;
  const items = data?.items ?? [];
  // 进行中事件的时长按本机时钟算到现在（只影响显示）
  const nowMs = Date.now();

  // 外部关闭弹窗（如切号 / 退出登录）时同步重置页码
  useEffect(() => {
    if (!open) setPage(1);
  }, [open]);

  // 总条数缩小时夹紧当前页，避免停在空页
  useEffect(() => {
    if (!data || query.isPlaceholderData) return;
    const size = Math.max(1, data.pageSize);
    const maxPages = Math.max(1, Math.ceil(data.total / size));
    if (page > maxPages) setPage(maxPages);
  }, [data, query.isPlaceholderData, page]);

  const handleOpenChange = (next: boolean) => {
    if (!next) setPage(1);
    onOpenChange(next);
  };

  const jumpFor = (item: (typeof items)[number]) => {
    const target = jump?.resolve(item.startedAt) ?? null;
    if (target === null || !jump) return undefined;
    return () => {
      handleOpenChange(false);
      jump.onJump(target, { id: item.componentId, name: item.componentName });
    };
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className={NARROW_DIALOG_CLASS}>
        <DialogHeading
          icon={TriangleAlert}
          tone="amber"
          title={t(`${P}.title`)}
          description={t(`${P}.hint`, {
            since: data?.since ? formatDateTime(data.since, locale) : "—",
          })}
        />
        <div className="flex min-h-0 flex-auto max-h-[min(60vh,460px)] flex-col gap-2.5 overflow-y-auto px-7 pb-5 pt-2">
          {query.isLoading && (
            <p role="status" className="text-[13px] text-[var(--lk-ink-3)]">
              {t(`${P}.loading`)}
            </p>
          )}
          {query.isError && (
            <FormErrorAlert>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {t(`${P}.loadFailed`, {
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
          {!query.isLoading && !query.isError && items.length === 0 && (
            <p className="text-[13px] text-[var(--lk-ink-3)]">
              {t(`${P}.empty`)}
            </p>
          )}
          <div
            aria-busy={query.isPlaceholderData || undefined}
            className={cn(
              "flex flex-col gap-2.5 motion-safe:transition-opacity",
              query.isPlaceholderData && "opacity-60",
            )}
          >
            {items.map((item, idx) => (
              <V3IncidentRow
                key={`${item.componentId}-${item.startedAt}-${idx}`}
                item={item}
                locale={locale}
                nowMs={nowMs}
                onViewInStrip={jumpFor(item)}
              />
            ))}
          </div>
          {data && (
            <IncidentsPager
              total={data.total}
              page={page}
              shownPage={data.page}
              pageSize={data.pageSize}
              busy={query.isFetching}
              onPage={setPage}
            />
          )}
        </div>
        <DialogActions>
          <PillButton variant="muted" onClick={() => handleOpenChange(false)}>
            {t("common.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

/** 页脚：始终「共 N 条」；超过一页时再给上一页、下一页和「页 / 总页」 */
function IncidentsPager({
  total,
  page,
  shownPage,
  pageSize,
  busy,
  onPage,
}: {
  total: number;
  page: number;
  /** 网关回的页码（翻页途中仍是上一页的） */
  shownPage: number;
  pageSize: number;
  busy: boolean;
  onPage: (page: number) => void;
}) {
  const { t } = useTranslation();
  const size = Math.max(1, pageSize);
  const pages = Math.max(1, Math.ceil(total / size));
  const paged = total > size || page > 1;
  return (
    <div className="flex items-center justify-end gap-2 pt-2">
      <span className="lk-num me-auto text-[12px] text-[var(--lk-ink-3)]">
        {t(`${P}.total`, { count: total })}
      </span>
      {paged && (
        <>
          <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
            {t(`${P}.pageOf`, { page: shownPage, pages })}
          </span>
          <PillButton
            size="sm"
            variant="outline"
            icon={ChevronLeft}
            aria-label={t("luchikey.status.prevPage")}
            disabled={page <= 1 || busy}
            onClick={() => onPage(Math.max(1, page - 1))}
          />
          <PillButton
            size="sm"
            variant="outline"
            icon={ChevronRight}
            aria-label={t("luchikey.status.nextPage")}
            disabled={page >= pages || busy}
            onClick={() => onPage(page + 1)}
          />
        </>
      )}
    </div>
  );
}
