import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { StatusPill, type StatusTone } from "@/components/luchikey/kit";
import type {
  SecurityState,
  SecuritySummary,
} from "@/lib/api/relaySecurityRecords";
import { AccountRow, RowNote } from "../parts";
import { actionTone, useSecurityLabels } from "./securityLabels";

/** 会话标识只露前 12 位：够认出是哪个会话，不把整串摆出来 */
const SESSION_KEY_CHARS = 12;

/**
 * 现在受不受限制（药丸）、只限制模型 API 请求的说明、观察模式的说明；下面每一条限制一张小卡：
 * 范围、处理方式、命中次数 / 阈值、原因、解除时间、会话标识。
 * 受限时有一条是「拒绝请求」就用橙色，只是转受限分组用黄色。
 */
export function SecurityStatusCard({ summary }: { summary: SecuritySummary }) {
  const { t } = useTranslation();
  const { restricted, states } = summary;
  const tone: StatusTone = !restricted
    ? "ok"
    : states.some((state) => state.action === "block")
      ? "exhausted"
      : "warn";
  const observing = summary.observeOnly && summary.enabled;

  return (
    <AccountRow
      icon={restricted ? ShieldAlert : ShieldCheck}
      tone={restricted ? "amber" : "green"}
      title={
        <StatusPill tone={tone}>
          {restricted
            ? t("luchikey.securityRecords.restricted")
            : t("luchikey.securityRecords.unrestricted")}
        </StatusPill>
      }
      hint={t("luchikey.securityRecords.loginUnaffected")}
    >
      {(observing || states.length > 0) && (
        <div className="flex flex-col gap-2">
          {observing && (
            <RowNote>{t("luchikey.securityRecords.observeOnly")}</RowNote>
          )}
          {states.length > 0 && (
            <ul
              role="list"
              aria-label={t("luchikey.securityRecords.statesLabel")}
              className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-2 p-0"
            >
              {states.map((state, index) => (
                <SecurityStateCard
                  // 同一个范围下可能有几个会话：位置加上标识才唯一
                  key={`${index}:${state.scope}:${state.subjectKey}`}
                  state={state}
                  threshold={summary.threshold}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </AccountRow>
  );
}

function SecurityStateCard({
  state,
  threshold,
}: {
  state: SecurityState;
  threshold: number;
}) {
  const { t } = useTranslation();
  const labels = useSecurityLabels();
  const until = labels.time(state.until);
  const count =
    threshold > 0
      ? t("luchikey.securityRecords.stateCount", { n: state.count, threshold })
      : t("luchikey.securityRecords.stateCountOnly", { n: state.count });
  const sessionKey =
    state.scope === "session"
      ? state.subjectKey.slice(0, SESSION_KEY_CHARS)
      : "";

  return (
    <li className="lk-shadow-card flex min-w-0 flex-col gap-2 rounded-[18px] bg-[var(--lk-page)] px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 break-words text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
          {labels.scope(state.scope)}
        </span>
        <StatusPill tone={actionTone(state.action)} size="sm">
          {labels.action(state.action)}
        </StatusPill>
        <span className="lk-num ms-auto text-[12.5px] font-semibold leading-5 text-[var(--lk-ink-2)]">
          {count}
        </span>
      </div>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12.5px] leading-[18px]">
        <StateField label={t("luchikey.securityRecords.reason")}>
          {state.reason || labels.noValue}
        </StateField>
        {until && (
          <StateField label={t("luchikey.securityRecords.until")}>
            <span className="lk-num">{until}</span>
          </StateField>
        )}
        {sessionKey && (
          <StateField label={t("luchikey.securityRecords.session")}>
            <span className="font-mono">{sessionKey}</span>
          </StateField>
        )}
      </dl>
    </li>
  );
}

/** 一项：浅灰的名称、原样显示的值（网关给的原因当纯文本，长串随处换行） */
function StateField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <>
      <dt className="text-[var(--lk-ink-3)]">{label}</dt>
      <dd className="m-0 min-w-0 break-words text-[var(--lk-ink-1)]">
        {children}
      </dd>
    </>
  );
}
