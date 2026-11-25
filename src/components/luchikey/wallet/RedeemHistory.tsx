import { useId } from "react";
import { useTranslation } from "react-i18next";
import {
  CalendarClock,
  CircleDollarSign,
  Copy,
  Gauge,
  Gift,
  RotateCw,
  Ticket,
} from "lucide-react";
import {
  FormErrorAlert,
  IconCircleButton,
  PillButton,
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import type { RedeemRecord } from "@/lib/api/relayRedeem";
import { copyText } from "@/lib/clipboard";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRedeemHistory } from "../account/supportQueries";
import { uniqueById } from "../usage/usageText";
import {
  formatRedeemTime,
  maskRedeemCode,
  redeemKind,
  redeemTypeLabel,
  redeemValue,
  type RedeemKind,
  type RedeemValueTone,
} from "./redeemHistoryText";

const KIND_ICON: Readonly<Record<RedeemKind, KitIcon>> = {
  balance: CircleDollarSign,
  concurrency: Gauge,
  subscription: CalendarClock,
  invitation: Ticket,
  other: Gift,
};

const KIND_TONE: Readonly<Record<RedeemKind, BadgeTone>> = {
  balance: "green",
  concurrency: "blue",
  subscription: "purple",
  invitation: "cyan",
  other: "slate",
};

/** 加绿、减红（管理员扣的），天数不分加减 */
const VALUE_CLASS: Readonly<Record<RedeemValueTone, string>> = {
  gain: "text-[var(--lk-status-ok-fg)]",
  loss: "text-[var(--lk-danger-fg)]",
  neutral: "text-[var(--lk-ink-1)]",
};

/** 还没取到时画几行灰色占位 */
const SKELETON_ROWS = [0, 1, 2];

/**
 * 兑换记录（钱包页）：每条写类型、到账了什么（+$x、并发 +N、订阅 N 天和分组）、兑换时间、
 * 打码的兑换码（「复制」拿完整的）、管理员的备注；每页 20 条，「加载更多」。
 * 兑换码框兑换成功后会让这份列表重新取（见 RedeemBox）。
 */
export function RedeemHistory() {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const history = useRedeemHistory();
  const pages = history.data?.pages ?? [];
  // 分页按偏移量：翻页之间又兑换了一个时，同一条会出现两次，按 id 去掉
  const items = uniqueById(pages.flatMap((page) => page.items));
  const total = pages[0]?.total ?? 0;

  return (
    <section aria-labelledby={headingId}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2
          id={headingId}
          className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
        >
          {t("luchikey.redeemHistory.title")}
        </h2>
        {total > 0 && (
          <span className="lk-num text-[12.5px] text-[var(--lk-ink-3)]">
            {t("luchikey.redeemHistory.total", {
              total: formatCount(total, i18n.language),
            })}
          </span>
        )}
      </div>
      <div className="mt-3 flex flex-col gap-2">
        <HistoryBody history={history} items={items} />
      </div>
    </section>
  );
}

type RedeemHistoryQuery = ReturnType<typeof useRedeemHistory>;

function HistoryBody({
  history,
  items,
}: {
  history: RedeemHistoryQuery;
  items: readonly RedeemRecord[];
}) {
  const { t } = useTranslation();

  // 一条都没有、取又失败了：说失败、给重试，别说「还没有兑换记录」
  if (history.isError && items.length === 0) {
    return <LoadFailed history={history} />;
  }
  if (!history.data) {
    return (
      <div aria-hidden="true" className="flex flex-col gap-2">
        {SKELETON_ROWS.map((index) => (
          <div
            key={index}
            className="h-[58px] rounded-[var(--lk-radius-card)] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <p className="lk-row m-0 px-4 py-5 text-center text-[13px] leading-5 text-[var(--lk-ink-3)]">
        {t("luchikey.redeemHistory.empty")}
      </p>
    );
  }
  return (
    <>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {items.map((record) => (
          <RedeemRow key={record.id} record={record} />
        ))}
      </ul>
      {history.hasNextPage && (
        <PillButton
          variant="link"
          className="self-center"
          loading={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {t("luchikey.redeemHistory.more")}
        </PillButton>
      )}
      {/* 已有记录时「加载更多」或刷新失败：照样说出来，免得以为点了没反应。「加载更多」没取到时
          再点一次「加载更多」就是重试，不另给按钮（「重试」会把已经翻过的几页全部重取） */}
      {history.isError && (
        <LoadFailed
          history={history}
          retryable={!history.isFetchNextPageError}
        />
      )}
    </>
  );
}

/** 没取到：说原因；`retryable` 时给「重试」（整份重新取） */
function LoadFailed({
  history,
  retryable = true,
}: {
  history: RedeemHistoryQuery;
  retryable?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <FormErrorAlert>
        {t("luchikey.redeemHistory.loadFailed", {
          error: relayErrorMessage(t, history.error),
        })}
      </FormErrorAlert>
      {retryable && (
        <PillButton
          variant="outline"
          icon={RotateCw}
          loading={history.isFetching}
          onClick={() => void history.refetch()}
        >
          {t("luchikey.home.retry")}
        </PillButton>
      )}
    </div>
  );
}

function RedeemRow({ record }: { record: RedeemRecord }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const kind = redeemKind(record.type);
  const value = redeemValue(t, record, locale);
  const label = redeemTypeLabel(t, record.type);
  const masked = maskRedeemCode(record.code);
  const usedAt = formatRedeemTime(record.usedAt, locale);

  const copy = async () => {
    try {
      await copyText(record.code);
      toast.success(t("luchikey.redeemHistory.codeCopied"));
    } catch {
      toast.error(t("luchikey.redeemHistory.copyFailed"));
    }
  };

  return (
    <li className="lk-row flex items-center gap-3 py-2.5 pe-2 ps-3">
      <RoundBadge tone={KIND_TONE[kind]} size={36} icon={KIND_ICON[kind]} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
          {record.groupName ? `${label} · ${record.groupName}` : label}
        </span>
        <span className="truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {usedAt && <span className="lk-num">{usedAt}</span>}
          {usedAt && masked && " · "}
          {masked && <span className="font-mono">{masked}</span>}
        </span>
        {/* 管理员写的备注：纯文本照原样显示 */}
        {record.notes && (
          <span className="mt-0.5 whitespace-pre-wrap break-words text-[12px] leading-4 text-[var(--lk-ink-2)]">
            {t("luchikey.redeemHistory.notes", { notes: record.notes })}
          </span>
        )}
      </div>
      {value && (
        <span
          className={cn(
            "lk-num shrink-0 text-[14px] font-extrabold leading-5",
            VALUE_CLASS[value.tone],
          )}
        >
          {value.text}
        </span>
      )}
      {record.code && (
        <IconCircleButton
          size={32}
          variant="ghost"
          icon={Copy}
          aria-label={t("luchikey.redeemHistory.copyCode", { code: masked })}
          onClick={() => void copy()}
        />
      )}
    </li>
  );
}
