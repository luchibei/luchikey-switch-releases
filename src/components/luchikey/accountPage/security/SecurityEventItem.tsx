import { Fragment, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Copy, RotateCw } from "lucide-react";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import {
  securityRecordsApi,
  type SecurityEvent,
} from "@/lib/api/relaySecurityRecords";
import { copyText } from "@/lib/clipboard";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../../account/queries";
import { RowNote } from "../parts";
import { useSecurityLabels } from "./securityLabels";

/**
 * 一条命中记录：编号 · 时间 · 模型，原因，范围和这是本周期第几次；「查看触发提示词原文」展开时
 * 才去取那一条的详情（原文只有本人和管理员看得到）。网关给的文字都当纯文本显示。
 */
export function SecurityEventItem({ event }: { event: SecurityEvent }) {
  const { t } = useTranslation();
  const labels = useSecurityLabels();
  const [expanded, setExpanded] = useState(false);
  const promptId = useId();
  const time = labels.time(event.createdAt);
  const meta = [`#${event.id}`, time, event.model].filter(
    (part): part is string => Boolean(part),
  );

  return (
    <li
      data-testid={`lk-security-event-${event.id}`}
      className="lk-row flex flex-col gap-1 px-4 py-3"
    >
      <p className="m-0 flex flex-wrap gap-x-1.5 text-[12px] leading-4 text-[var(--lk-ink-3)]">
        {meta.map((part, index) => (
          <Fragment key={index}>
            {index > 0 && <span aria-hidden="true">·</span>}
            <span className="lk-num break-all">{part}</span>
          </Fragment>
        ))}
      </p>
      <p className="m-0 break-words text-[13px] font-semibold leading-5 text-[var(--lk-ink-1)]">
        {t("luchikey.securityRecords.eventReason", {
          reason: event.reason || labels.noValue,
        })}
      </p>
      <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-2)]">
        {labels.scope(event.scope)}
        {event.count > 0 && (
          <>
            <span aria-hidden="true"> · </span>
            {t("luchikey.securityRecords.eventCount", { n: event.count })}
          </>
        )}
      </p>
      <PillButton
        variant="link"
        size="sm"
        className="-ms-3 mt-0.5 self-start"
        trailingIcon={expanded ? ChevronUp : ChevronDown}
        aria-expanded={expanded}
        aria-controls={promptId}
        onClick={() => setExpanded((open) => !open)}
      >
        {expanded
          ? t("luchikey.securityRecords.hidePrompt")
          : t("luchikey.securityRecords.showPrompt")}
      </PillButton>
      {/* 收起时这一块还在（aria-controls 要指得到），只是藏着、里面不取数据 */}
      <div id={promptId} hidden={!expanded} className="pt-1">
        {expanded && <EventPrompt id={event.id} />}
      </div>
    </li>
  );
}

/** 展开后才挂上：这时才取这一条的详情（原文不会变，取过一次就一直用缓存里的） */
function EventPrompt({ id }: { id: number }) {
  const { t } = useTranslation();
  const signedIn = useRelaySignedIn();
  const detail = useQuery({
    queryKey: relayQueryKeys.securityEvent(id),
    queryFn: () => securityRecordsApi.event(id),
    enabled: signedIn,
    staleTime: Infinity,
    retry: retryTransient,
  });

  if (detail.data) {
    const prompt = detail.data.fullPrompt;
    return prompt ? (
      <PromptText text={prompt} />
    ) : (
      <RowNote>{t("luchikey.securityRecords.promptEmpty")}</RowNote>
    );
  }
  if (detail.isError) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <FormErrorAlert>
          {t("luchikey.securityRecords.promptFailed", {
            error: relayErrorMessage(t, detail.error),
          })}
        </FormErrorAlert>
        <PillButton
          variant="outline"
          size="sm"
          icon={RotateCw}
          loading={detail.isFetching}
          onClick={() => void detail.refetch()}
        >
          {t("luchikey.securityRecords.retry")}
        </PillButton>
      </div>
    );
  }
  return (
    <p role="status" className="m-0 text-[12.5px] text-[var(--lk-ink-3)]">
      {t("luchikey.securityRecords.promptLoading")}
    </p>
  );
}

/**
 * 原文：等宽、保留换行、长串随处断开，最多 18rem 高、超出在框里滚动（能用键盘聚焦后滚）。
 * 只当纯文本显示，里面的标签、链接都不起作用。
 */
function PromptText({ text }: { text: string }) {
  const { t } = useTranslation();

  const copy = async () => {
    try {
      await copyText(text);
      toast.success(t("luchikey.securityRecords.promptCopied"));
    } catch {
      toast.error(t("luchikey.securityRecords.copyFailed"));
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-semibold leading-4 text-[var(--lk-ink-3)]">
          {t("luchikey.securityRecords.promptTitle")}
        </span>
        <PillButton
          variant="outline"
          size="sm"
          icon={Copy}
          aria-label={t("luchikey.securityRecords.copyPrompt")}
          onClick={() => void copy()}
        >
          {t("luchikey.securityRecords.copy")}
        </PillButton>
      </div>
      <pre
        tabIndex={0}
        data-testid="lk-security-prompt"
        className="lk-shadow-hairline m-0 max-h-[18rem] overflow-auto whitespace-pre-wrap break-words rounded-[14px] bg-[var(--lk-page)] px-3 py-2.5 font-mono text-[12.5px] leading-[19px] text-[var(--lk-ink-1)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
      >
        {text}
      </pre>
    </div>
  );
}
