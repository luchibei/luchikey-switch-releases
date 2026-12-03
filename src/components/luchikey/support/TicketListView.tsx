import { useTranslation } from "react-i18next";
import { Inbox, LifeBuoy, Plus, RotateCw } from "lucide-react";
import {
  DialogActions,
  FormErrorAlert,
  IconCircleButton,
  PillButton,
  RoundBadge,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import type { Page } from "@/lib/api/relayGateway";
import {
  TICKET_FILTERS,
  isTicketsDisabled,
  type Ticket,
  type TicketFilter,
  type TicketSummary,
} from "@/lib/api/relayTickets";
import { cn } from "@/lib/utils";
import { useTickets } from "../account/supportQueries";
import {
  RowsSkeleton,
  TicketsDisabledState,
  TicketsHeader,
} from "./TicketParts";
import { TicketRow } from "./TicketRow";
import { useDialogTicketSummary } from "./ticketQueries";
import { ticketErrorMessage } from "./ticketText";

interface TicketListViewProps {
  filter: TicketFilter;
  onFilterChange: (filter: TicketFilter) => void;
  /** 点了一行：进这张工单的对话 */
  onOpenTicket: (ticket: Ticket) => void;
  onCreate: () => void;
  onClose: () => void;
}

/**
 * 「我的工单」：按状态筛选（全部 / 未关闭 / 已回复 / 已关闭），客服回了的有红点；
 * 每页 20 张，「加载更多」。筛选条固定在上面，只滚列表。
 */
export function TicketListView({
  filter,
  onFilterChange,
  onOpenTicket,
  onCreate,
  onClose,
}: TicketListViewProps) {
  const { t } = useTranslation();
  const summary = useDialogTicketSummary();
  const list = useTickets(filter);
  const disabled =
    isTicketsDisabled(list.error) || isTicketsDisabled(summary.error);
  const refresh = () => {
    void list.refetch();
    void summary.refetch();
  };

  return (
    <>
      <TicketsHeader
        icon={LifeBuoy}
        title={t("luchikey.tickets.title")}
        description={t("luchikey.tickets.subtitle")}
        urgentContact
      />
      {disabled ? (
        <div className="min-h-0 flex-auto overflow-y-auto px-7">
          <TicketsDisabledState />
        </div>
      ) : (
        <>
          <ListToolbar
            filter={filter}
            onFilterChange={onFilterChange}
            summary={summary.data}
            refreshing={list.isRefetching && !list.isFetchingNextPage}
            onRefresh={refresh}
          />
          {/* 窗口矮时只滚列表：标题、筛选和底下的按钮一直看得见 */}
          <div className="min-h-0 flex-auto overflow-y-auto">
            <div className="flex flex-col gap-2 px-7 pb-2 pt-1">
              <ListContent
                list={list}
                filtered={filter !== "all"}
                onOpenTicket={onOpenTicket}
                onShowAll={() => onFilterChange("all")}
              />
            </div>
          </div>
        </>
      )}
      <DialogActions>
        <PillButton variant="muted" onClick={onClose}>
          {t("luchikey.tickets.close")}
        </PillButton>
        {!disabled && (
          <PillButton icon={Plus} onClick={onCreate}>
            {t("luchikey.tickets.newTicket")}
          </PillButton>
        )}
      </DialogActions>
    </>
  );
}

/** 筛选、「未关闭 N / 最多 M 张」、刷新 */
function ListToolbar({
  filter,
  onFilterChange,
  summary,
  refreshing,
  onRefresh,
}: {
  filter: TicketFilter;
  onFilterChange: (filter: TicketFilter) => void;
  summary: TicketSummary | undefined;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const atLimit = summary ? summary.openCount >= summary.maxOpen : false;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-7 pb-2 pt-1">
      <SegmentedSwitch
        ariaLabel={t("luchikey.tickets.filterLabel")}
        options={TICKET_FILTERS.map((value) => ({
          value,
          label: t(`luchikey.tickets.filters.${value}`),
        }))}
        value={filter}
        onChange={onFilterChange}
      />
      <div className="ms-auto flex min-w-0 items-center gap-2">
        {summary && (
          <span
            className={cn(
              "min-w-0 text-[12px] leading-4",
              atLimit
                ? "font-semibold text-[var(--lk-status-warn-fg)]"
                : "text-[var(--lk-ink-3)]",
            )}
          >
            {t("luchikey.tickets.list.summary", {
              open: summary.openCount,
              max: summary.maxOpen,
            })}
            {summary.unreadCount > 0 &&
              ` · ${t("luchikey.tickets.list.unreadCount", {
                n: summary.unreadCount,
              })}`}
          </span>
        )}
        <IconCircleButton
          icon={RotateCw}
          size={32}
          variant="soft"
          aria-label={t("luchikey.tickets.refresh")}
          loading={refreshing}
          onClick={onRefresh}
        />
      </div>
    </div>
  );
}

/** 翻页之间有工单有了新消息会排到前面，同一张可能出现两次：按 id 只留第一次 */
function uniqueTickets(pages: readonly Page<Ticket>[]): Ticket[] {
  const seen = new Set<number>();
  return pages
    .flatMap((page) => page.items)
    .filter((ticket) => {
      if (seen.has(ticket.id)) return false;
      seen.add(ticket.id);
      return true;
    });
}

function ListContent({
  list,
  filtered,
  onOpenTicket,
  onShowAll,
}: {
  list: ReturnType<typeof useTickets>;
  filtered: boolean;
  onOpenTicket: (ticket: Ticket) => void;
  onShowAll: () => void;
}) {
  const { t } = useTranslation();
  const items = uniqueTickets(list.data?.pages ?? []);
  const failure = list.isError
    ? t("luchikey.tickets.list.loadFailed", {
        error: ticketErrorMessage(t, list.error),
      })
    : null;

  // 一张都没拿到就失败了：说失败、给重试，别说「还没有工单」
  if (failure && items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-2 py-2">
        <FormErrorAlert>{failure}</FormErrorAlert>
        <PillButton
          variant="outline"
          size="sm"
          icon={RotateCw}
          loading={list.isFetching}
          onClick={() => void list.refetch()}
        >
          {t("luchikey.tickets.retry")}
        </PillButton>
      </div>
    );
  }
  if (list.isPending) return <RowsSkeleton />;
  if (items.length === 0) {
    return <EmptyState filtered={filtered} onShowAll={onShowAll} />;
  }
  return (
    <>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {items.map((ticket) => (
          <TicketRow key={ticket.id} ticket={ticket} onOpen={onOpenTicket} />
        ))}
      </ul>
      {list.hasNextPage && (
        <PillButton
          variant="link"
          className="self-center"
          loading={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {t("luchikey.tickets.list.more")}
        </PillButton>
      )}
      {/* 已有工单时「加载更多」或刷新失败：照样说出来，免得以为点了没反应 */}
      {failure && <FormErrorAlert>{failure}</FormErrorAlert>}
    </>
  );
}

function EmptyState({
  filtered,
  onShowAll,
}: {
  filtered: boolean;
  onShowAll: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center">
      <RoundBadge icon={Inbox} tone="slate" size={44} />
      <p className="m-0 text-[14px] font-bold leading-5 text-[var(--lk-ink-1)]">
        {filtered
          ? t("luchikey.tickets.list.emptyFiltered")
          : t("luchikey.tickets.list.empty")}
      </p>
      {filtered ? (
        <PillButton variant="link" size="sm" onClick={onShowAll}>
          {t("luchikey.tickets.list.showAll")}
        </PillButton>
      ) : (
        <p className="m-0 max-w-[380px] text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.tickets.list.emptyHint")}
        </p>
      )}
    </div>
  );
}
