import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { formatDateTime } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { GroupCapabilityTags } from "./GroupCapabilityTags";
import {
  queuePolicyText,
  summarizeIpRules,
  type KeyQueuePolicy,
} from "./keyDetailsModel";

interface KeyDetailsProps {
  apiKey: RelayApiKey;
  primaryGroup?: RelayGroup | null;
  queuePolicy?: KeyQueuePolicy;
  queuePolicyLoading?: boolean;
  queuePolicyError?: boolean;
}

export function KeyDetails({
  apiKey,
  primaryGroup,
  queuePolicy,
  queuePolicyLoading,
  queuePolicyError,
}: KeyDetailsProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [open, setOpen] = useState(false);
  const panelId = useId();

  const concurrencyLimit = apiKey.concurrencyLimit ?? 0;
  const allow = summarizeIpRules(apiKey.ipWhitelist);
  const deny = summarizeIpRules(apiKey.ipBlacklist);
  const hasIp = allow.shown.length > 0 || deny.shown.length > 0;

  const lastUsedText = apiKey.lastUsedAt
    ? apiKey.lastUsedIp
      ? `${formatDateTime(apiKey.lastUsedAt, locale)} · ${apiKey.lastUsedIp}`
      : formatDateTime(apiKey.lastUsedAt, locale)
    : t("luchikey.keyTools.neverUsed");

  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline"
      >
        {t("luchikey.keyTools.details.toggle")}
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "h-3.5 w-3.5 motion-safe:transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <dl
          id={panelId}
          data-testid={`lk-key-details-${apiKey.id}`}
          className="m-0 mt-2 grid grid-cols-1 gap-x-4 gap-y-2 rounded-[14px] bg-[var(--lk-fill)] p-3 text-[12px] leading-4 min-[1200px]:grid-cols-2"
        >
          <DetailItem label={t("luchikey.keyTools.details.keyId")}>
            <span className="lk-num font-mono">#{apiKey.id}</span>
          </DetailItem>
          <DetailItem label={t("luchikey.keyTools.details.createdAt")}>
            <span className="lk-num">
              {apiKey.createdAt
                ? formatDateTime(apiKey.createdAt, locale)
                : "—"}
            </span>
          </DetailItem>
          <DetailItem label={t("luchikey.keyTools.details.lastUsed")}>
            <span className="lk-num">{lastUsedText}</span>
          </DetailItem>
          <DetailItem label={t("luchikey.keyTools.details.concurrency")}>
            <span>
              {concurrencyLimit > 0
                ? String(concurrencyLimit)
                : t("luchikey.keyTools.details.concurrencyUnlimited")}
              {" · "}
              {queuePolicyText(t, concurrencyLimit, queuePolicy, {
                loading: queuePolicyLoading,
                error: queuePolicyError,
              })}
            </span>
          </DetailItem>
          <DetailItem label={t("luchikey.keyTools.details.ipRules")}>
            {!hasIp ? (
              <span>{t("luchikey.keyTools.details.ipNone")}</span>
            ) : (
              <span className="flex flex-col gap-0.5 font-mono text-[11.5px]">
                {allow.shown.length > 0 && (
                  <span>
                    {t("luchikey.keyTools.details.ipAllow", {
                      items: allow.shown.join(", "),
                    })}
                    {allow.extra > 0 ? ` +${allow.extra}` : ""}
                  </span>
                )}
                {deny.shown.length > 0 && (
                  <span>
                    {t("luchikey.keyTools.details.ipDeny", {
                      items: deny.shown.join(", "),
                    })}
                    {deny.extra > 0 ? ` +${deny.extra}` : ""}
                  </span>
                )}
              </span>
            )}
          </DetailItem>
          {primaryGroup && (
            <DetailItem label={t("luchikey.keyTools.details.capabilities")}>
              <GroupCapabilityTags group={primaryGroup} />
            </DetailItem>
          )}
        </dl>
      )}
    </div>
  );
}

function DetailItem({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="font-semibold text-[var(--lk-ink-3)]">{label}</dt>
      <dd className="m-0 mt-0.5 break-words text-[var(--lk-ink-1)]">
        {children}
      </dd>
    </div>
  );
}
