import { Fragment, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, LifeBuoy } from "lucide-react";
import {
  IconCircleButton,
  RoundBadge,
  StatusPill,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { settingsApi } from "@/lib/api/settings";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useContactSupport } from "./contact/ContactCenter";
import { ContactSupportLink } from "./contact/ContactSupportLink";
import { splitLinks } from "./linkify";
import { statusLabel, statusTone } from "./ticketText";

/*
 * 工单对话框里几处共用的小部件：顶部标题、状态、分类、「工单暂未开放」、带链接的纯文本。
 */

interface TicketsHeaderProps {
  icon: KitIcon;
  tone?: BadgeTone;
  title: ReactNode;
  description: ReactNode;
  /** 给了就在左边放「返回工单列表」（代替圆形图标） */
  onBack?: () => void;
  /** 「返回」先灰着（工单正在提交：等结果出来再走，免得回到列表又提交一次） */
  backDisabled?: boolean;
  /** 跟在说明后面的小按钮（如复制工单号） */
  descriptionAside?: ReactNode;
  /** 右边（状态、关闭工单） */
  trailing?: ReactNode;
  /** 右边放「急事？联系客服」（站长配了联系方式时）：工单要等，急事直接找客服 */
  urgentContact?: boolean;
}

/**
 * 对话框顶部：和 `DialogHeading` 一样的 44px 圆形图标 + 标题 + 一行说明；进了「提交工单」、
 * 对话之后，图标的位置换成「返回」。
 */
export function TicketsHeader({
  icon,
  tone = "cyan",
  title,
  description,
  onBack,
  backDisabled = false,
  descriptionAside,
  trailing,
  urgentContact = false,
}: TicketsHeaderProps) {
  const { t } = useTranslation();
  const contact = useContactSupport();
  const showContact = urgentContact && contact.hasChannels;
  return (
    <DialogHeader className="flex-row items-center gap-3.5 px-7 pb-2 pt-6">
      {onBack ? (
        <IconCircleButton
          icon={ArrowLeft}
          size={44}
          variant="soft"
          aria-label={t("luchikey.tickets.backToList")}
          disabled={backDisabled}
          onClick={onBack}
        />
      ) : (
        <RoundBadge icon={icon} tone={tone} size={44} />
      )}
      <div className="min-w-0 flex-1">
        <DialogTitle className="line-clamp-2 break-words text-[18px] font-extrabold leading-6 tracking-[-0.01em] text-[var(--lk-ink-1)]">
          {title}
        </DialogTitle>
        <div className="mt-0.5 flex min-w-0 items-center gap-1">
          <DialogDescription className="min-w-0 truncate text-[13px] leading-[18px] text-[var(--lk-ink-3)]">
            {description}
          </DialogDescription>
          {descriptionAside}
        </div>
      </div>
      {(trailing || showContact) && (
        <div className="flex shrink-0 items-center gap-2">
          {showContact && (
            <ContactSupportLink
              fromTickets
              topic={t("luchikey.contact.topics.urgent")}
              label={t("luchikey.contact.urgent")}
            />
          )}
          {trailing}
        </div>
      )}
    </DialogHeader>
  );
}

/** 待处理 / 处理中 / 已回复 / 已关闭 */
export function TicketStatusPill({ status }: { status: string }) {
  const { t } = useTranslation();
  return (
    <StatusPill tone={statusTone(status)} size="sm">
      {statusLabel(t, status)}
    </StatusPill>
  );
}

/** 分类（管理员配的名字，原样显示） */
export function CategoryChip({ name }: { name: string }) {
  return (
    <span className="inline-block max-w-[160px] truncate rounded-full bg-[var(--lk-fill)] px-2 align-middle text-[11.5px] font-semibold leading-[18px] text-[var(--lk-ink-2)]">
      {name}
    </span>
  );
}

/** 网关关了工单（`SUPPORT_TICKET_DISABLED`） */
export function TicketsDisabledState() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-2 py-10 text-center"
    >
      <RoundBadge icon={LifeBuoy} tone="slate" size={44} />
      <p className="m-0 text-[15px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]">
        {t("luchikey.tickets.disabled.title")}
      </p>
      <p className="m-0 max-w-[380px] text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
        {t("luchikey.tickets.disabled.hint")}
      </p>
    </div>
  );
}

/** 列表、对话还没取到时的占位 */
export function RowsSkeleton({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className="flex flex-col gap-2">
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className={cn(
            "h-[62px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse",
            className,
          )}
        />
      ))}
    </div>
  );
}

/**
 * 纯文本（客服、自己写的消息，管理员的提交须知）：只有 http(s) 链接能点，点了用系统浏览器
 * 打开；其余按文字显示，从不当 HTML。外面的元素负责换行（`whitespace-pre-wrap`）。
 */
export function LinkifiedText({ text }: { text: string }) {
  const segments = useMemo(() => splitLinks(text), [text]);
  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === "link" ? (
          <ExternalLinkButton key={index} url={segment.url} />
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}

/** 文字里的链接：显示网址全文（看得到要去哪），用按钮打开，不在应用的窗口里跳转 */
function ExternalLinkButton({ url }: { url: string }) {
  const { t } = useTranslation();
  const open = async () => {
    try {
      await settingsApi.openExternal(url);
    } catch {
      toast.error(t("luchikey.tickets.link.failed"));
    }
  };
  return (
    <button
      type="button"
      title={url}
      aria-label={t("luchikey.tickets.link.open", { url })}
      onClick={() => void open()}
      className="inline break-all rounded-[2px] text-start font-semibold text-[var(--lk-link)] underline decoration-1 underline-offset-2 hover:text-[var(--lk-link-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {url}
    </button>
  );
}
