import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import type { Page } from "@/lib/api/relayGateway";
import type {
  SecurityEvent,
  SecuritySummary,
} from "@/lib/api/relaySecurityRecords";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  useSecurityEvents,
  useSecuritySummary,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { AccountSection } from "./parts";
import { SecurityEventList } from "./security/SecurityEventList";
import { SecurityStatusCard } from "./security/SecurityStatusCard";

const SECTION_ID = "lk-account-security-records";

type SummaryQuery = ReturnType<typeof useSecuritySummary>;
type EventsQuery = ReturnType<typeof useSecurityEvents>;

/**
 * 安全记录（网页「个人设置」最下面那一块）：现在模型请求受不受限制、每一条限制，以及每一次命中
 * （可以展开看触发审核的提示词原文）。什么都没有时只留一行「暂无安全记录」。
 * 「刷新」把这一组（状态、当前这一页、展开过的原文）全部重取。
 */
export function SecurityRecordsSection() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const summary = useSecuritySummary();
  const events = useSecurityEvents(page);

  const refresh = () =>
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.security,
    });

  return (
    <AccountSection
      id={SECTION_ID}
      title={t("luchikey.securityRecords.title")}
      description={t("luchikey.securityRecords.hint")}
      actions={
        <PillButton
          variant="muted"
          size="sm"
          icon={RotateCw}
          aria-label={t("luchikey.securityRecords.refreshLabel")}
          loading={summary.isFetching || events.isFetching}
          onClick={refresh}
        >
          {t("luchikey.securityRecords.refresh")}
        </PillButton>
      }
    >
      <SecurityRecordsBody
        summary={summary}
        events={events}
        page={page}
        onPage={setPage}
        onRetry={refresh}
      />
    </AccountSection>
  );
}

function SecurityRecordsBody({
  summary,
  events,
  page,
  onPage,
  onRetry,
}: {
  summary: SummaryQuery;
  events: EventsQuery;
  page: number;
  onPage: (page: number) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  // 状态这次没取到（包括刷新失败）就当不知道：上一次的「未受限制」可能已经过时，不能拿来说
  const status = summary.isError ? undefined : summary.data;
  // 命中记录只是历史：刷新失败时留着上一次取到的，旁边说没刷新上
  const records = events.data;
  const failed = summary.isError || events.isError;
  const retrying = summary.isFetching || events.isFetching;

  if (!failed && (!status || !records)) return <Loading />;
  if (!failed && status && records && isClean(status, records)) {
    return <CleanLine />;
  }
  return (
    <>
      {summary.isError ? (
        <LoadFailed
          message={t("luchikey.securityRecords.summaryFailed", {
            error: relayErrorMessage(t, summary.error),
          })}
          retrying={retrying}
          onRetry={onRetry}
        />
      ) : (
        events.isError && (
          <LoadFailed
            message={t("luchikey.securityRecords.eventsFailed", {
              error: relayErrorMessage(t, events.error),
            })}
            retrying={retrying}
            onRetry={onRetry}
          />
        )
      )}
      {status && <SecurityStatusCard summary={status} />}
      {records ? (
        <SecurityEventList
          page={page}
          events={records}
          loadingPage={events.isPlaceholderData}
          onPage={onPage}
        />
      ) : (
        !events.isError && <Loading />
      )}
    </>
  );
}

function Loading() {
  const { t } = useTranslation();
  return (
    <p role="status" className="m-0 text-[13px] text-[var(--lk-ink-3)]">
      {t("luchikey.securityRecords.loading")}
    </p>
  );
}

/** 没受限制、没有限制状态、也没有任何命中 */
function isClean(
  summary: SecuritySummary,
  events: Page<SecurityEvent>,
): boolean {
  return (
    !summary.restricted &&
    summary.states.length === 0 &&
    events.total === 0 &&
    events.items.length === 0
  );
}

/** 干干净净：一行就够 */
function CleanLine() {
  const { t } = useTranslation();
  return (
    <div className="lk-row flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
      <StatusPill tone="ok" size="sm">
        {t("luchikey.securityRecords.unrestricted")}
      </StatusPill>
      <span className="text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
        {t("luchikey.securityRecords.empty")}
      </span>
    </div>
  );
}

function LoadFailed({
  message,
  retrying,
  onRetry,
}: {
  message: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <FormErrorAlert>{message}</FormErrorAlert>
      <PillButton
        variant="outline"
        size="sm"
        icon={RotateCw}
        loading={retrying}
        onClick={onRetry}
      >
        {t("luchikey.securityRecords.retry")}
      </PillButton>
    </div>
  );
}
