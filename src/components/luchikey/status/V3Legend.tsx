import { useTranslation } from "react-i18next";
import { HelpTip } from "@/components/ui/help-tip";
import type { V3StatusData } from "@/lib/api/relayStatus";
import { cn } from "@/lib/utils";
import { formatV3Rate } from "./v3Format";

const P = "luchikey.status.v3";

// 色块和 StatusStrip 的格子同色
const LEGEND = [
  { key: "ok", color: "bg-[var(--lk-status-ok-dot)]" },
  { key: "degraded", color: "bg-[var(--lk-status-warn-dot)]" },
  { key: "down", color: "bg-[var(--lk-status-exhausted-dot)]" },
  { key: "empty", color: "bg-[var(--lk-status-off-dot)] opacity-45" },
] as const;

/** 图例「正常 / 性能下降 / 服务异常 / 无请求」，后接判断规则（阈值取网关配置） */
export function V3Legend({ data }: { data: V3StatusData }) {
  const { t } = useTranslation();
  const rules = t(`${P}.rules`, {
    down: formatV3Rate(data.downErrorRate),
    degraded: formatV3Rate(data.degradedErrorRate),
    ttft: Number((data.degradedTtftMs / 1000).toFixed(2)),
    min: data.minRequests,
  });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--lk-ink-3)]">
      <ul
        aria-label={t(`${P}.legendLabel`)}
        className="m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-1 p-0"
      >
        {LEGEND.map((item) => (
          <li key={item.key} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn("h-2.5 w-2.5 rounded-[2px]", item.color)}
            />
            {t(`${P}.cellStatus.${item.key}`)}
          </li>
        ))}
      </ul>
      <HelpTip title={t(`${P}.rulesTitle`)} side="bottom" align="end">
        {rules}
        {data.idleProbe ? ` ${t(`${P}.idleProbeNote`)}` : ""}
      </HelpTip>
    </div>
  );
}
