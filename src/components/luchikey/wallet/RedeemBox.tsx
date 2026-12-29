import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { ArrowUpRight, CircleAlert, Gift, Info } from "lucide-react";
import { Input } from "@/components/ui/input";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import {
  isRelayError,
  relayAccountApi,
  type RelayDashboardStats,
  type RelayRedeemResult,
} from "@/lib/api/relayAccount";
import type { Profile } from "@/lib/api/relayProfile";
import { redeemHistoryApi } from "@/lib/api/relayRedeem";
import { settingsApi } from "@/lib/api/settings";
import { toast } from "@/lib/toast";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { LotteryAfterCredit } from "../lottery/LotteryAfterCredit";
import { lotteryQueryKeys } from "../lottery/lotteryQueries";
import { ContactSupportLink } from "../support/contact/ContactSupportLink";
import { codeTail } from "../support/contact/contactChannels";
import {
  subscribeRedeemCodeRequest,
  subscribeRedeemFocusRequest,
  takeRedeemCodeRequest,
  takeRedeemFocusRequest,
} from "./redeemIntent";
import { extractRedeemCode } from "./redeemCode";
import { RedeemPasteButton } from "./RedeemPasteButton";
import { clearShopVisit, takeShopReturn } from "./shopReturn";
import { ShopReturnHint } from "./ShopReturnHint";

const MEMBERSHIP_RECHARGE_SITE = "https://luchi.cc/";

function isUncertainRedeemError(error: unknown): boolean {
  if (!isRelayError(error) || error.reason) return false;
  if (error.kind === "network" || error.kind === "timeout") return true;
  return (
    error.kind === "server" &&
    (error.status === 502 || error.status === 503 || error.status === 504)
  );
}

/** 兑换码最多多少个字符 */
const REDEEM_CODE_MAX_LENGTH = 128;
/** 兑换余额后「去抽奖」那一行显示多久 */
const LOTTERY_LINE_MS = 30_000;
/** 兑换成功后最多等刷新余额 / 并发多久 */
const REDEEM_REFRESH_WAIT_MS = 2_500;

/**
 * 兑换码输入框：白色胶囊，放在灰色面板上；悬停描一圈深一点的线，聚焦和出错时的描边、光晕
 * 沿用上游 Input（focus:border-ring、aria-invalid 红描边）。宽度最少 120，和按钮放不下一行时
 * 按钮换到下一行。
 */
const REDEEM_FIELD_CLASS =
  "h-11 min-w-0 flex-[1_1_120px] rounded-full border-[color:var(--lk-control-border)] bg-[var(--lk-page)] px-4 text-[14px] text-[var(--lk-ink-1)] placeholder:text-[var(--lk-ink-3)] hover:border-[color:var(--lk-ink-3)]";

/** 兑换成功后的提示：按兑换到的东西（余额、并发、订阅）说清楚到账了什么 */
function redeemedMessage(
  t: TFunction,
  result: RelayRedeemResult,
  locale: string,
): string {
  switch (result.type) {
    case "balance":
      return t("luchikey.wallet.redeemedBalance", {
        amount: formatUsd(result.value, locale),
      });
    case "concurrency":
      return t("luchikey.wallet.redeemedConcurrency", { value: result.value });
    case "subscription":
      return t("luchikey.wallet.redeemedSubscription", {
        group: result.group?.name ?? "",
        days: result.validityDays,
      });
    default:
      return t("luchikey.wallet.redeemedOther");
  }
}

/**
 * 兑换到余额（> 0）后的「去抽奖」一行：再输入或 30 秒后藏起来。返回 [第几次兑换（0 = 不显示）,
 * 显示, 藏起来]；次数当 key 用，每次兑换都重新挂载、重新读次数。
 */
function useLotteryLine() {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (shown === 0) return;
    const timer = window.setTimeout(() => setShown(0), LOTTERY_LINE_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  return [
    shown,
    () => setShown((current) => current + 1),
    () => setShown(0),
  ] as const;
}

function redeemedWithFreshData(
  t: TFunction,
  result: RelayRedeemResult,
  locale: string,
  dashboard: RelayDashboardStats | undefined,
  profile: Profile | undefined,
): string {
  if (result.type === "balance" && dashboard) {
    return t("luchikey.wallet.redeemedBalanceNow", {
      amount: formatUsd(result.value, locale),
      balance: formatUsd(dashboard.availableBalance, locale),
    });
  }
  if (
    result.type === "concurrency" &&
    profile &&
    typeof profile.concurrency === "number"
  ) {
    return t("luchikey.wallet.redeemedConcurrencyNow", {
      value: result.value,
      total: profile.concurrency,
    });
  }
  return redeemedMessage(t, result, locale);
}

/**
 * 原生兑换码（POST /redeem）：成功后弹提示、清空输入、刷新余额；失败的原因写在框下面
 * （登录失效时交给 reportError，界面回到未登录）。兑换余额也算抽奖赠送：之后显示「去抽奖」。
 */
export function RedeemBox() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { signedIn, status, reportError } = useRelayAccount();
  const ownerId = signedIn ? (status?.user?.id ?? null) : null;
  const errorId = useId();
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [shopReturned, setShopReturned] = useState(() =>
    takeShopReturn(Date.now()),
  );
  // 失败的原因和当时兑换的码的末 4 位（联系客服时带上；整码不外传）
  const [failure, setFailure] = useState<{
    message: string;
    tail: string;
  } | null>(null);
  const error = failure?.message ?? null;
  const [lotteryLine, showLotteryLine, hideLotteryLine] = useLotteryLine();
  const inputRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const prevOwnerRef = useRef(ownerId);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevOwnerRef.current !== ownerId) {
      prevOwnerRef.current = ownerId;
      clearShopVisit();
      setShopReturned(false);
      setCode("");
      setFailure(null);
      setInfoNotice(null);
      setPasteNotice(null);
      hideLotteryLine();
    }
  }, [ownerId]);

  useEffect(() => {
    const checkReturn = () => {
      if (takeShopReturn(Date.now())) setShopReturned(true);
    };
    checkReturn();
    window.addEventListener("focus", checkReturn);
    return () => window.removeEventListener("focus", checkReturn);
  }, []);

  // 钱包栏的「兑换码」快捷操作或商店订单「一键兑换」：进钱包页时预填卡密并把光标放进输入框
  useEffect(() => {
    const consume = () => {
      const prefill = takeRedeemCodeRequest();
      if (prefill) {
        setCode(prefill);
        setPasteNotice(null);
        setInfoNotice(null);
        setFailure(null);
        submitRef.current?.focus();
        takeRedeemFocusRequest();
        return;
      }
      if (takeRedeemFocusRequest()) inputRef.current?.focus();
    };
    consume();
    const offFocus = subscribeRedeemFocusRequest(consume);
    const offCode = subscribeRedeemCodeRequest(consume);
    return () => {
      offFocus();
      offCode();
    };
  }, []);

  const applyPastedCode = (nextCode: string) => {
    setCode(nextCode);
    setPasteNotice(null);
    setInfoNotice(null);
    if (failure) setFailure(null);
    hideLotteryLine();
    submitRef.current?.focus();
  };

  const invalidateAllAfterRedeem = () => {
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.profile });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.subscriptions,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.redeemHistory,
    });
    void queryClient.invalidateQueries({
      queryKey: ["luchikey-relay", "billing"],
    });
    void queryClient.invalidateQueries({ queryKey: lotteryQueryKeys.all });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.groups });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.pricing });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.platformQuotas,
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const rawTrimmed = code.trim();
    const trimmed = extractRedeemCode(rawTrimmed) ?? rawTrimmed;
    if (!trimmed || pending || inFlightRef.current) return;
    if (trimmed !== code) setCode(trimmed);
    inFlightRef.current = true;
    setPending(true);
    setFailure(null);
    setInfoNotice(null);
    setPasteNotice(null);
    const target = captureProfileTarget(queryClient);
    try {
      const result = await relayAccountApi.redeem(trimmed);
      if (!isSameSessionTarget(queryClient, target)) return;
      clearShopVisit();
      if (mountedRef.current) {
        setCode("");
        setShopReturned(false);
      }
      // 在失效前记录快照：刷新失败时 invalidateQueries 仍会 resolve，靠时间戳/更新次数防弹旧余额
      const prevDashboardState = queryClient.getQueryState(
        relayQueryKeys.dashboard,
      );
      const prevDashboardUpdatedAt = prevDashboardState?.dataUpdatedAt ?? 0;
      const prevDashboardUpdateCount = prevDashboardState?.dataUpdateCount ?? 0;
      const prevProfileState = queryClient.getQueryState(
        relayQueryKeys.profile,
      );
      const prevProfileUpdatedAt = prevProfileState?.dataUpdatedAt ?? 0;
      const prevProfileUpdateCount = prevProfileState?.dataUpdateCount ?? 0;

      // 兑换记录与账单明细里多了这一条；非并发类也在后台顺手刷新 profile
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.redeemHistory,
      });
      void queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "billing"],
      });
      if (result.type !== "concurrency") {
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.profile,
        });
      }
      if (result.type === "balance" && result.value > 0) {
        // 兑换的余额也计入抽奖赠送：次数、奖池一起刷新
        void queryClient.invalidateQueries({ queryKey: lotteryQueryKeys.all });
        if (mountedRef.current) showLotteryLine();
      }
      if (result.type === "subscription") {
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.subscriptions,
        });
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.groups,
        });
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.pricing,
        });
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.platformQuotas,
        });
      }
      let timedOut = false;
      let timerId: number | undefined;
      const refreshPromise = Promise.all([
        queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard }),
        ...(result.type === "concurrency"
          ? [
              queryClient.invalidateQueries({
                queryKey: relayQueryKeys.profile,
              }),
            ]
          : []),
      ]).catch(() => {
        timedOut = true;
      });
      try {
        await Promise.race([
          refreshPromise,
          new Promise<void>((resolve) => {
            timerId = window.setTimeout(() => {
              timedOut = true;
              resolve();
            }, REDEEM_REFRESH_WAIT_MS);
          }),
        ]);
      } finally {
        if (timerId !== undefined) window.clearTimeout(timerId);
      }
      if (!isSameSessionTarget(queryClient, target)) return;
      const nextDashboardState = queryClient.getQueryState(
        relayQueryKeys.dashboard,
      );
      const dashboardFresh =
        !timedOut &&
        nextDashboardState?.status === "success" &&
        !nextDashboardState.error &&
        (nextDashboardState.dataUpdatedAt > prevDashboardUpdatedAt ||
          nextDashboardState.dataUpdateCount > prevDashboardUpdateCount);
      const nextProfileState = queryClient.getQueryState(
        relayQueryKeys.profile,
      );
      const profileFresh =
        !timedOut &&
        nextProfileState?.status === "success" &&
        !nextProfileState.error &&
        (nextProfileState.dataUpdatedAt > prevProfileUpdatedAt ||
          nextProfileState.dataUpdateCount > prevProfileUpdateCount);
      const message = redeemedWithFreshData(
        t,
        result,
        i18n.language,
        dashboardFresh
          ? queryClient.getQueryData<RelayDashboardStats>(
              relayQueryKeys.dashboard,
            )
          : undefined,
        profileFresh
          ? queryClient.getQueryData<Profile>(relayQueryKeys.profile)
          : undefined,
      );
      toast.success(message);
    } catch (err) {
      if (!isSameSessionTarget(queryClient, target)) return;
      if (
        isRelayError(err) &&
        err.reason === "REDEEM_CODE_ALREADY_REDEEMED_BY_SELF"
      ) {
        clearShopVisit();
        invalidateAllAfterRedeem();
        const usedAt = err.metadata?.used_at?.trim();
        const notice = usedAt
          ? t("luchikey.walletMoney.redeemExtra.alreadyBySelfAt", {
              time: formatDateTime(usedAt, i18n.language),
            })
          : t("luchikey.walletMoney.redeemExtra.alreadyBySelf");
        if (mountedRef.current) {
          setCode("");
          setShopReturned(false);
          setInfoNotice(notice);
        }
        toast.info(notice);
        return;
      }
      if (isUncertainRedeemError(err)) {
        try {
          const history = await redeemHistoryApi.history(1, 20);
          if (!isSameSessionTarget(queryClient, target)) return;
          const matched = history.items.some(
            (item) => item.code.trim().toLowerCase() === trimmed.toLowerCase(),
          );
          if (matched) {
            clearShopVisit();
            invalidateAllAfterRedeem();
            const notice = t(
              "luchikey.walletMoney.redeemExtra.verifiedInHistory",
            );
            if (mountedRef.current) {
              setCode("");
              setShopReturned(false);
              setInfoNotice(notice);
            }
            toast.info(notice);
            return;
          }
        } catch {
          // 回查失败时照常展示原始网络错误
        }
      }
      if (mountedRef.current) {
        setFailure({
          message: relayErrorMessage(t, err),
          tail: codeTail(trimmed),
        });
      }
      reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setPending(false);
    }
  };

  // 外框不用 aria-labelledby 指向标题：标题和输入框的名字都是「兑换码」，按名字找输入框时会撞上
  return (
    <div className="lk-panel flex flex-col gap-3 p-4">
      <h2 className="m-0 flex items-center gap-2.5 text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
        <RoundBadge tone="amber" size={28} icon={Gift} />
        {t("luchikey.wallet.redeemTitle")}
      </h2>
      {shopReturned && (
        <ShopReturnHint
          disabled={pending}
          onPasteCode={applyPastedCode}
          onDenied={() => {
            setPasteNotice(t("luchikey.wallet.pasteDenied"));
            inputRef.current?.focus();
          }}
          onNotCode={() => setPasteNotice(t("luchikey.wallet.pasteNotCode"))}
          onDismiss={() => {
            clearShopVisit();
            setShopReturned(false);
          }}
        />
      )}
      <form className="flex flex-wrap items-center gap-2" onSubmit={submit}>
        <Input
          ref={inputRef}
          aria-label={t("luchikey.wallet.redeemTitle")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          aria-busy={pending || undefined}
          readOnly={pending}
          className={REDEEM_FIELD_CLASS}
          placeholder={t("luchikey.wallet.redeemPlaceholder")}
          value={code}
          maxLength={REDEEM_CODE_MAX_LENGTH}
          onPaste={(event) => {
            const raw = event.clipboardData?.getData("text") ?? "";
            const rawTrimmed = raw.trim();
            if (!rawTrimmed || /^[A-Za-z0-9_-]{4,128}$/.test(rawTrimmed)) {
              return;
            }
            const extracted = extractRedeemCode(raw);
            if (!extracted) return;
            event.preventDefault();
            applyPastedCode(extracted);
          }}
          onChange={(event) => {
            setCode(event.target.value);
            setPasteNotice(null);
            setInfoNotice(null);
            // 改了兑换码，上一次的错（红框和那句原因）就不再说的是这个码
            if (failure) setFailure(null);
            hideLotteryLine();
          }}
        />
        <RedeemPasteButton
          disabled={pending}
          onPasteCode={applyPastedCode}
          onDenied={() => {
            setPasteNotice(t("luchikey.wallet.pasteDenied"));
            inputRef.current?.focus();
          }}
          onNotCode={() => setPasteNotice(t("luchikey.wallet.pasteNotCode"))}
        />
        <PillButton
          ref={submitRef}
          type="submit"
          size="lg"
          loading={pending}
          disabled={!code.trim()}
        >
          {pending
            ? t("luchikey.wallet.redeeming")
            : t("luchikey.wallet.redeemSubmit")}
        </PillButton>
      </form>
      {pasteNotice && (
        <p
          role="status"
          className="m-0 px-1 text-[12px] leading-4 text-[var(--lk-ink-2)]"
        >
          {pasteNotice}
        </p>
      )}
      {infoNotice && (
        <p
          role="status"
          data-testid="lk-redeem-info-notice"
          className="m-0 flex items-start gap-1.5 rounded-[12px] bg-[var(--lk-selected)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-link)]"
        >
          <Info aria-hidden="true" className="lk-icon mt-px h-4 w-4 shrink-0" />
          <span className="min-w-0">{infoNotice}</span>
        </p>
      )}
      <p className="m-0 px-1 text-[12px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.wallet.redeemHint")}
      </p>
      <div
        data-testid="lk-redeem-membership-guard"
        className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--lk-fill)] px-3 py-2 text-[11.5px] leading-4 text-[var(--lk-ink-2)]"
      >
        <span className="min-w-0 flex-1">
          {t("luchikey.walletMoney.redeemExtra.membershipCardWarn")}
        </span>
        <PillButton
          size="sm"
          variant="link"
          icon={ArrowUpRight}
          className="h-auto shrink-0 p-0 text-[11.5px]"
          onClick={() => {
            const url = mapEditionUrlForHost(
              MEMBERSHIP_RECHARGE_SITE,
              (status?.effectiveOrigin ?? status?.host)?.trim() ||
                EDITION.relayBaseUrl,
            );
            void settingsApi.openExternal(url).catch(() => {
              toast.error(t("luchikey.shop.openFailed", { url }));
            });
          }}
        >
          {t("luchikey.walletMoney.redeemExtra.membershipCardLink")}
        </PillButton>
      </div>
      {failure && (
        <div className="flex flex-wrap items-start gap-x-3 gap-y-1 px-1">
          <p
            id={errorId}
            role="alert"
            className="m-0 flex min-w-0 flex-[1_1_180px] items-start gap-1.5 text-[12.5px] font-medium leading-[18px] text-[var(--lk-danger-fg)]"
          >
            <CircleAlert
              aria-hidden="true"
              className="lk-icon mt-px h-4 w-4 shrink-0"
            />
            <span className="min-w-0">{failure.message}</span>
          </p>
          <ContactSupportLink
            topic={t("luchikey.contact.topics.redeem")}
            detail={t("luchikey.contact.redeemDetail", {
              tail: failure.tail,
              error: failure.message,
            })}
          />
        </div>
      )}
      {/* 这一行自己是 role="status"：外面不再包一层，免得读屏念两遍 */}
      {lotteryLine > 0 && (
        <div className="px-1">
          <LotteryAfterCredit key={lotteryLine} variant="redeem" />
        </div>
      )}
    </div>
  );
}
