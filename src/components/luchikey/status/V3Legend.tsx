import { useTranslation } from "react-i18next";
import { StatusLegend } from "@/components/luchikey/kit";
import { HelpTip } from "@/components/ui/help-tip";
import type { V3StatusData } from "@/lib/api/relayStatus";
import { formatV3Rate } from "./v3Format";

const P = "luchikey.status.v3";

// 图例项对应状态条的格子（同色、同高低）：「无请求」就是灰色细线那种格子
const LEGEND = [
  { key: "ok", state: "ok" },
  { key: "degraded", state: "degraded" },
  { key: "down", state: "down" },
  { key: "empty", state: "unknown" },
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
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-[var(--lk-ink-3)]">
      <StatusLegend
        ariaLabel={t(`${P}.legendLabel`)}
        items={LEGEND.map((item) => ({
          state: item.state,
          label: t(`${P}.cellStatus.${item.key}`),
        }))}
      />
      <HelpTip title={t(`${P}.rulesTitle`)} side="bottom" align="end">
        {rules}
        {data.idleProbe ? ` ${t(`${P}.idleProbeNote`)}` : ""}
      </HelpTip>
    </div>
  );
}
