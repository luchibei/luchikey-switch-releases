import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { CircleAlert, Gift } from "lucide-react";
import { Input } from "@/components/ui/input";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import {
  relayAccountApi,
  type RelayRedeemResult,
} from "@/lib/api/relayAccount";
import { toast } from "@/lib/toast";
import { formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { LotteryAfterCredit } from "../lottery/LotteryAfterCredit";
import { LotteryRechargeHint } from "../lottery/LotteryRechargeHint";
import { lotteryQueryKeys } from "../lottery/lotteryQueries";
import { ContactSupportLink } from "../support/contact/ContactSupportLink";
import { codeTail } from "../support/contact/contactChannels";
import {
  subscribeRedeemFocusRequest,
  takeRedeemFocusRequest,
} from "./redeemIntent";

/** 兑换码最多多少个字符 */
const REDEEM_CODE_MAX_LENGTH = 128;
/** 兑换余额后「去抽奖」那一行显示多久 */
const LOTTERY_LINE_MS = 30_000;

/**
 * 兑换码输入框：白色胶囊，放在灰色面板上；悬停描一圈深一点的线，聚焦和出错时的描边、光晕
 * 沿用上游 Input（focus:border-ring、aria-invalid 红描边）。宽度最少 120，和按钮放不下一行时
 * 按钮换到下一行。
 */
const REDEEM_FIELD_CLASS =
  "h-11 min-w-0 flex-[1_1_120px] rounded-full border-[var(--lk-line)] bg-[var(--lk-page)] px-4 text-[14px] text-[var(--lk-ink-1)] placeholder:text-[var(--lk-ink-3)] hover:border-[var(--lk-line-strong)]";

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

/**
 * 原生兑换码（POST /redeem）：成功后弹提示、清空输入、刷新余额；失败的原因写在框下面
 * （登录失效时交给 reportError，界面回到未登录）。兑换余额也算抽奖赠送：之后显示「去抽奖」。
 */
export function RedeemBox() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const errorId = useId();
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  // 失败的原因和当时兑换的码的末 4 位（联系客服时带上；整码不外传）
  const [failure, setFailure] = useState<{
    message: string;
    tail: string;
  } | null>(null);
  const error = failure?.message ?? null;
  const [lotteryLine, showLotteryLine, hideLotteryLine] = useLotteryLine();
  const inputRef = useRef<HTMLInputElement>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 钱包栏的「兑换码」快捷操作：进钱包页时（或已经在钱包页上）把光标放进输入框
  useEffect(() => {
    const focusIfRequested = () => {
      if (takeRedeemFocusRequest()) inputRef.current?.focus();
    };
    focusIfRequested();
    return subscribeRedeemFocusRequest(focusIfRequested);
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed || pending || inFlightRef.current) return;
    inFlightRef.current = true;
    setPending(true);
    setFailure(null);
    const target = captureProfileTarget(queryClient);
    try {
      const result = await relayAccountApi.redeem(trimmed);
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.success(redeemedMessage(t, result, i18n.language));
      if (mountedRef.current) setCode("");
      // 兑换记录里多了这一条；订阅兑换也刷新我的订阅
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.redeemHistory,
      });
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
      await queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
    } catch (err) {
      if (!isSameSessionTarget(queryClient, target)) return;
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
      <form className="flex flex-wrap gap-2" onSubmit={submit}>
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
          onChange={(event) => {
            setCode(event.target.value);
            // 改了兑换码，上一次的错（红框和那句原因）就不再说的是这个码
            if (failure) setFailure(null);
            hideLotteryLine();
          }}
        />
        <PillButton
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
      <LotteryRechargeHint source="redeem" />
    </div>
  );
}
