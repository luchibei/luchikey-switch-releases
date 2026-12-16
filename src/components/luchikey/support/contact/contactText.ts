import type { TFunction } from "i18next";
import { TICKET_BODY_MAX, TICKET_TITLE_MAX } from "@/lib/api/relayTickets";
import type { ContactChannel } from "@/lib/api/relayUsage";
import type { TicketPrefill } from "../ticketDraft";
import {
  channelTypeKey,
  channelsText,
  problemSummary,
} from "./contactChannels";
import type { ContactContext } from "./contactTypes";

/** 渠道在界面上的名字：站长起的名字，没有时用类型名（微信、QQ 群……） */
export function channelName(t: TFunction, channel: ContactChannel): string {
  return (
    channel.label || t(`luchikey.contact.types.${channelTypeKey(channel.type)}`)
  );
}

/** 「复制全部联系方式」里的一行：「微信：abc」；没有号码的只写名字 */
function channelHead(t: TFunction, channel: ContactChannel): string {
  const name = channelName(t, channel);
  return channel.value
    ? t("luchikey.contact.channelLine", { name, value: channel.value })
    : name;
}

/** 全部联系方式（加服务时间）的文字，按界面语言 */
export function allChannelsText(
  t: TFunction,
  channels: readonly ContactChannel[],
  hours: string,
): string {
  return channelsText(
    channels,
    (channel) => channelHead(t, channel),
    hours ? t("luchikey.contact.hours", { hours }) : undefined,
  );
}

const clip = (text: string, max: number) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
};

/**
 * 从联系客服转去提交工单时预先填好的内容：标题是遇到的问题（没有时写「联系客服」），
 * 正文是问题加细节。没有任何上下文时不预填（进工单列表）。
 */
export function ticketPrefillFrom(
  t: TFunction,
  context: ContactContext | null,
): TicketPrefill | undefined {
  const summary = problemSummary(context?.topic, context?.detail);
  if (!summary) return undefined;
  return {
    title: clip(
      context?.topic?.trim() || t("luchikey.contact.title"),
      TICKET_TITLE_MAX,
    ),
    body: clip(summary, TICKET_BODY_MAX),
  };
}
