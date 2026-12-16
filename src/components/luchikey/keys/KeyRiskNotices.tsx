import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, RotateCw, ShieldAlert } from "lucide-react";
import { IconCircleButton, PillButton } from "@/components/luchikey/kit";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { KeyRiskNotice } from "@/lib/api/relayKeyRisk";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRelayKeys } from "../account/queries";
import { KeyRiskItem } from "./keyRiskItem";
import { isNotFoundError, keyRiskTitle, nextOpenRiskId } from "./keyRiskModel";
import { useOpenKeyRisks } from "./keyRiskQuery";

/** 先显示几条：多的收在「再显示 N 条」后面，免得把 Key 列表挤到下面去（知晓过的排在最后） */
const VISIBLE_LIMIT = 3;

/** 一条提醒的这一代：同一条又被扫到（换了代）也算新的 */
const foldKey = (notice: KeyRiskNotice) => `${notice.id}:${notice.generation}`;

/**
 * 展开还是收起。null：照默认（有待处理的就展开，都知晓过了只留标题）。点过之后记下当时待处理的
 * 那几条：之后来了新的提醒自动展开，不会被收着的旧状态盖住。
 */
type Fold = { expanded: boolean; seen: ReadonlySet<string> } | null;

/** 刚知晓的那一条，和当时待处理的那几条的顺序（焦点挪到排在它后面的那条上） */
interface AcknowledgedFocus {
  id: number;
  order: readonly number[];
}

/**
 * 焦点放到一条提醒上：它有「我已知晓」就放在按钮上，没有（知晓过、正在确认）就放在这一条本身。
 * 这一条没显示出来（收在「再显示 N 条」后面）时返回 false。
 */
function focusNotice(list: HTMLElement | null, id: number): boolean {
  const item = list?.querySelector<HTMLElement>(
    `[data-key-risk-notice="${id}"]`,
  );
  if (!item) return false;
  (
    item.querySelector<HTMLElement>("[data-key-risk-acknowledge]") ?? item
  ).focus();
  return true;
}

interface KeyRiskNoticesProps {
  /** 自己的 Key 列表（找出提醒涉及的 Key，给停用、编辑按钮） */
  keys: readonly RelayApiKey[];
  /** 正在启用 / 停用的那把 Key（它的「停用这把 Key」转圈） */
  togglingId: number | null;
  /** 停用：和 Key 卡「更多操作 › 停用」走同一条路（有工具正在用时先确认） */
  onDisable: (key: RelayApiKey) => void;
  /** 打开这把 Key 的编辑对话框（只允许哪些 IP 在「更多设置」里） */
  onEdit: (key: RelayApiKey) => void;
  /** 外边距等（不显示时整块不占位置） */
  className?: string;
  /**
   * 紧凑：默认只占一行（标题、条数、「查看」），点开才展开，免得把 Key 列表挤到第一屏下面；
   * 有待处理的仍是琥珀色，都知晓过了换成浅灰。新来的提醒也不自己展开。
   */
  compact?: boolean;
}

/**
 * API Key 页顶上的「Key 风险提醒」（琥珀色，可收起）：网关扫到同一把 Key 短时间内从多个 IP 来时
 * 记一条。每条能直接停用、编辑涉及的 Key；「我已知晓」要再确认一次，只停掉提醒邮件，风险不会因此
 * 解除，所以知晓过的照样留在卡里（淡显，排在后面），直到网关那边解除。网关那边没有还没解除的提醒、
 * 或网关没有这项功能时整块不显示。
 */
export function KeyRiskNotices({
  keys,
  togglingId,
  onDisable,
  onEdit,
  className,
  compact = false,
}: KeyRiskNoticesProps) {
  const { t } = useTranslation();
  const { query, pending, open } = useOpenKeyRisks();
  // Key 列表取到了才说得出哪把 Key 已经删了（还没取到时只写名字）；和页面读的是同一份
  const keysLoaded = useRelayKeys().data !== undefined;
  const titleId = useId();
  const bodyId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [fold, setFold] = useState<Fold>(null);
  const [showAll, setShowAll] = useState(false);
  const acknowledgedFocus = useRef<AcknowledgedFocus | null>(null);
  const revealFocus = useRef<number | null>(null);

  // 知晓成功之后的下一次渲染（缓存里那一条已经标上已知晓，handleAcknowledged 的 setFold 保证有这一次）：
  // 原来那个按钮没了，焦点挪到排在它后面、还待处理的那条的「我已知晓」上；后面没有了就放在标题上
  // （标题一直在）。不按数据变没变来等：缓存里早就没有那一条时数据不会变，等下去焦点会在以后哪次
  // 刷新时突然被抢走。
  useLayoutEffect(() => {
    const request = acknowledgedFocus.current;
    if (!request) return;
    acknowledgedFocus.current = null;
    const next = nextOpenRiskId(request.order, request.id, open);
    if (next === undefined || !focusNotice(listRef.current, next)) {
      toggleRef.current?.focus();
    }
  });

  // 「再显示 N 条」点完就没了：焦点放到新露出来的第一条上
  useLayoutEffect(() => {
    const id = revealFocus.current;
    if (id === null || !showAll) return;
    revealFocus.current = null;
    if (!focusNotice(listRef.current, id)) toggleRef.current?.focus();
  }, [showAll]);

  if (pending.length === 0) return null;

  const hasNew = (seen: ReadonlySet<string>) =>
    open.some((notice) => !seen.has(foldKey(notice)));
  const expanded =
    fold === null
      ? !compact && open.length > 0
      : fold.expanded || (!compact && hasNew(fold.seen));
  // 紧凑时都知晓过了就不再用琥珀色抢眼（风险未解除的字样还在）
  const quiet = compact && open.length === 0;
  const toggleExpanded = () =>
    setFold({ expanded: !expanded, seen: new Set(open.map(foldKey)) });
  const shown = showAll ? pending : pending.slice(0, VISIBLE_LIMIT);
  const hiddenCount = pending.length - shown.length;

  const handleAcknowledged = (notice: KeyRiskNotice) => {
    acknowledgedFocus.current = {
      id: notice.id,
      order: open.map((item) => item.id),
    };
    // 知晓了最后一条也不自己收起来：要看得到它变成了「已知晓」
    setFold({ expanded: true, seen: new Set(open.map(foldKey)) });
  };

  const showMore = () => {
    const firstHidden = pending[shown.length];
    revealFocus.current = firstHidden ? firstHidden.id : null;
    setShowAll(true);
  };

  const refresh = async () => {
    const result = await query.refetch();
    // 网关说没有这项功能（404）时整块自己收起，不再提示
    if (result.isError && !isNotFoundError(result.error)) {
      toast.error(
        t("luchikey.keyRisk.refreshFailed", {
          error: relayErrorMessage(t, result.error),
        }),
      );
    }
  };

  return (
    <section
      aria-labelledby={titleId}
      data-testid="lk-key-risks"
      className={cn(
        "rounded-[var(--lk-radius-panel)]",
        quiet ? "bg-[var(--lk-fill)]" : "bg-[var(--lk-status-warn-bg)]",
        compact ? "p-1.5" : "p-2",
        className,
      )}
    >
      <div className="flex items-center gap-1.5">
        <h2 id={titleId} className="m-0 min-w-0 flex-1">
          <button
            ref={toggleRef}
            type="button"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={toggleExpanded}
            className={cn(
              "flex w-full items-center gap-2.5 rounded-[16px] py-1 pe-2 ps-1 text-start font-extrabold leading-5 hover:bg-[var(--lk-window-hover)] motion-safe:transition-colors",
              compact ? "text-[13.5px]" : "text-[14px]",
              quiet
                ? "text-[var(--lk-ink-2)]"
                : "text-[var(--lk-status-warn-fg)]",
            )}
          >
            <span
              aria-hidden="true"
              className="lk-shadow-card flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--lk-page)]"
            >
              <ShieldAlert className="lk-icon h-[17px] w-[17px]" />
            </span>
            <span className="min-w-0 flex-1 truncate">
              {keyRiskTitle(t, open.length, pending.length - open.length)}
            </span>
            {compact && (
              // 只是看得见的提示：按钮的名字仍是标题，展开与否由 aria-expanded 读出
              <span
                aria-hidden="true"
                className="shrink-0 text-[12.5px] font-bold text-[var(--lk-link)]"
              >
                {expanded
                  ? t("luchikey.keyRisk.collapse")
                  : t("luchikey.keyRisk.view")}
              </span>
            )}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "lk-icon h-4 w-4 shrink-0 motion-safe:transition-transform",
                expanded && "rotate-180",
              )}
            />
          </button>
        </h2>
        <IconCircleButton
          aria-label={t("luchikey.keyRisk.refresh")}
          icon={RotateCw}
          variant="white"
          size={32}
          loading={query.isFetching}
          onClick={() => void refresh()}
        />
      </div>
      {expanded && (
        <div id={bodyId} className="flex flex-col gap-2 px-1 pb-1 pt-2">
          <p className="m-0 px-1 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
            {t("luchikey.keyRisk.hint")}
          </p>
          <ul ref={listRef} className="m-0 flex list-none flex-col gap-2 p-0">
            {shown.map((notice) => (
              <KeyRiskItem
                key={notice.id}
                notice={notice}
                keys={keys}
                keysLoaded={keysLoaded}
                togglingId={togglingId}
                onDisable={onDisable}
                onEdit={onEdit}
                onAcknowledged={handleAcknowledged}
              />
            ))}
          </ul>
          {hiddenCount > 0 && (
            <PillButton
              variant="link"
              size="sm"
              className="self-center"
              onClick={showMore}
            >
              {t("luchikey.keyRisk.showMore", { count: hiddenCount })}
            </PillButton>
          )}
        </div>
      )}
    </section>
  );
}
