import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, ExternalLink, Mail, QrCode } from "lucide-react";
import {
  PillButton,
  RoundBadge,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import type { ContactChannel } from "@/lib/api/relayUsage";
import {
  channelHref,
  channelLook,
  isMailtoHref,
  safeHttpsUrl,
} from "./contactChannels";
import { channelName } from "./contactText";

/**
 * 一个联系渠道：名字（推荐的带标记）、号码（可复制）、说明；有 https 链接的可以打开，
 * 有 https 二维码的可以展开看。别的协议的链接、图片一律不打开、不加载。
 */
export function ContactChannelRow({
  channel,
  onOpenUrl,
}: {
  channel: ContactChannel;
  onOpenUrl: (url: string) => void;
}) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const [showQr, setShowQr] = useState(false);
  const qrId = useId();
  const look = channelLook(channel.type);
  const href = channelHref(channel);
  const isEmail = href ? isMailtoHref(href) : false;
  const qrUrl = safeHttpsUrl(channel.qrUrl);
  const name = channelName(t, channel);
  return (
    <li className="rounded-[16px] bg-[var(--lk-raised)] px-3.5 py-3 lk-shadow-chip">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <RoundBadge icon={look.icon} tone={look.tone} size={36} />
        <div className="min-w-0 flex-[1_1_140px]">
          <p className="m-0 flex items-center gap-1.5 text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
            <span className="truncate">{name}</span>
            {channel.primary && (
              <span className="shrink-0 rounded-full bg-[var(--lk-soft)] px-1.5 text-[11px] font-bold leading-[18px] text-[var(--lk-soft-fg)]">
                {t("luchikey.contact.primary")}
              </span>
            )}
          </p>
          {channel.value && (
            <p className="lk-num m-0 select-text break-all text-[13px] leading-5 text-[var(--lk-ink-2)]">
              {channel.value}
            </p>
          )}
        </div>
        <div className="ms-auto flex shrink-0 items-center gap-1.5">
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
          {href && (
            <PillButton
              size="sm"
              variant="muted"
              icon={isEmail ? Mail : ExternalLink}
              aria-label={t(
                isEmail
                  ? "luchikey.contact.sendEmailTo"
                  : "luchikey.contact.openLink",
                { name },
              )}
              onClick={() => onOpenUrl(href)}
            >
              {t(
                isEmail
                  ? "luchikey.contact.sendEmail"
                  : "luchikey.contact.open",
              )}
            </PillButton>
          )}
          {qrUrl && (
            <PillButton
              size="sm"
              variant={showQr ? "soft" : "muted"}
              icon={QrCode}
              aria-expanded={showQr}
              aria-controls={showQr ? qrId : undefined}
              aria-label={t(
                showQr ? "luchikey.contact.hideQr" : "luchikey.contact.showQr",
                { name },
              )}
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
        <QrImage key={qrUrl} id={qrId} src={qrUrl} name={name} />
      )}
    </li>
  );
}

/** 展开的二维码；图片加载不出来时说一句，不留一个破图标 */
function QrImage({ id, src, name }: { id: string; src: string; name: string }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <p
        id={id}
        role="status"
        className="m-0 mt-2 text-center text-[12px] leading-[18px] text-[var(--lk-ink-3)]"
      >
        {t("luchikey.contact.qrFailed")}
      </p>
    );
  }
  return (
    <img
      id={id}
      src={src}
      alt={t("luchikey.contact.qr", { name })}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="mx-auto mt-2 block h-40 w-40 rounded-[12px] bg-white object-contain p-1"
    />
  );
}
