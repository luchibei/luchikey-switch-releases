import { useTranslation } from "react-i18next";
import {
  BookOpen,
  Check,
  ClipboardList,
  Headset,
  LifeBuoy,
} from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  NARROW_DIALOG_CLASS,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { ContactChannel } from "@/lib/api/relayUsage";
import { settingsApi } from "@/lib/api/settings";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useOptionalRelayAccount } from "../../account/RelayAccountProvider";
import { useGatewaySettings } from "../../account/queries";
import { useSupportCenter } from "../SupportCenter";
import { ContactChannelRow } from "./ContactChannelRow";
import { ContactProblemBox } from "./ContactProblemBox";
import { LegacyContactCard } from "./LegacyContactCard";
import {
  docsUrlOf,
  isMailtoHref,
  safeHttpsUrl,
  usableChannels,
} from "./contactChannels";
import { allChannelsText, ticketPrefillFrom } from "./contactText";
import type { ContactContext } from "./contactTypes";
import { openChannelLink } from "./openChannelLink";

/**
 * 联系客服：站长配置的渠道（推荐的在前；复制号码、打开链接、看二维码、复制全部）、服务时间；
 * 遇到的问题写在顶部，可以一键复制给客服。没有渠道时退到旧的联系方式文字；另外总有帮助文档，
 * 登录了、开了工单时还能直接提交工单（带上遇到的问题）。没登录也能打开。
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
  const settingsQuery = useGatewaySettings(open);
  const settings = settingsQuery.data;
  const relay = useOptionalRelayAccount();
  const signedIn = relay?.signedIn ?? false;
  const support = useSupportCenter();
  const channels = usableChannels(settings?.contactChannels);
  const hours = settings?.contactServiceHours?.trim() ?? "";
  const legacy = settings?.contactInfo?.trim() ?? "";
  const docsUrl = docsUrlOf(
    settings?.docUrl,
    relay?.status?.effectiveOrigin ?? relay?.status?.host,
  );
  const canTicket = signedIn && support.enabled && !context?.fromTickets;

  // 帮助文档只打开 https；渠道链接放行 https 与 mailto
  const openUrl = (raw: string) => {
    const url = safeHttpsUrl(raw);
    if (!url) {
      toast.error(t("luchikey.contact.unsafeUrl"));
      return;
    }
    void settingsApi.openExternal(url).catch(() => {
      toast.error(t("luchikey.contact.openFailed", { url }));
    });
  };

  const openChannel = (raw: string) => {
    const https = safeHttpsUrl(raw);
    const mailto = !https && isMailtoHref(raw);
    if (!https && !mailto) {
      toast.error(t("luchikey.contact.unsafeUrl"));
      return;
    }
    void openChannelLink(https ?? raw).catch(() => {
      if (mailto) {
        toast.error(
          t("luchikey.contact.mailFailed", {
            address: raw.slice("mailto:".length),
          }),
        );
      } else {
        toast.error(t("luchikey.contact.openFailed", { url: raw }));
      }
    });
  };

  const openTickets = () => {
    onOpenChange(false);
    support.openTickets(ticketPrefillFrom(t, context));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(NARROW_DIALOG_CLASS, "p-0")}
        data-testid="lk-contact-dialog"
      >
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
          <ContactProblemBox topic={context?.topic} detail={context?.detail} />
          {channels.length > 0 ? (
            <ChannelList
              channels={channels}
              hours={hours}
              onOpenUrl={openChannel}
            />
          ) : legacy ? (
            <LegacyContactCard contact={legacy} />
          ) : (
            <NoChannelsState
              loading={settingsQuery.isPending && settingsQuery.isFetching}
              failed={settingsQuery.isError && !settings}
              canTicket={canTicket}
              onRetry={() => void settingsQuery.refetch()}
            />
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
          {canTicket && (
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

/** 渠道列表：上面一行「联系方式 · 复制全部」，下面一个渠道一张小卡 */
function ChannelList({
  channels,
  hours,
  onOpenUrl,
}: {
  channels: readonly ContactChannel[];
  hours: string;
  onOpenUrl: (url: string) => void;
}) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  return (
    <section
      aria-label={t("luchikey.contact.channels")}
      className="flex flex-col gap-2"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 text-[12.5px] font-bold leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.contact.channels")}
        </h3>
        <PillButton
          size="sm"
          variant="link"
          icon={copied ? Check : ClipboardList}
          className="-me-3"
          aria-label={t("luchikey.contact.copyAll")}
          onClick={() =>
            void copy(allChannelsText(t, channels, hours), {
              successMessage: t("luchikey.contact.allCopied"),
              errorMessage: t("luchikey.contact.copyFailed"),
            })
          }
        >
          {t("luchikey.contact.copyAllShort")}
        </PillButton>
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {channels.map((channel, index) => (
          <ContactChannelRow
            key={channel.id || `${channel.type}:${channel.value}:${index}`}
            channel={channel}
            onOpenUrl={onOpenUrl}
          />
        ))}
      </ul>
    </section>
  );
}

/** 没有任何联系方式：还在读、读失败（可以重试），或者站点真的没填（指向工单、文档） */
function NoChannelsState({
  loading,
  failed,
  canTicket,
  onRetry,
}: {
  loading: boolean;
  failed: boolean;
  canTicket: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const box =
    "m-0 rounded-[14px] bg-[var(--lk-soft)] px-3.5 py-3 text-[13px] leading-5 text-[var(--lk-ink-2)]";
  if (loading) {
    return (
      <p role="status" className={box}>
        {t("luchikey.contact.loading")}
      </p>
    );
  }
  if (failed) {
    return (
      <div role="alert" className={cn(box, "flex items-center gap-2")}>
        <span className="min-w-0 flex-1">
          {t("luchikey.contact.loadFailed")}
        </span>
        <PillButton size="sm" variant="white" onClick={onRetry}>
          {t("luchikey.contact.retry")}
        </PillButton>
      </div>
    );
  }
  return (
    <p className={box}>
      {canTicket
        ? t("luchikey.contact.noChannels")
        : t("luchikey.contact.noChannelsDocs")}
    </p>
  );
}
