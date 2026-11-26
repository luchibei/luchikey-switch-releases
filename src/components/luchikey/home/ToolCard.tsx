import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Settings, SlidersHorizontal } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  IconCircleButton,
  PillButton,
  SegmentedSwitch,
  ToolMark,
  type SegmentedOption,
} from "@/components/luchikey/kit";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { ChannelStatusOverview } from "../account/statusQueries";
import type { RelayAppId } from "@/config/edition";
import { ToolCardDetails, ToolStatusLine } from "./ToolCardDetails";
import {
  useToolRelayState,
  useToolSwitch,
  type SwitchTarget,
} from "./useToolTile";

/** 44px 白圆里工具图形的边长（照效果图） */
const MARK_GLYPH_SIZE = 24;

interface ToolCardProps {
  appId: RelayAppId;
  /** 登录了才有：用来认出工具正在用的是账号里的哪把 Key */
  accountKeys: RelayApiKey[] | undefined;
  /** 当前服务状态总览（用于识别此工具所用分组是否波动或异常） */
  statusOverview?: ChannelStatusOverview;
  onOpenStatus?: () => void;
  /** 不给时不显示「高级设置」 */
  onOpenToolPage?: (appId: RelayAppId) => void;
  /** 「配置中转站」：还没配置时是藏青主按钮，配置过了是换 Key 的次按钮 */
  onSetUp: (appId: RelayAppId) => void;
  /** 正在用的 Key 有问题时的「去处理」 */
  onFixKey: () => void;
}

/**
 * 首页「我的工具」的一块工具色块（风格 D）：白圆标志 +「配置中转站」、名字 +「高级设置」、
 * 状态行、用的哪把 Key、底部的「中转站 | 官方」大开关。读配置、切换的逻辑在 useToolTile。
 */
export function ToolCard({
  appId,
  accountKeys,
  statusOverview,
  onOpenStatus,
  onOpenToolPage,
  onSetUp,
  onFixKey,
}: ToolCardProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const state = useToolRelayState(appId, accountKeys);
  const { busy, switchTo } = useToolSwitch(appId, state, onSetUp);
  const { isLoading, mode } = state;
  const name = APP_DISPLAY_NAME[appId];
  // 读完配置才知道配没配：读的时候先画成次按钮，免得藏青色一闪而过
  const needsSetUp = !isLoading && !state.configured;
  const primaryGroupId =
    mode === "relay"
      ? (state.accountKey?.groupId ?? state.accountKey?.group?.id ?? null)
      : null;
  const primaryGroupName =
    mode === "relay"
      ? state.accountKey?.group?.name?.trim().toLowerCase()
      : undefined;
  const groupHealth =
    (primaryGroupId !== null
      ? statusOverview?.byGroupId.get(primaryGroupId)
      : undefined) ??
    (primaryGroupName
      ? statusOverview?.byGroupName.get(primaryGroupName)
      : undefined);

  const options: readonly SegmentedOption<SwitchTarget>[] = [
    { value: "relay", label: t("luchikey.tools.relay") },
    { value: "official", label: t("luchikey.tools.official") },
  ];

  return (
    <article
      aria-labelledby={headingId}
      aria-busy={isLoading || undefined}
      data-testid={`lk-tool-card-${appId}`}
      data-mode={mode}
      data-app={appId}
      className="lk-tool-tile flex min-w-0 flex-col p-[18px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToolMark app={appId} glyphSize={MARK_GLYPH_SIZE} />
        <PillButton
          variant={needsSetUp ? "primary" : "outline"}
          size="sm"
          icon={SlidersHorizontal}
          // sm 的字号和内边距 + 36px 的高度（点击区域不小于 36）
          className="h-9"
          onClick={() => onSetUp(appId)}
        >
          {t("luchikey.tools.setUp")}
        </PillButton>
      </div>

      <div className="mt-3.5 flex min-w-0 items-center gap-2">
        <h3
          id={headingId}
          className="m-0 min-w-0 flex-1 truncate text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
        >
          {name}
        </h3>
        {onOpenToolPage && (
          <IconCircleButton
            aria-label={t("luchikey.tools.advanced")}
            icon={Settings}
            variant="ghost"
            // 36px 的按钮不撑高 22px 的标题行
            className="-my-[7px]"
            onClick={() => onOpenToolPage(appId)}
          />
        )}
      </div>

      <ToolStatusLine mode={mode} loading={isLoading} />

      <ToolCardDetails
        mode={mode}
        accountKey={state.accountKey}
        keyNotYours={state.keyNotYours}
        model={state.model}
        groupHealth={groupHealth}
        onOpenStatus={onOpenStatus}
        onFixKey={onFixKey}
      />

      <div className="mt-auto pt-3.5">
        <SegmentedSwitch
          options={options}
          value={mode === "relay" || mode === "official" ? mode : null}
          onChange={(target) => void switchTo(target)}
          ariaLabel={name}
          size="lg"
          fullWidth
          disabled={isLoading || busy !== null}
          busyValue={busy}
          // 三块并排时一块只有 ~200px 宽：按钮左右留窄一点，「✓ 中转站」不被截断
          className="[&>button]:px-1.5"
        />
      </div>
    </article>
  );
}
