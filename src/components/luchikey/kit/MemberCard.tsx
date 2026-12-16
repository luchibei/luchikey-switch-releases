import type { MouseEventHandler, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CloudOff } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  CardAlertChip,
  CardChip,
  CardDecor,
  CardLogo,
  MiniMemberCard,
  PeekStack,
  type MemberCardAlert,
} from "./MemberCardParts";
import type { KeyTone } from "./types";

/** 没登录时小卡上余额的位置 */
const NO_BALANCE = "—";

/**
 * pane：钱包栏里的卡（宽度跟着父元素，高 176，后面可以露出 Key 卡边）；
 * large：钱包页的大卡；mini：接入工具页横幅里的小卡组合（纯装饰，不可点、不放 children）。
 */
export type MemberCardVariant = "pane" | "large" | "mini";

interface MemberCardBaseProps {
  /** 默认 pane */
  variant?: MemberCardVariant;
  /** 格式化好的可用余额，如 "$128.50"（没登录时不显示） */
  balance: string;
  /** 余额下面的一行，如「其中签到赠送 $3.50，11 月 30 日到期」 */
  bonus?: string;
  /** 打码的账号，用 `maskEmail(email)` */
  account?: string;
  signedIn: boolean;
  /** 后面露出的 Key 卡边：pane 最多两张（第一张紧贴卡背）；mini 取第一张斜放在后面 */
  peekKeys?: readonly KeyTone[];
  /**
   * 读屏名字。可点时是按钮的名字（不给就读卡上的全部文字，建议给一句完整的话）；
   * 不可点时是这一组的名字（默认「会员卡」）。
   */
  ariaLabel?: string;
  /** 没登录时余额位置的话，默认「登录后显示余额」 */
  signedOutText?: ReactNode;
  /**
   * 数据不是最新的（连不上时显示上次的余额）时，说明是什么时候的数据（如 staleText() 的结果）：
   * 余额旁边画一个「断网」小图标，悬停看得到这句话，读屏跟在名字后面读出。文字不变淡（对比度）。
   */
  stale?: string;
  /** 会员卡底部紧凑指标条（如主订阅额度进度） */
  meter?: ReactNode;
  /**
   * 余额旁边的小提示（如「余额不足」）。可点的卡读屏读按钮名字，提示要写进 ariaLabel 才读得到。
   */
  alert?: MemberCardAlert;
  className?: string;
}

/** 可点（整张卡是一个按钮）时不能再放按钮进去：onClick 和 children 二选一 */
export type MemberCardProps = MemberCardBaseProps &
  (
    | { onClick: MouseEventHandler<HTMLButtonElement>; children?: never }
    | { onClick?: undefined; children?: ReactNode }
  );

/**
 * 会员卡：藏青到蓝的渐变、右上角同心细圆纹样、金色芯片、斜体 LuchiKey。
 * 没登录时余额换成一句提示，children（如登录按钮）放在提示下面。
 */
export function MemberCard(props: MemberCardProps) {
  const { variant = "pane", peekKeys = [], className } = props;
  if (variant === "mini") {
    return (
      <MiniMemberCard
        balance={props.signedIn ? props.balance : NO_BALANCE}
        stale={props.signedIn && Boolean(props.stale)}
        backTone={peekKeys[0]}
        className={className}
      />
    );
  }
  const withPeeks = variant === "pane" && peekKeys.length > 0;
  const card = (
    <CardBody
      large={variant === "large"}
      balance={props.balance}
      bonus={props.bonus}
      account={props.account}
      signedIn={props.signedIn}
      ariaLabel={props.ariaLabel}
      signedOutText={props.signedOutText}
      stale={props.stale}
      meter={props.meter}
      alert={props.alert}
      onClick={props.onClick}
      className={withPeeks ? undefined : className}
    >
      {props.children}
    </CardBody>
  );
  return withPeeks ? (
    <PeekStack tones={peekKeys} className={className}>
      {card}
    </PeekStack>
  ) : (
    card
  );
}

interface CardBodyProps {
  large: boolean;
  balance: string;
  bonus?: string;
  account?: string;
  signedIn: boolean;
  ariaLabel?: string;
  signedOutText?: ReactNode;
  stale?: string;
  meter?: ReactNode;
  alert?: MemberCardAlert;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  children?: ReactNode;
  className?: string;
}

function CardBody({
  large,
  balance,
  bonus,
  account,
  signedIn,
  ariaLabel,
  signedOutText,
  stale,
  meter,
  alert,
  onClick,
  children,
  className,
}: CardBodyProps) {
  const { t } = useTranslation();
  const rootClass = cn(
    "lk-member relative flex w-full flex-col overflow-hidden text-start",
    large
      ? "min-h-[208px] rounded-[24px] px-6 pb-5 pt-[22px]"
      : meter
        ? "min-h-[176px] rounded-[20px] px-[18px] pb-[15px] pt-4"
        : "h-[176px] rounded-[20px] px-[18px] pb-[15px] pt-4",
    className,
  );
  const content = (
    <>
      <CardDecor large={large} />
      <span className="relative flex h-[27px] shrink-0 items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          <CardLogo size={large ? "lg" : "md"} />
          <span className="truncate text-[12px] font-bold tracking-[0.06em] text-[var(--lk-card-ink-label)]">
            {t("luchikey.kit.memberCard")}
          </span>
        </span>
        <CardChip />
      </span>
      {signedIn ? (
        <CardBalance
          large={large}
          balance={balance}
          bonus={bonus}
          stale={stale}
          alert={alert}
        />
      ) : (
        <span
          data-lk-card-signed-out=""
          className={cn(
            "relative mt-4 block shrink-0 font-bold",
            large ? "text-[17px] leading-6" : "text-[15px] leading-[22px]",
          )}
        >
          {signedOutText ?? t("luchikey.kit.signedOutBalance")}
        </span>
      )}
      {children && (
        <span
          data-lk-card-actions=""
          className="relative mt-3 flex shrink-0 flex-wrap items-center gap-2"
        >
          {children}
        </span>
      )}
      {signedIn && meter && (
        <span data-lk-card-meter="" className="relative block shrink-0">
          {meter}
        </span>
      )}
      <span className="relative mt-auto flex shrink-0 items-end justify-between gap-3 pt-2">
        <span
          title={account}
          className="min-w-0 truncate font-mono text-[12px] font-medium leading-4 tracking-[0.03em] text-[var(--lk-card-ink-mono)]"
        >
          {account}
        </span>
        <span className="shrink-0 text-[14px] font-extrabold italic leading-4 tracking-[-0.01em]">
          LuchiKey
        </span>
      </span>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        // 按钮的名字盖过卡上的字：数据旧了的说明要接在名字后面才读得到
        aria-label={stale && ariaLabel ? `${ariaLabel} ${stale}` : ariaLabel}
        className={rootClass}
      >
        {content}
      </button>
    );
  }
  return (
    <div
      role="group"
      aria-label={ariaLabel ?? t("luchikey.kit.memberCard")}
      className={rootClass}
    >
      {content}
    </div>
  );
}

function CardBalance({
  large,
  balance,
  bonus,
  stale,
  alert,
}: {
  large: boolean;
  balance: string;
  bonus?: string;
  stale?: string;
  alert?: MemberCardAlert;
}) {
  const { t } = useTranslation();
  const small = large
    ? "text-[12.5px] leading-[18px]"
    : "text-[11.5px] leading-[15px]";
  return (
    <>
      <span
        data-lk-card-label=""
        title={stale}
        className={cn(
          "relative flex shrink-0 items-center gap-1.5 font-semibold tracking-[0.02em] text-[var(--lk-card-ink-2)]",
          large ? "mt-5" : "mt-3.5",
          small,
        )}
      >
        {t("luchikey.home.balanceLabel")}
        {stale && (
          <>
            <CloudOff
              aria-hidden="true"
              className="lk-icon h-3.5 w-3.5 shrink-0 text-[var(--lk-card-ink)]"
            />
            <span className="sr-only">{stale}</span>
          </>
        )}
        {alert && <CardAlertChip alert={alert} />}
      </span>
      <span
        className={cn(
          "lk-num relative mt-px block shrink-0 truncate font-extrabold tracking-[-0.02em]",
          large ? "text-[40px] leading-[48px]" : "text-[30px] leading-9",
        )}
      >
        {balance}
      </span>
      {bonus && (
        <span
          title={bonus}
          className={cn(
            "relative mt-px block shrink-0 truncate font-medium text-[var(--lk-card-ink-2)]",
            small,
          )}
        >
          {bonus}
        </span>
      )}
    </>
  );
}
