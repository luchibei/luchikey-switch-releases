import { useTranslation } from "react-i18next";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type { V3IncidentsData } from "@/lib/api/relayStatus";
import { formatDateTime } from "@/lib/luchikey/format";
import { v3ErrorLabel } from "./v3Cells";
import { v3IncidentMinutes } from "./v3Format";

const P = "luchikey.status.v3.incidents";

type Incident = V3IncidentsData["items"][number];

/** 「持续 N 分钟」/「持续 H 小时 M 分钟」；开始时间解析不了时空串 */
function useDurationText(item: Incident, nowMs: number): string {
  const { t } = useTranslation();
  const minutes = v3IncidentMinutes(item.startedAt, item.endedAt, nowMs);
  if (minutes === null) return "";
  if (minutes < 60) return t(`${P}.minutes`, { count: minutes });
  return t(`${P}.hours`, {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60,
  });
}

/** 事件记录一条（网页 IncidentsDialog.vue:13-33）：组件、进行中 / 已恢复、时长、原因、起止时间 */
export function V3IncidentRow({
  item,
  locale,
  nowMs,
  onViewInStrip,
}: {
  item: Incident;
  locale: string;
  nowMs: number;
  /** 给了才显示「在状态条中查看」（开始时间超出 7 天时不给） */
  onViewInStrip?: () => void;
}) {
  const { t } = useTranslation();
  const ongoing = !item.endedAt;
  const duration = useDurationText(item, nowMs);
  return (
    <div className="lk-row rounded-2xl p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 truncate text-[13px] font-bold text-[var(--lk-ink-1)]">
          {item.componentName}
        </span>
        <StatusPill tone={ongoing ? "exhausted" : "ok"}>
          {t(ongoing ? `${P}.ongoing` : `${P}.resolved`)}
        </StatusPill>
        {duration && (
          <span className="lk-num ms-auto text-[12px] text-[var(--lk-ink-2)]">
            {duration}
          </span>
        )}
      </div>
      <div className="mt-1 text-[12px] text-[var(--lk-ink-2)]">
        {v3ErrorLabel(t, item.topError)} ·{" "}
        {t(`${P}.downSlots`, { count: item.downSlots })}
      </div>
      <div className="mt-0.5 flex flex-wrap items-center justify-between gap-2">
        <span className="lk-num text-[11.5px] text-[var(--lk-ink-3)]">
          {t(`${P}.range`, {
            start: formatDateTime(item.startedAt, locale),
            end: item.endedAt
              ? formatDateTime(item.endedAt, locale)
              : t(`${P}.now`),
          })}
        </span>
        {onViewInStrip && (
          <PillButton size="sm" variant="link" onClick={onViewInStrip}>
            {t(`${P}.viewInStrip`)}
          </PillButton>
        )}
      </div>
    </div>
  );
}
