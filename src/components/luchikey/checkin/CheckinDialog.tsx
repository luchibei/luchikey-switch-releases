import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, Gift, RotateCw } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { checkinApi, type CheckinStatus } from "@/lib/api/relayCheckin";
import { isRelayError } from "@/lib/api/relayAccount";
import { formatUsd } from "@/lib/luchikey/format";
import {
  isSignedOutError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys, useCheckinStatus } from "../account/queries";
import { CheckinInactivityNotice } from "./CheckinInactivityNotice";
import { DEFAULT_INACTIVITY_LIMIT, isInactivityResetError } from "./inactivity";
import {
  CHECKIN_MILESTONES,
  landingIndex,
  restingRotation,
  rewardRange,
  slotAngle,
  spinTo,
  wheelGradient,
  type WheelSlot,
} from "./wheel";

/** 轮盘转多久（和 CSS 的过渡时间一致） */
const SPIN_MS = 2200;
/** 格子上的字离圆心多远（占半径的百分比） */
const LABEL_RADIUS = 34;
/** 网关：签到功能没开 */
const CHECKIN_UNAVAILABLE = "CHECKIN_UNAVAILABLE";
/** 清零的提示多停一会，看得清怎么恢复 */
const RESET_TOAST_MS = 8000;
/** 网关：今天已经签过（比如在别的设备上） */
const CHECKIN_ALREADY_COMPLETED = "CHECKIN_ALREADY_COMPLETED";

function prefersReducedMotion(): boolean {
  return (
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
  );
}

interface CheckinDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * 每日签到（原生，不再打开网页控制台）：轮盘、这次的奖励、本月累计的里程碑、本周记录。
 * 签完马上刷新会员卡上的余额和签到赠送。
 */
export function CheckinDialog({ open, onOpenChange }: CheckinDialogProps) {
  const { t } = useTranslation();
  const [spinning, setSpinning] = useState(false);

  useEffect(() => {
    if (!open) setSpinning(false);
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && spinning) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        className={NARROW_DIALOG_CLASS}
        onEscapeKeyDown={(event) => {
          if (spinning) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (spinning) event.preventDefault();
        }}
      >
        <DialogHeading
          icon={CalendarCheck}
          tone="purple"
          title={t("luchikey.checkin.title")}
          description={t("luchikey.checkin.subtitle")}
        />
        {open && (
          <CheckinBody
            spinning={spinning}
            onSpinningChange={setSpinning}
            onClose={() => {
              if (!spinning) onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CheckinBody({
  spinning,
  onSpinningChange,
  onClose,
}: {
  spinning: boolean;
  onSpinningChange: (spinning: boolean) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const query = useCheckinStatus();
  const status = query.data;
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const waitTimerRef = useRef<number | null>(null);
  const pendingCommitRef = useRef<{
    next: CheckinStatus;
    target: ReturnType<typeof captureProfileTarget>;
  } | null>(null);
  const [wheelDuringSpin, setWheelDuringSpin] = useState<
    readonly WheelSlot[] | null
  >(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (waitTimerRef.current !== null) {
        window.clearTimeout(waitTimerRef.current);
        waitTimerRef.current = null;
      }
      const pending = pendingCommitRef.current;
      pendingCommitRef.current = null;
      if (pending && isSameSessionTarget(queryClient, pending.target)) {
        queryClient.setQueryData<CheckinStatus>(
          relayQueryKeys.checkin,
          pending.next,
        );
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.dashboard,
        });
      }
    };
  }, [queryClient]);

  const waitForAnimation = (ms: number) =>
    ms <= 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          waitTimerRef.current = window.setTimeout(() => {
            waitTimerRef.current = null;
            resolve();
          }, ms);
        });

  // 没转过时停在今天的那一格（签过了的话）：第一帧就画在那里，打开时不会转过去
  const resting = status
    ? restingRotation(
        status.wheel.length,
        landingIndex(status.wheel, status.today?.dailyReward),
      )
    : 0;
  const [spun, setSpun] = useState<number | null>(null);
  const rotation = spun ?? resting;

  const spin = async () => {
    if (!status || status.today || inFlightRef.current) return;
    inFlightRef.current = true;
    const target = captureProfileTarget(queryClient);
    setWheelDuringSpin(status.wheel);
    onSpinningChange(true);
    try {
      const next = await checkinApi.checkIn();
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      const index = landingIndex(next.wheel, next.today?.dailyReward);
      setWheelDuringSpin(next.wheel);
      setSpun((current) =>
        spinTo(current ?? resting, next.wheel.length, index),
      );
      pendingCommitRef.current = { next, target };
      await waitForAnimation(prefersReducedMotion() ? 0 : SPIN_MS);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        pendingCommitRef.current = null;
        return;
      }
      pendingCommitRef.current = null;
      queryClient.setQueryData<CheckinStatus>(relayQueryKeys.checkin, next);
      // 临时余额到账：会员卡上的余额和签到赠送跟着变
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
      toast.success(t("luchikey.checkin.success"));
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (isSignedOutError(error)) {
        reportError(error);
        return;
      }
      // 今天在别处签过了、或者回应丢了：重新取一次状态再说
      const refreshed = await query.refetch();
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      const today = refreshed.data?.today;
      const alreadyDone =
        isRelayError(error) && error.reason === CHECKIN_ALREADY_COMPLETED;
      if (!today && isInactivityResetError(error)) {
        // 连续签到不调用 API 被清零：临时余额没了，会员卡跟着刷新；说清楚原因和怎么恢复
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.dashboard,
        });
        toast.error(
          t("luchikey.checkinAlert.reset", {
            limit:
              refreshed.data?.inactivity?.streakLimit ??
              DEFAULT_INACTIVITY_LIMIT,
          }),
          { duration: RESET_TOAST_MS, closeButton: true },
        );
      } else if (today || alreadyDone) {
        // 签到其实成了：余额照样刷新
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.dashboard,
        });
        if (refreshed.data && today) {
          // 轮盘停到今天那一格
          const { wheel } = refreshed.data;
          setSpun(
            restingRotation(
              wheel.length,
              landingIndex(wheel, today.dailyReward),
            ),
          );
        } else {
          // 网关说签过了、但没取到今天的记录：说一声，免得按了没反应
          toast.info(t("luchikey.checkin.alreadyDone"));
        }
      } else {
        toast.error(
          t("luchikey.checkin.failed", { error: relayErrorMessage(t, error) }),
        );
        // 登录失效时回到登录页（和别处一样）
        reportError(error);
      }
    } finally {
      if (mountedRef.current) {
        inFlightRef.current = false;
        setWheelDuringSpin(null);
        onSpinningChange(false);
      }
    }
  };

  if (!status) {
    const unavailable =
      isRelayError(query.error) && query.error.reason === CHECKIN_UNAVAILABLE;
    return (
      <>
        <div className="px-7 py-3">
          {query.isError ? (
            <FormErrorAlert>
              {unavailable
                ? t("luchikey.checkin.unavailable")
                : t("luchikey.checkin.loadFailed", {
                    error: relayErrorMessage(t, query.error),
                  })}
            </FormErrorAlert>
          ) : (
            <div
              aria-hidden="true"
              className="mx-auto h-[220px] w-[220px] rounded-full bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          )}
        </div>
        <DialogActions>
          {query.isError && !unavailable && (
            <PillButton
              variant="outline"
              icon={RotateCw}
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          )}
          <PillButton variant="muted" onClick={onClose}>
            {t("common.close")}
          </PillButton>
        </DialogActions>
      </>
    );
  }

  const done = Boolean(status.today) && !spinning;
  const activeWheel = wheelDuringSpin ?? status.wheel;
  const range = rewardRange(activeWheel);
  const remaining = Math.max(0, status.nextMilestoneDays - status.totalDays);

  return (
    <>
      {/* 窗口矮时只滚这一块：标题和底下的按钮一直看得见 */}
      <div className="min-h-0 flex-auto overflow-y-auto">
        <CheckinInactivityNotice inactivity={status.inactivity} />
        <div className="flex flex-col items-center px-7 pt-2">
          <Wheel
            slots={activeWheel}
            rotation={rotation}
            spinning={spinning}
            locale={locale}
          />
          <div
            role="status"
            aria-live="polite"
            className="mt-3 flex min-h-[64px] flex-col items-center text-center"
          >
            <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
              {spinning
                ? t("luchikey.checkin.spinning")
                : done
                  ? t("luchikey.checkin.rewardReceived")
                  : t("luchikey.checkin.dailyRange")}
            </p>
            {!spinning && (
              <p className="lk-num m-0 mt-0.5 text-[26px] font-extrabold leading-8 tracking-[-0.01em] text-[var(--lk-ink-1)]">
                {done && status.today
                  ? formatUsd(status.today.dailyReward, locale)
                  : range
                    ? t("luchikey.checkin.rangeValue", {
                        min: formatUsd(range.min, locale),
                        max: formatUsd(range.max, locale),
                      })
                    : null}
              </p>
            )}
            {done && (status.today?.milestoneReward ?? 0) > 0 && (
              <p className="m-0 mt-0.5 text-[12.5px] font-semibold leading-[18px] text-[var(--lk-status-ok-fg)]">
                {t("luchikey.checkin.milestoneReceived", {
                  amount: formatUsd(status.today?.milestoneReward ?? 0, locale),
                })}
              </p>
            )}
          </div>
          {status.temporaryExpiresAt && (
            <p className="m-0 mt-1 text-center text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
              {t("luchikey.checkin.expiresAt", {
                date: formatExpiry(status.temporaryExpiresAt, locale),
              })}
              <br />
              {t("luchikey.checkin.usageHint")}
            </p>
          )}
          <Milestones totalDays={status.totalDays} locale={locale} />
          <p className="m-0 mt-2 text-center text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
            {t("luchikey.checkin.progress", { days: status.totalDays })}
            {remaining > 0 &&
              ` · ${t("luchikey.checkin.nextMilestone", { days: remaining })}`}
          </p>
          <p className="m-0 mt-0.5 text-center text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.checkin.monthlyReset")}
          </p>
          <WeekRecords status={status} locale={locale} />
        </div>
      </div>
      <DialogActions>
        <PillButton variant="muted" disabled={spinning} onClick={onClose}>
          {t("common.close")}
        </PillButton>
        <PillButton
          variant="primary"
          icon={Gift}
          loading={spinning}
          disabled={done}
          onClick={() => void spin()}
        >
          {spinning
            ? t("luchikey.checkin.spinning")
            : done
              ? t("luchikey.checkin.completed")
              : t("luchikey.checkin.action")}
        </PillButton>
      </DialogActions>
    </>
  );
}

function formatExpiry(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** 轮盘：粉彩的扇形、每格写奖励和概率，正上方一个藏青的指针，中间一个礼物 */
function Wheel({
  slots,
  rotation,
  spinning,
  locale,
}: {
  slots: readonly WheelSlot[];
  rotation: number;
  spinning: boolean;
  locale: string;
}) {
  const { t } = useTranslation();
  const angle = slotAngle(slots.length);
  const summary = slots
    .map((slot) => `${formatUsd(slot.reward, locale)} ${slot.weight}%`)
    .join(t("luchikey.home.weekListSeparator"));
  const wheelStyle: CSSProperties = {
    background: wheelGradient(slots.length),
    transform: `rotate(${rotation}deg)`,
  };
  return (
    <div
      role="img"
      aria-label={t("luchikey.checkin.wheelLabel", { slots: summary })}
      aria-busy={spinning || undefined}
      className="relative h-[220px] w-[220px] shrink-0"
    >
      <span
        aria-hidden="true"
        className="absolute left-1/2 top-[-6px] z-[1] h-[22px] w-[18px] -translate-x-1/2 bg-[var(--lk-navy)] [clip-path:polygon(0_0,100%_0,50%_100%)]"
      />
      <div
        aria-hidden="true"
        // 转动的过渡在 kit.css 的 .lk-checkin-wheel 里（2.2 秒，仅旋转中启用，减少动态效果时不转）
        className={cn(
          spinning && "lk-checkin-wheel",
          "h-full w-full rounded-full border-[5px] border-[var(--lk-page)] shadow-[0_8px_24px_-12px_rgba(20,30,60,0.35)]",
        )}
        style={wheelStyle}
      >
        {slots.map((slot, index) => {
          const radians = (index * angle * Math.PI) / 180;
          const deg = (((index * angle + rotation) % 360) + 360) % 360;
          const flip = deg > 90 && deg < 270;
          const labelStyle: CSSProperties = {
            left: `${50 + Math.sin(radians) * LABEL_RADIUS}%`,
            top: `${50 - Math.cos(radians) * LABEL_RADIUS}%`,
            transform: `translate(-50%, -50%) rotate(${index * angle + (flip ? 180 : 0)}deg)`,
          };
          return (
            <span
              // 同一个金额可能出现两次：位置才是唯一的
              key={index}
              className={cn(
                "absolute flex w-[56px] flex-col items-center leading-tight",
                flip && "flex-col-reverse",
              )}
              style={labelStyle}
            >
              <strong className="lk-num text-[13px] font-extrabold text-[var(--lk-ink-1)]">
                {formatUsd(slot.reward, locale)}
              </strong>
              <span className="lk-num text-[10.5px] text-[var(--lk-ink-3)]">
                {slot.weight}%
              </span>
            </span>
          );
        })}
      </div>
      <span
        aria-hidden="true"
        className="absolute inset-[38%] flex items-center justify-center rounded-full bg-[var(--lk-page)] text-[var(--lk-badge-purple-fg)] shadow-[0_1px_6px_rgba(20,30,60,0.18)]"
      >
        <Gift className="lk-icon h-6 w-6" />
      </span>
    </div>
  );
}

/** 本月累计 7 / 15 / 26 天的额外奖励：领过的写「已领取」，没到的写进度 */
function Milestones({
  totalDays,
  locale,
}: {
  totalDays: number;
  locale: string;
}) {
  const { t } = useTranslation();
  return (
    <ul
      aria-label={t("luchikey.checkin.milestonesTitle")}
      className="lk-panel m-0 mt-4 grid w-full list-none grid-cols-3 gap-1.5 p-1.5"
    >
      {CHECKIN_MILESTONES.map((milestone) => {
        const reached = totalDays >= milestone.days;
        return (
          <li
            key={milestone.days}
            className="rounded-[14px] bg-[var(--lk-page)] px-2 py-2 text-center"
          >
            <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
              {t("luchikey.checkin.days", { days: milestone.days })}
            </p>
            <p className="lk-num m-0 mt-0.5 text-[16px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
              {formatUsd(milestone.reward, locale)}
            </p>
            <p
              className={cn(
                "lk-num m-0 mt-0.5 text-[11.5px] font-semibold leading-4",
                reached
                  ? "text-[var(--lk-status-ok-fg)]"
                  : "text-[var(--lk-ink-3)]",
              )}
            >
              {reached
                ? t("luchikey.checkin.claimed")
                : t("luchikey.checkin.milestoneProgress", {
                    done: Math.min(totalDays, milestone.days),
                    days: milestone.days,
                  })}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** 本周的签到记录：日期、拿到多少 */
function WeekRecords({
  status,
  locale,
}: {
  status: CheckinStatus;
  locale: string;
}) {
  const { t } = useTranslation();
  return (
    <section className="mt-4 w-full">
      <h3 className="m-0 text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
        {t("luchikey.checkin.weekHistory")}
      </h3>
      {status.weekRecords.length > 0 ? (
        <ul className="m-0 mt-1.5 flex list-none flex-wrap gap-1.5 p-0">
          {status.weekRecords.map((record) => (
            <li
              key={record.id}
              className="flex items-center gap-1.5 rounded-full bg-[var(--lk-fill)] px-2.5 py-1 text-[12px] leading-4"
            >
              <span className="lk-num text-[var(--lk-ink-3)]">
                {record.signedDate.slice(5).replace("-", "/")}
              </span>
              <span className="lk-num font-bold text-[var(--lk-status-ok-fg)]">
                +{formatUsd(record.totalReward, locale)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 mt-1 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.checkin.emptyHistory")}
        </p>
      )}
    </section>
  );
}
