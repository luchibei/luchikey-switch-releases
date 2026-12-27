import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { TFunction } from "i18next";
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
import {
  relayQueryKeys,
  useCheckinStatus,
  useRelayDashboard,
} from "../account/queries";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { CheckinInactivityNotice } from "./CheckinInactivityNotice";
import { CheckinMilestones } from "./CheckinMilestones";
import { CheckinMonthDetails } from "./CheckinMonthDetails";
import { CheckinWeek } from "./CheckinWeek";
import { formatBeijingExpiry } from "./checkinBoard";
import { DEFAULT_INACTIVITY_LIMIT, isInactivityResetError } from "./inactivity";
import {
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
const BLOCKED_STORAGE_PREFIX = "luchikey:checkin-blocked:";
const blockedMemoryFallback = new Map<string, string>();

function blockedStorageKey(userId: number | null, date: string): string | null {
  if (!userId || !date) return null;
  return `${BLOCKED_STORAGE_PREFIX}${userId}:${date.slice(0, 10)}`;
}

function pruneStaleLocalBlockedKeys(todaySuffix: string): void {
  try {
    const storage = window.localStorage;
    if (!storage) return;
    const staleKeys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (
        k &&
        k.startsWith(BLOCKED_STORAGE_PREFIX) &&
        !k.endsWith(`:${todaySuffix}`)
      ) {
        staleKeys.push(k);
      }
    }
    for (const k of staleKeys) {
      storage.removeItem(k);
    }
  } catch {
    // ignore
  }
}

function readRememberedBlockedReason(
  userId: number | null,
  date: string,
): string | null {
  const key = blockedStorageKey(userId, date);
  if (!key) return null;
  try {
    const raw = window.sessionStorage?.getItem(key);
    if (raw) return raw;
  } catch {
    // ignore
  }
  try {
    const persisted = window.localStorage?.getItem(key);
    if (persisted) return persisted;
  } catch {
    // ignore
  }
  return blockedMemoryFallback.get(key) ?? null;
}

function writeRememberedBlockedReason(
  userId: number | null,
  date: string,
  reason: string | null | undefined,
): void {
  const key = blockedStorageKey(userId, date);
  if (!key) return;
  const stored = reason && reason.trim() ? reason.trim() : "generic";
  blockedMemoryFallback.set(key, stored);
  try {
    window.sessionStorage?.setItem(key, stored);
  } catch {
    // ignore
  }
  try {
    pruneStaleLocalBlockedKeys(date.slice(0, 10));
    window.localStorage?.setItem(key, stored);
  } catch {
    // ignore
  }
}

function clearRememberedBlockedReason(
  userId: number | null,
  date: string,
): void {
  const key = blockedStorageKey(userId, date);
  if (!key) return;
  blockedMemoryFallback.delete(key);
  try {
    window.sessionStorage?.removeItem(key);
  } catch {
    // ignore
  }
  try {
    window.localStorage?.removeItem(key);
  } catch {
    // ignore
  }
}

function rewardBlockedMessage(t: TFunction, reason?: string | null): string {
  if (reason === "device_already_bound") {
    return t("luchikey.checkinPolicy.blockedDevice", {
      defaultValue:
        "当前设备已绑定其他账号领取签到奖励，本次签到已记录天数但未发放临时余额",
    });
  }
  if (reason === "payment_already_bound") {
    return t("luchikey.checkinPolicy.blockedPayment", {
      defaultValue:
        "当前支付账户已绑定其他账号领取签到奖励，本次签到已记录天数但未发放临时余额",
    });
  }
  return t("luchikey.checkinPolicy.blockedGeneric", {
    defaultValue: "本次签到已记录天数，但受设备或账号限制未发放临时余额",
  });
}

function notifyCheckinOutcome(t: TFunction, next: CheckinStatus): void {
  if (next.rewardEligible === false) {
    const warn =
      typeof toast.warning === "function" ? toast.warning : toast.error;
    warn(rewardBlockedMessage(t, next.rewardBlockedReason), {
      duration: RESET_TOAST_MS,
      closeButton: true,
    });
    return;
  }
  const daily = next.today?.dailyReward ?? 0;
  const milestone = next.today?.milestoneReward ?? 0;
  if (next.today && daily === 0 && milestone === 0) {
    toast.success(t("luchikey.checkinBoard.successNoCredit"));
    return;
  }
  toast.success(t("luchikey.checkin.success"));
}

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

function currentBeijingDateString(nowMs = Date.now()): string {
  return new Date(nowMs + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={NARROW_DIALOG_CLASS}>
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
            onClose={() => onOpenChange(false)}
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
  const { reportError, status: accountStatus } = useRelayAccount();
  const userId =
    accountStatus?.user?.id ?? captureProfileTarget(queryClient).userId;
  const payment = usePaymentCenter();
  const query = useCheckinStatus();
  const dashboard = useRelayDashboard();
  const status = query.data;
  const refetchCheckin = query.refetch;
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const staleDateRefetchedRef = useRef<string | null>(null);

  // 打开弹窗时若命中旧缓存且北京日期已晚于 status.currentDate，强制重拉当天签到状态
  useEffect(() => {
    if (query.isFetchedAfterMount || query.isFetching) return;
    const serverDate = status?.currentDate?.slice(0, 10);
    if (!serverDate) return;
    const todayBj = currentBeijingDateString();
    if (
      todayBj > serverDate &&
      staleDateRefetchedRef.current !== `${serverDate}->${todayBj}`
    ) {
      staleDateRefetchedRef.current = `${serverDate}->${todayBj}`;
      void refetchCheckin();
    }
  }, [
    status?.currentDate,
    query.isFetchedAfterMount,
    query.isFetching,
    refetchCheckin,
  ]);
  const waitTimerRef = useRef<number | null>(null);
  const pendingCommitRef = useRef<{
    next: CheckinStatus;
    target: ReturnType<typeof captureProfileTarget>;
    notify: () => void;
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
        pending.notify();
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

  // 没转过时停在今天实际抽中的那一格（被政策截断导致 dailyReward = 0 时仍落到 drawnDailyReward）
  const wheelRewardOf = (record: CheckinStatus["today"]) =>
    record?.drawnDailyReward ?? record?.dailyReward;
  const resting = status
    ? restingRotation(
        status.wheel.length,
        landingIndex(status.wheel, wheelRewardOf(status.today)),
      )
    : 0;
  const [spun, setSpun] = useState<number | null>(null);
  const rotation = spun ?? resting;

  const spin = async () => {
    if (
      !status ||
      status.today ||
      status.inactivity?.locked ||
      inFlightRef.current
    ) {
      return;
    }
    inFlightRef.current = true;
    const target = captureProfileTarget(queryClient);
    setWheelDuringSpin(status.wheel);
    onSpinningChange(true);
    try {
      const next = await checkinApi.checkIn();
      if (!isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (next.rewardEligible === false) {
        writeRememberedBlockedReason(
          userId,
          next.currentDate,
          next.rewardBlockedReason,
        );
      } else if (next.today) {
        clearRememberedBlockedReason(userId, next.currentDate);
      }
      if (!mountedRef.current) {
        // 弹窗已关闭但同账号仍在应用内：静默更新缓存与余额并提示，不碰已卸载组件状态
        queryClient.setQueryData<CheckinStatus>(relayQueryKeys.checkin, next);
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.dashboard,
        });
        notifyCheckinOutcome(t, next);
        return;
      }
      const index = landingIndex(next.wheel, wheelRewardOf(next.today));
      setWheelDuringSpin(next.wheel);
      setSpun((current) =>
        spinTo(current ?? resting, next.wheel.length, index),
      );
      pendingCommitRef.current = {
        next,
        target,
        notify: () => notifyCheckinOutcome(t, next),
      };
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
      notifyCheckinOutcome(t, next);
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (isSignedOutError(error)) {
        reportError(error);
        return;
      }
      if (!mountedRef.current) {
        // 弹窗已关：后台刷新一次签到与余额缓存，不在已卸载组件上写状态
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.checkin,
        });
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.dashboard,
        });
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
        const refreshedPolicy = refreshed.data?.policy;
        const limit =
          refreshed.data?.inactivity?.streakLimit ?? DEFAULT_INACTIVITY_LIMIT;
        const resetMessage =
          refreshedPolicy &&
          refreshedPolicy.recentUsageWindowDays > 0 &&
          refreshedPolicy.recentUsageMinUsd > 0
            ? t("luchikey.checkinBoard.inactivityResetUsage", {
                limit,
                windowDays: refreshedPolicy.recentUsageWindowDays,
                minUsd: formatUsd(refreshedPolicy.recentUsageMinUsd, locale),
              })
            : t("luchikey.checkinAlert.reset", { limit });
        toast.error(resetMessage, {
          duration: RESET_TOAST_MS,
          closeButton: true,
        });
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
              landingIndex(wheel, wheelRewardOf(today)),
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
      inFlightRef.current = false;
      if (mountedRef.current) {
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
  const inactivityLocked = Boolean(status.inactivity?.locked);
  const activeWheel = wheelDuringSpin ?? status.wheel;
  const range = rewardRange(activeWheel);
  const keepResultTempForLockedPrincipal =
    Boolean(status.policy?.hybridEnabled) &&
    typeof status.policy?.qualifyingPrincipalBalance === "number" &&
    status.policy.qualifyingPrincipalBalance <= 0 &&
    (dashboard.data?.activeTemporaryBalance ?? 0) === 0;
  const tempBalance =
    typeof status.temporaryBalance === "number" &&
    (dashboard.dataUpdatedAt <= query.dataUpdatedAt + 11_000 ||
      keepResultTempForLockedPrincipal)
      ? status.temporaryBalance
      : dashboard.data?.activeTemporaryBalance;
  const expiry = status.temporaryExpiresAt
    ? formatBeijingExpiry(status.temporaryExpiresAt, locale)
    : null;
  const todayZeroTotal =
    Boolean(status.today) &&
    (status.today?.dailyReward ?? 0) === 0 &&
    (status.today?.milestoneReward ?? 0) === 0;
  const rememberedBlockedReason =
    status.rewardEligible === undefined && todayZeroTotal
      ? readRememberedBlockedReason(userId, status.currentDate)
      : null;
  const hasExplicitPositivePolicyCap =
    status.policy != null &&
    (status.policy.hybridEnabled
      ? typeof status.policy.hybridRemainingCapUsd === "number" &&
        status.policy.hybridRemainingCapUsd > 0
      : status.policy.enforced && status.policy.remainingLifetimeUsd > 0);
  const inferredPrincipalBlocked =
    status.rewardEligible === undefined &&
    rememberedBlockedReason === null &&
    todayZeroTotal &&
    (status.today?.drawnDailyReward ?? 0) > 0 &&
    hasExplicitPositivePolicyCap;
  const effectiveBlockedReason =
    status.rewardEligible === false
      ? status.rewardBlockedReason
      : (rememberedBlockedReason ??
        (inferredPrincipalBlocked ? "generic" : null));
  const rewardBlocked =
    status.rewardEligible === false ||
    rememberedBlockedReason !== null ||
    inferredPrincipalBlocked;
  const handleRecharge = () => {
    onClose();
    payment.openTopUp();
  };

  return (
    <>
      {/* 窗口矮时只滚这一块：标题和底下的按钮一直看得见 */}
      <div className="min-h-0 flex-auto overflow-y-auto">
        <CheckinInactivityNotice
          inactivity={status.inactivity}
          policy={status.policy}
          locale={locale}
        />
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
                  ? todayZeroTotal
                    ? t("luchikey.checkinBoard.zeroRewardHeading", {
                        defaultValue: "今日已记录签到（未发放额度）",
                      })
                    : t("luchikey.checkin.rewardReceived")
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
            {done && status.today && rewardBlocked && (
              <p
                data-testid="lk-checkin-blocked-note"
                className="m-0 mt-0.5 text-[11.5px] leading-4 text-[var(--lk-status-warn-fg)]"
              >
                {rewardBlockedMessage(t, effectiveBlockedReason)}
              </p>
            )}
            {done &&
              status.today &&
              !rewardBlocked &&
              status.today.drawnDailyReward !== undefined &&
              status.today.drawnDailyReward > status.today.dailyReward && (
                <p className="m-0 mt-0.5 text-[11.5px] leading-4 text-[var(--lk-status-warn-fg)]">
                  {t("luchikey.checkinPolicy.drawnNote", {
                    drawn: formatUsd(status.today.drawnDailyReward, locale),
                    credited: formatUsd(status.today.dailyReward, locale),
                    defaultValue: `本次转盘抽中 ${formatUsd(status.today.drawnDailyReward, locale)}，受额度上限实际发放 ${formatUsd(status.today.dailyReward, locale)}`,
                  })}
                </p>
              )}
            {done && (status.today?.milestoneReward ?? 0) > 0 && (
              <p className="m-0 mt-0.5 text-[12.5px] font-semibold leading-[18px] text-[var(--lk-status-ok-fg)]">
                {t("luchikey.checkin.milestoneReceived", {
                  amount: formatUsd(status.today?.milestoneReward ?? 0, locale),
                })}
              </p>
            )}
            {done &&
              (status.today?.milestoneDays ?? 0) > 0 &&
              (status.today?.milestoneReward ?? 0) <= 0 && (
                <p
                  data-testid="lk-checkin-milestone-capped"
                  className="m-0 mt-0.5 text-[12px] font-semibold leading-[18px] text-[var(--lk-status-warn-fg)]"
                >
                  {t("luchikey.checkinBoard.milestoneCappedToday", {
                    days: status.today?.milestoneDays ?? 0,
                  })}
                </p>
              )}
          </div>
          {(tempBalance !== undefined || expiry) && (
            <div className="mt-2 w-full">
              <div className="lk-panel flex items-start justify-between gap-3 px-3.5 py-2.5">
                {tempBalance !== undefined && (
                  <div className="flex flex-col">
                    <span className="text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                      {t("luchikey.checkinBoard.currentTemp")}
                    </span>
                    <span className="lk-num mt-0.5 text-[15px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
                      {formatUsd(tempBalance, locale)}
                    </span>
                  </div>
                )}
                {expiry && (
                  <div className="ms-auto flex flex-col items-end text-end">
                    <span className="text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                      {t("luchikey.checkinBoard.validUntil")}
                    </span>
                    <span className="lk-num mt-0.5 text-[13px] font-bold leading-4 text-[var(--lk-ink-1)]">
                      {expiry.formatted}
                    </span>
                    {expiry.isBeijing && (
                      <span className="mt-0.5 text-badge leading-3 text-[var(--lk-ink-3)]">
                        {t("luchikey.checkinBoard.beijingTime")}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <p className="m-0 mt-1.5 text-center text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
                {status.policy?.hybridEnabled
                  ? t("luchikey.checkinPolicy.hybridUsageHint", {
                      percent: status.policy.matchPercent,
                      defaultValue: `按量计费请求将按 ${status.policy.matchPercent}% 混合比例同时扣减合格本金与签到临时余额，过期自动清零，不可用于购买订阅。`,
                    })
                  : t("luchikey.checkin.usageHint")}
              </p>
            </div>
          )}
          <CheckinMilestones
            status={status}
            locale={locale}
            tempBalance={tempBalance}
            onRecharge={handleRecharge}
          />
          <CheckinWeek status={status} locale={locale} />
          <CheckinMonthDetails status={status} locale={locale} />
        </div>
      </div>
      <DialogActions>
        <PillButton variant="muted" onClick={onClose}>
          {t("common.close")}
        </PillButton>
        <PillButton
          variant="primary"
          icon={Gift}
          loading={spinning}
          disabled={done || inactivityLocked}
          onClick={() => void spin()}
        >
          {spinning
            ? t("luchikey.checkin.spinning")
            : done
              ? t("luchikey.checkin.completed")
              : inactivityLocked
                ? t("luchikey.checkinBoard.lockedAction")
                : t("luchikey.checkin.action")}
        </PillButton>
      </DialogActions>
    </>
  );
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
