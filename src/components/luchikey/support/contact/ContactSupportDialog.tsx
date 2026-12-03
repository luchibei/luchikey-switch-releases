import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  Headset,
  LifeBuoy,
  QrCode,
} from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  NARROW_DIALOG_CLASS,
  PillButton,
  RoundBadge,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { ContactChannel } from "@/lib/api/relayUsage";
import { settingsApi } from "@/lib/api/settings";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { useGatewaySettings } from "../../account/queries";
import { ContactSupportCard } from "../../accountPage/ContactSupportCard";
import { safeDocUrl } from "../../EditionAboutSection";
import { useSupportCenter } from "../SupportCenter";
import {
  channelLook,
  channelTypeKey,
  problemSummary,
  safeHttpsUrl,
} from "./contactChannels";
import type { ContactContext } from "./contactTypes";

/**
 * 联系客服：站长配置的渠道（复制号码、打开链接、看二维码）、服务时间；遇到的问题写在顶部，
 * 可以一键复制给客服。没有渠道时退到旧的联系方式文字；另外总有工单和帮助文档两条路。
 */
export function ContactSupportDialog({
  open,
  context,
  onOpenChange,
}: {
  open: boolean;
  context: ContactContext | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const settings = useGatewaySettings(open).data;
  const { signedIn } = useRelayAccount();
  const support = useSupportCenter();
  const channels = settings?.contactChannels ?? [];
  const hours = settings?.contactServiceHours ?? "";
  const summary = problemSummary(context?.topic, context?.detail);
  const docsUrl = safeDocUrl(settings?.docUrl);

  const openUrl = (url: string) => {
    void settingsApi.openExternal(url).catch(() => {
      toast.error(t("luchikey.contact.openFailed", { url }));
    });
  };

  const openTickets = () => {
    onOpenChange(false);
    support.openTickets(
      summary
        ? {
            title: context?.topic?.trim() || t("luchikey.contact.title"),
            body: summary,
          }
        : undefined,
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(NARROW_DIALOG_CLASS, "p-0")}>
        <DialogHeading
          icon={Headset}
          tone="blue"
          title={t("luchikey.contact.title")}
          description={
            hours
              ? t("luchikey.contact.hours", { hours })
              : t("luchikey.contact.subtitle")
          }
        />
        <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto px-7 pt-2">
          {summary && <ProblemBox summary={summary} />}
          {channels.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {channels.map((channel) => (
                <ChannelRow
                  key={channel.id || `${channel.type}:${channel.value}`}
                  channel={channel}
                  onOpenUrl={openUrl}
                />
              ))}
            </ul>
          ) : settings?.contactInfo ? (
            <ContactSupportCard />
          ) : (
            <p className="m-0 rounded-[14px] bg-[var(--lk-soft)] px-3.5 py-3 text-[13px] leading-5 text-[var(--lk-ink-2)]">
              {t("luchikey.contact.noChannels")}
            </p>
          )}
        </div>
        <DialogActions>
          <PillButton
            variant="outline"
            icon={BookOpen}
            onClick={() => openUrl(docsUrl)}
          >
            {t("luchikey.contact.docs")}
          </PillButton>
          {signedIn && support.enabled && (
            <PillButton variant="outline" icon={LifeBuoy} onClick={openTickets}>
              {t("luchikey.contact.ticket")}
            </PillButton>
          )}
          <PillButton onClick={() => onOpenChange(false)}>
            {t("luchikey.contact.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

/** 顶部：遇到的问题（可以复制给客服） */
function ProblemBox({ summary }: { summary: string }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  return (
    <section className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3.5 py-2.5 text-[var(--lk-status-warn-fg)]">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[12px] font-bold leading-[18px]">
          {t("luchikey.contact.problem")}
        </p>
        <p className="m-0 whitespace-pre-wrap break-words text-[12.5px] leading-[18px] [overflow-wrap:anywhere]">
          {summary}
        </p>
      </div>
      <PillButton
        size="sm"
        variant="white"
        icon={copied ? Check : Copy}
        onClick={() =>
          void copy(summary, {
            successMessage: t("luchikey.contact.problemCopied"),
            errorMessage: t("luchikey.contact.copyFailed"),
          })
        }
      >
        {t("luchikey.contact.copy")}
      </PillButton>
    </section>
  );
}

/** 一个联系渠道：名字、号码（可复制）、说明；有链接的可以打开，有二维码的可以展开 */
function ChannelRow({
  channel,
  onOpenUrl,
}: {
  channel: ContactChannel;
  onOpenUrl: (url: string) => void;
}) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const [showQr, setShowQr] = useState(false);
  const look = channelLook(channel.type);
  const url = safeHttpsUrl(channel.url);
  const qrUrl = safeHttpsUrl(channel.qrUrl);
  const name =
    channel.label ||
    t(`luchikey.contact.types.${channelTypeKey(channel.type)}`);
  return (
    <li className="rounded-[16px] bg-[var(--lk-raised)] px-3.5 py-3 lk-shadow-chip">
      <div className="flex items-center gap-3">
        <RoundBadge icon={look.icon} tone={look.tone} size={36} />
        <div className="min-w-0 flex-1">
          <p className="m-0 flex items-center gap-1.5 text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
            <span className="truncate">{name}</span>
            {channel.primary && (
              <span className="shrink-0 rounded-full bg-[var(--lk-soft)] px-1.5 text-[11px] font-bold leading-[18px] text-[var(--lk-soft-fg)]">
                {t("luchikey.contact.primary")}
              </span>
            )}
          </p>
          {channel.value && (
            <p className="lk-num m-0 select-text truncate text-[13px] leading-5 text-[var(--lk-ink-2)]">
              {channel.value}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {channel.value && (
            <PillButton
              size="sm"
              variant="muted"
              icon={copied ? Check : Copy}
              aria-label={t("luchikey.contact.copyValue", { name })}
              onClick={() =>
                void copy(channel.value, {
                  successMessage: t("luchikey.contact.valueCopied", { name }),
                  errorMessage: t("luchikey.contact.copyFailed"),
                })
              }
            >
              {t("luchikey.contact.copy")}
            </PillButton>
          )}
          {url && (
            <PillButton
              size="sm"
              variant="muted"
              icon={ExternalLink}
              aria-label={t("luchikey.contact.openLink", { name })}
              onClick={() => onOpenUrl(url)}
            >
              {t("luchikey.contact.open")}
            </PillButton>
          )}
          {qrUrl && (
            <PillButton
              size="sm"
              variant="muted"
              icon={QrCode}
              aria-expanded={showQr}
              aria-label={t("luchikey.contact.qr", { name })}
              onClick={() => setShowQr((value) => !value)}
            />
          )}
        </div>
      </div>
      {channel.description && (
        <p className="m-0 mt-1.5 ps-[48px] text-[12px] leading-[18px] text-[var(--lk-ink-3)]">
          {channel.description}
        </p>
      )}
      {qrUrl && showQr && (
        <img
          src={qrUrl}
          alt={t("luchikey.contact.qr", { name })}
          referrerPolicy="no-referrer"
          className="mx-auto mt-2 block h-40 w-40 rounded-[12px] bg-white object-contain p-1"
        />
      )}
    </li>
  );
}
