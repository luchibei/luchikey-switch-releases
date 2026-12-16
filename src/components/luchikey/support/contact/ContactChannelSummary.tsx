import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Copy, Headset } from "lucide-react";
import {
  IconCircleButton,
  PillButton,
  RoundBadge,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import type { ContactChannel } from "@/lib/api/relayUsage";
import { useContactSupport } from "./ContactCenter";
import { channelLook } from "./contactChannels";
import { channelName } from "./contactText";

/** 卡片上直接列出的渠道个数（其余的在「查看全部」里） */
const SUMMARY_COUNT = 2;

/**
 * 账号页的「联系客服」卡片（站长配了渠道时）：前两个渠道（推荐的在前）可以直接复制，
 * 「查看全部」打开联系客服对话框（全部渠道、链接、二维码、工单）。
 */
export function ContactChannelSummary({
  channels,
  hours,
}: {
  channels: readonly ContactChannel[];
  hours: string;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const contact = useContactSupport();
  const shown = channels.slice(0, SUMMARY_COUNT);
  const more = channels.length - shown.length;
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-2.5 rounded-[var(--lk-radius-card)] bg-[var(--lk-soft)] p-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <RoundBadge tone="light" size={40} icon={Headset} />
        <div className="min-w-0 flex-[1_1_160px]">
          <h2
            id={titleId}
            className="m-0 text-[14px] font-bold leading-[18px] text-[var(--lk-soft-fg)]"
          >
            {t("luchikey.contact.title")}
          </h2>
          {hours && (
            <p className="m-0 mt-0.5 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
              {t("luchikey.contact.hours", { hours })}
            </p>
          )}
        </div>
        <PillButton
          variant="white"
          size="sm"
          trailingIcon={ChevronRight}
          aria-haspopup="dialog"
          onClick={() => contact.open()}
        >
          {more > 0
            ? t("luchikey.contact.summary.viewAllCount", { n: more })
            : t("luchikey.contact.summary.viewAll")}
        </PillButton>
      </div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {shown.map((channel, index) => (
          <SummaryRow
            key={channel.id || `${channel.type}:${channel.value}:${index}`}
            channel={channel}
          />
        ))}
      </ul>
    </section>
  );
}

/** 卡片上的一行：图标、名字、号码，右边复制（没有号码的只有链接：交给「查看全部」） */
function SummaryRow({ channel }: { channel: ContactChannel }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const look = channelLook(channel.type);
  const name = channelName(t, channel);
  return (
    <li className="flex items-center gap-2.5 rounded-[14px] bg-[var(--lk-raised)] py-1 pe-1 ps-2 lk-shadow-chip">
      <RoundBadge icon={look.icon} tone={look.tone} size={28} />
      <span className="max-w-[45%] shrink-0 truncate text-[12.5px] font-bold leading-[18px] text-[var(--lk-ink-1)]">
        {name}
      </span>
      <span className="lk-num min-w-0 flex-1 select-text truncate text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
        {channel.value}
      </span>
      {channel.value && (
        <IconCircleButton
          icon={copied ? Check : Copy}
          size={32}
          variant="ghost"
          aria-label={t("luchikey.contact.copyValue", { name })}
          onClick={() =>
            void copy(channel.value, {
              successMessage: t("luchikey.contact.valueCopied", { name }),
              errorMessage: t("luchikey.contact.copyFailed"),
            })
          }
        />
      )}
    </li>
  );
}
