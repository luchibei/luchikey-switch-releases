import { useTranslation } from "react-i18next";
import {
  PillButton,
  StatusPill,
  type StatusTone,
} from "@/components/luchikey/kit";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { UnifiedChannelHealth } from "@/lib/api/relayStatus";
import type { RelayMode } from "@/lib/luchikey/relay";
import { isKnownKeyStatus, keyStatusTone } from "@/lib/luchikey/keyTools";
import { cn } from "@/lib/utils";

const LINE_CLASS = "m-0 truncate text-[12.5px] leading-[18px]";

interface ModeStatus {
  tone: StatusTone;
  labelKey: string;
}

/** 状态行：现在用的是哪一边。颜色只是辅助，文字总在 */
const MODE_STATUS: Record<RelayMode, ModeStatus> = {
  relay: { tone: "ok", labelKey: "luchikey.tools.relayConfigured" },
  official: { tone: "info", labelKey: "luchikey.tools.official" },
  other: { tone: "off", labelKey: "luchikey.tools.other" },
  none: { tone: "off", labelKey: "luchikey.tools.none" },
};

interface ToolStatusLineProps {
  mode: RelayMode;
  /** 还在读这个工具的配置 */
  loading: boolean;
}

/** 名字下面的状态行；还在读配置时是一条灰色占位（减少动态效果时不闪） */
export function ToolStatusLine({ mode, loading }: ToolStatusLineProps) {
  const { t } = useTranslation();
  const status = MODE_STATUS[mode];
  return (
    <div className="mt-[3px] flex min-h-[18px] min-w-0">
      {loading ? (
        <span
          aria-hidden="true"
          className="h-[18px] w-24 rounded-full bg-[var(--lk-seg-track)] motion-safe:animate-pulse"
        />
      ) : (
        <StatusPill variant="text" tone={status.tone}>
          {t(status.labelKey)}
        </StatusPill>
      )}
    </div>
  );
}

interface ToolCardDetailsProps {
  mode: RelayMode;
  /** 工具正在用的、认出来是账号里的哪把 Key（没登录或认不出时为空） */
  accountKey: RelayApiKey | undefined;
  /** 工具里配的 Key 不是当前账号的 */
  keyNotYours: boolean;
  /** 中转站卡片上的模型（Claude Code 自己挑模型，没有） */
  model: string | undefined;
  /** 当前 Key 主分组在监控里的健康状态（仅异常 / 波动时提示） */
  groupHealth?: UnifiedChannelHealth;
  onOpenStatus?: () => void;
  /** 正在用的 Key 有问题时的「去处理」 */
  onFixKey: () => void;
}

/** 额度用完用橙色（和 Key 页一致），其余状态沿用 Key 页的语气 */
function problemTone(status: string): StatusTone {
  return status === "quota_exhausted" ? "exhausted" : keyStatusTone(status);
}

/** 工具色块里状态行下面的几行小字：用的哪把 Key、模型、Key 有问题时的提示和「去处理」。 */
export function ToolCardDetails({
  mode,
  accountKey,
  keyNotYours,
  model,
  groupHealth,
  onOpenStatus,
  onFixKey,
}: ToolCardDetailsProps) {
  const { t } = useTranslation();
  // Key 和模型只在正在用中转站时显示：切在官方账号时写着中转站的模型，会被当成官方在用的模型
  const keyInUse = mode === "relay" ? accountKey : undefined;
  const modelInUse = mode === "relay" ? model : undefined;
  const problem =
    keyInUse && keyInUse.status !== "active"
      ? isKnownKeyStatus(keyInUse.status)
        ? t(`luchikey.keys.status.${keyInUse.status}`)
        : t("luchikey.keys.status.unknown", { status: keyInUse.status })
      : null;
  const groupIssue =
    mode === "relay" && (groupHealth === "down" || groupHealth === "degraded")
      ? groupHealth
      : null;

  if (!keyInUse && !keyNotYours && !modelInUse && !groupIssue) return null;
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-0.5">
      {groupIssue && (
        <div className="mb-0.5 flex min-w-0 flex-wrap items-center gap-x-1">
          <StatusPill
            tone={groupIssue === "down" ? "exhausted" : "warn"}
            size="sm"
            className="max-w-full"
          >
            {groupIssue === "down"
              ? t("luchikey.status.toolGroupDown")
              : t("luchikey.status.toolGroupDegraded")}
          </StatusPill>
          {onOpenStatus && (
            <PillButton
              variant="link"
              className="-my-1.5 px-2 text-[12px] leading-none"
              onClick={onOpenStatus}
            >
              {t("luchikey.status.viewDetails")}
            </PillButton>
          )}
        </div>
      )}
      {keyInUse && (
        <p
          className={cn(LINE_CLASS, "text-[var(--lk-ink-3)]")}
          // 工具块窄，长名字会被截断：悬停看全名
          title={t("luchikey.tools.keyName", { name: keyInUse.name })}
        >
          {t("luchikey.tools.keyName", { name: keyInUse.name })}
        </p>
      )}
      {keyNotYours && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
          <p
            title={t("luchikey.tools.keyNotYours")}
            className={cn(
              LINE_CLASS,
              "min-w-0 font-semibold text-[var(--lk-status-warn-fg)]",
            )}
          >
            {t("luchikey.tools.keyNotYours")}
          </p>
          <PillButton
            variant="link"
            className="-my-1.5 px-2.5 text-[12.5px] leading-none"
            onClick={onFixKey}
          >
            {t("luchikey.tools.useMine")}
          </PillButton>
        </div>
      )}
      {modelInUse && (
        <p
          className={cn(LINE_CLASS, "text-[var(--lk-ink-3)]")}
          title={t("luchikey.tools.model", { model: modelInUse })}
        >
          {t("luchikey.tools.model", { model: modelInUse })}
        </p>
      )}
      {keyInUse && problem && (
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
          <StatusPill
            tone={problemTone(keyInUse.status)}
            size="sm"
            className="max-w-full"
          >
            {t("luchikey.tools.keyProblem", { status: problem })}
          </StatusPill>
          <PillButton
            variant="link"
            className="-my-1.5 px-2.5 text-[12.5px] leading-none"
            onClick={onFixKey}
          >
            {t("luchikey.tools.fixKey")}
          </PillButton>
        </div>
      )}
    </div>
  );
}
