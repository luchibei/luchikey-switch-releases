import type { ReactNode } from "react";
import { CloudOff } from "lucide-react";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { cn } from "@/lib/utils";
import type { KeyTone } from "./types";

/** 会员卡后面最多露出两张 Key 卡边 */
const MAX_PEEK_KEYS = 2;
/** 每多一张，往里收 11px、往下错 12px，底边多露 7px（照效果图） */
const PEEK_INSET_STEP = 11;
const PEEK_TOP_STEP = 12;
const PEEK_BOTTOM_STEP = 7;
const PEEK_RADII = [19, 18] as const;

/** 会员卡余额旁边的小提示：warn 琥珀色（余额不足），danger 红色（余额已用完），neutral 中性（新账号待充值） */
export interface MemberCardAlert {
  label: string;
  tone: "warn" | "danger" | "neutral";
}

/** 「可用余额」后面的小胶囊（如「余额不足」）：会员卡面恒为深蓝渐变，使用不随 .dark 变暗的卡面安全 token 保证对比度 */
export function CardAlertChip({ alert }: { alert: MemberCardAlert }) {
  return (
    <span
      data-lk-card-alert={alert.tone}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-1.5 text-badge font-bold leading-4 tracking-normal dark:ring-1 dark:ring-white/20",
        alert.tone === "danger"
          ? "bg-[var(--lk-card-danger-bg)] text-[var(--lk-card-danger-fg)]"
          : alert.tone === "neutral"
            ? "bg-[var(--lk-card-neutral-bg)] text-[var(--lk-card-neutral-fg)]"
            : "bg-[var(--lk-card-warn-bg)] text-[var(--lk-card-warn-fg)]",
      )}
    >
      {alert.label}
    </span>
  );
}

/** 金色芯片（装饰） */
export function CardChip({ small = false }: { small?: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-size={small ? "sm" : undefined}
      className={cn(
        "lk-chip block shrink-0",
        small ? "h-[15px] w-5 rounded-[4px]" : "h-[27px] w-9 rounded-[6px]",
      )}
    />
  );
}

/** 卡上的 LuchiKey 标志图（装饰：卡片名字由旁边的文字给） */
export function CardLogo({ size }: { size: "sm" | "md" | "lg" }) {
  return (
    <img
      src={luchikeyLogo}
      alt=""
      draggable={false}
      className={cn(
        "block shrink-0 shadow-[0_0_0_1px_rgba(255,255,255,0.22)]",
        size === "sm" && "h-[18px] w-[18px] rounded-[5px]",
        size === "md" && "h-6 w-6 rounded-[7px]",
        size === "lg" && "h-7 w-7 rounded-[8px]",
      )}
    />
  );
}

/** 同心细圆纹样 + 斜着的一道反光（会员卡右上角） */
export function CardDecor({ large = false }: { large?: boolean }) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "lk-guilloche pointer-events-none absolute",
          large
            ? "-right-[160px] -top-[160px] h-[320px] w-[320px]"
            : "-right-[130px] -top-[130px] h-[260px] w-[260px]",
        )}
      />
      <span
        aria-hidden="true"
        className="lk-member-sheen pointer-events-none absolute inset-0"
      />
    </>
  );
}

/**
 * 会员卡和它后面露出的 Key 卡边。第一张卡边紧贴在会员卡后面，第二张在更后面；
 * 后面的先画，叠在下面。children 是会员卡本身（要带 relative，才叠在卡边上面）。
 */
export function PeekStack({
  tones,
  children,
  className,
}: {
  tones: readonly KeyTone[];
  children: ReactNode;
  className?: string;
}) {
  const shown = tones.slice(0, MAX_PEEK_KEYS);
  const layers = shown.map((tone, index) => {
    const step = index + 1;
    return (
      <span
        key={`${tone}-${index}`}
        aria-hidden="true"
        data-tone={tone}
        className="lk-peek pointer-events-none absolute"
        style={{
          left: PEEK_INSET_STEP * step,
          right: PEEK_INSET_STEP * step,
          top: PEEK_TOP_STEP * step,
          bottom: PEEK_BOTTOM_STEP * (shown.length - step),
          borderRadius: PEEK_RADII[Math.min(index, PEEK_RADII.length - 1)],
        }}
      />
    );
  });
  return (
    <div
      className={cn("relative w-full", className)}
      style={{ paddingBottom: PEEK_BOTTOM_STEP * shown.length }}
    >
      {[...layers].reverse()}
      {children}
    </div>
  );
}

interface MemberCardMeterProps {
  /** 百分比 0–100 */
  percent: number;
  /** 主说明文字（如「Claude 月度订阅」） */
  label: string;
  /** 右侧补充（如「剩 42% · 12 天后到期」） */
  hint?: string;
}

/** 会员卡底部紧凑订阅额度条：半透明轨道+白条，适配深浅两色主题下的蓝色卡面。 */
export function MemberCardMeter({
  percent,
  label,
  hint,
}: MemberCardMeterProps) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className="mt-1.5 min-w-0">
      <div className="flex min-w-0 items-baseline justify-between gap-2 text-badge leading-[14px] text-white">
        <span className="min-w-0 truncate font-medium">{label}</span>
        {hint && (
          <span className="lk-num shrink-0 whitespace-nowrap font-semibold text-white">
            {hint}
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped)}
        aria-label={label}
        className="lk-progressbar mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/20"
      >
        <span
          className="lk-progressbar-fill block h-full w-full origin-left rounded-full bg-white/90 motion-safe:transition-transform motion-safe:duration-200"
          style={{ transform: `scaleX(${clamped / 100})` }}
        />
      </div>
    </div>
  );
}

interface MiniMemberCardProps {
  /** 显示在小卡上的余额（没登录时传「—」） */
  balance: string;
  /** 余额是上次取到的（连不上）：余额后面画「断网」小图标，和钱包栏的卡一致 */
  stale?: boolean;
  /** 斜放在后面的那张 Key 卡的颜色，不给时不画 */
  backTone?: KeyTone;
  className?: string;
}

/** 小卡片组合（接入工具页的中转站横幅）：一张斜放的 Key 卡 + 一张斜放的会员卡。纯装饰。 */
export function MiniMemberCard({
  balance,
  stale = false,
  backTone,
  className,
}: MiniMemberCardProps) {
  return (
    <span
      aria-hidden="true"
      className={cn("relative block h-[102px] w-[132px] shrink-0", className)}
    >
      {backTone && (
        <span
          data-tone={backTone}
          className="lk-peek absolute left-[26px] top-1 h-16 w-[100px] rotate-[9deg] rounded-[12px]"
        />
      )}
      <span className="lk-member absolute left-1 top-7 flex h-[70px] w-28 -rotate-6 flex-col justify-between overflow-hidden rounded-[12px] px-2.5 py-[9px]">
        <span className="flex items-center justify-between">
          <CardLogo size="sm" />
          <CardChip small />
        </span>
        <span className="flex min-w-0 items-center gap-1">
          <span className="lk-num truncate text-[14px] font-extrabold leading-[18px] tracking-[-0.01em]">
            {balance}
          </span>
          {stale && <CloudOff className="lk-icon h-3 w-3 shrink-0" />}
        </span>
      </span>
    </span>
  );
}
