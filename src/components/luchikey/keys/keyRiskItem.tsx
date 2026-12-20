import { useId } from "react";
import { useTranslation } from "react-i18next";
import { BellOff, KeyRound, Pencil, PowerOff } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { KeyRiskNotice } from "@/lib/api/relayKeyRisk";
import { cn } from "@/lib/utils";
import { KeyRiskAcknowledge } from "./keyRiskAcknowledge";
import {
  affectedKeys,
  keyRiskAcknowledgedText,
  keyRiskMeta,
  keyRiskRuleText,
  type AffectedKey,
} from "./keyRiskModel";
import { effectiveKeyStatus } from "./keyListModel";
import { keyStatusPillTone, keyStatusText } from "./keyRowModel";

interface KeyActionProps {
  /** 正在启用 / 停用的那把 Key（同时只改一把：别的停用按钮先禁用） */
  togglingId: number | null;
  onDisable: (key: RelayApiKey) => void;
  onEdit: (key: RelayApiKey) => void;
}

interface KeyRiskItemProps extends KeyActionProps {
  notice: KeyRiskNotice;
  /** 自己的 Key 列表 */
  keys: readonly RelayApiKey[];
  /** Key 列表已经取到了：提醒里有、列表里没有的那几把算已删除 */
  keysLoaded: boolean;
  /** 「我已知晓」成功（提醒卡把焦点挪到下一条上） */
  onAcknowledged: (notice: KeyRiskNotice) => void;
}

/**
 * 一条风险提醒（白色小卡）：规则、事件号，最近一次和提醒了几次；涉及的 Key 各带「停用这把 Key」
 * 「编辑…」；最下面是「我已知晓」。知晓过的（风险还没解除）淡显成灰色，小字换成「已知晓 · 时间」，
 * 不再有「我已知晓」，停用、编辑照样能点。网关给的文字都当纯文本显示。
 *
 * 整条能被程序聚焦（`tabIndex={-1}`，不进 Tab 顺序）：「再显示 N 条」之后焦点要落在新露出来的那条上，
 * 它不一定有「我已知晓」。
 */
export function KeyRiskItem({
  notice,
  keys,
  keysLoaded,
  togglingId,
  onDisable,
  onEdit,
  onAcknowledged,
}: KeyRiskItemProps) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const affected = affectedKeys(notice, keys, keysLoaded);
  const { acknowledgedAt } = notice;
  const muted = acknowledgedAt !== null;
  return (
    <li
      data-testid={`lk-key-risk-${notice.id}`}
      // 提醒卡按这个找到这一条（挪焦点用）
      data-key-risk-notice={notice.id}
      aria-labelledby={titleId}
      tabIndex={-1}
      className={cn(
        "flex flex-col gap-2.5 rounded-[18px] px-3.5 py-3",
        muted ? "bg-[var(--lk-fill)]" : "lk-shadow-card bg-[var(--lk-page)]",
      )}
    >
      <div className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h3
            id={titleId}
            className={cn(
              "m-0 min-w-0 break-words text-[13.5px] font-bold leading-5",
              muted ? "text-[var(--lk-ink-2)]" : "text-[var(--lk-ink-1)]",
            )}
          >
            {keyRiskRuleText(t, notice.rule)}
          </h3>
          <span className="lk-num shrink-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.keyRisk.eventId", { id: notice.id })}
          </span>
        </div>
        {acknowledgedAt !== null ? (
          <StatusPill
            tone="off"
            variant="text"
            icon={BellOff}
            className="lk-num self-start text-[12px] leading-4"
          >
            {keyRiskAcknowledgedText(t, acknowledgedAt, i18n.language)}
          </StatusPill>
        ) : (
          <p className="lk-num m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {keyRiskMeta(t, notice, i18n.language)}
          </p>
        )}
      </div>
      {affected.length > 0 ? (
        <ul
          aria-label={t("luchikey.keyRisk.keysLabel")}
          className="m-0 flex list-none flex-col gap-1.5 p-0"
        >
          {affected.map((item) => (
            <AffectedKeyRow
              key={item.id}
              item={item}
              muted={muted}
              togglingId={togglingId}
              onDisable={onDisable}
              onEdit={onEdit}
            />
          ))}
        </ul>
      ) : (
        <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.keyRisk.noKeys")}
        </p>
      )}
      {acknowledgedAt === null && (
        <KeyRiskAcknowledge notice={notice} onAcknowledged={onAcknowledged} />
      )}
    </li>
  );
}

/**
 * 涉及的一把 Key：名字、不是正常状态时的状态；在自己的列表里时带停用（启用着才有）和编辑。
 * 已经删掉的标「已删除」，没有按钮。
 */
function AffectedKeyRow({
  item,
  muted,
  togglingId,
  onDisable,
  onEdit,
}: KeyActionProps & { item: AffectedKey; muted: boolean }) {
  const { t } = useTranslation();
  const name = item.name || t("luchikey.keyRisk.keyById", { id: item.id });
  const { apiKey } = item;
  const effectiveStatus = apiKey
    ? effectiveKeyStatus(apiKey, Date.now())
    : null;
  return (
    <li
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-[14px] py-1.5 pe-1.5 ps-3",
        // 淡显的那条底色是灰的，Key 这一行换成白底才分得出来
        muted ? "bg-[var(--lk-page)]" : "bg-[var(--lk-fill)]",
      )}
    >
      <KeyRound
        aria-hidden="true"
        className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-icon)]"
      />
      <span
        title={name}
        className="min-w-0 flex-[1_1_96px] truncate text-[13px] font-semibold leading-8 text-[var(--lk-ink-1)]"
      >
        {name}
      </span>
      {item.deleted && (
        <StatusPill size="sm" tone="off">
          {t("luchikey.keyRisk.keyDeleted")}
        </StatusPill>
      )}
      {apiKey && effectiveStatus && effectiveStatus !== "active" && (
        <StatusPill size="sm" tone={keyStatusPillTone(effectiveStatus)}>
          {keyStatusText(t, effectiveStatus)}
        </StatusPill>
      )}
      {apiKey && (
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          {effectiveStatus === "active" && (
            <PillButton
              size="sm"
              variant="outline"
              icon={PowerOff}
              loading={togglingId === apiKey.id}
              disabled={togglingId !== null && togglingId !== apiKey.id}
              onClick={() => onDisable(apiKey)}
            >
              {t("luchikey.keyRisk.disableKey")}
            </PillButton>
          )}
          <PillButton
            size="sm"
            variant="outline"
            icon={Pencil}
            onClick={() => onEdit(apiKey)}
          >
            {t("luchikey.keyRisk.editKey")}
          </PillButton>
        </span>
      )}
    </li>
  );
}
