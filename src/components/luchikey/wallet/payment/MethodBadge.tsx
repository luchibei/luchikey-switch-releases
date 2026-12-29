import { CreditCard } from "lucide-react";
import {
  isBinanceMethod,
  isCardMethod,
  isCryptoMethod,
  isOkxMethod,
  visibleMethod,
} from "@/lib/luchikey/payment";
import { cn } from "@/lib/utils";

/** 付款方式前的圆标：支付宝蓝「支」、微信绿「微」、USDT 青「₮」、银行卡一张卡（不用品牌标志） */
export function MethodBadge({
  method,
  size = 32,
}: {
  method: string;
  size?: 20 | 28 | 32 | 40;
}) {
  const name = visibleMethod(method);
  const sizeClass =
    size === 40
      ? "h-10 w-10 text-[16px]"
      : size === 28
        ? "h-7 w-7 text-[12px]"
        : size === 20
          ? "h-5 w-5 text-[11px]"
          : "h-8 w-8 text-[13px]";
  const tone = (() => {
    if (name === "alipay")
      return { glyph: "支", className: "bg-[#1263d6] text-white" };
    if (name === "wxpay")
      return { glyph: "微", className: "bg-[#047c3d] text-white" };
    if (isBinanceMethod(name))
      return { glyph: "B", className: "bg-[#f0b90b] text-[#181a20]" };
    if (isOkxMethod(name))
      return { glyph: "O", className: "bg-[#111827] text-white" };
    if (isCryptoMethod(name))
      return { glyph: "₮", className: "bg-[#1a7d5e] text-white" };
    return null;
  })();
  if (tone) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "lk-method-badge flex shrink-0 items-center justify-center rounded-full font-extrabold leading-none",
          sizeClass,
          tone.className,
        )}
      >
        {tone.glyph}
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-[var(--lk-badge-slate-bg)] text-[var(--lk-badge-slate-fg)]",
        sizeClass,
      )}
    >
      <CreditCard
        className={cn(
          "lk-icon",
          size === 20
            ? "h-3 w-3"
            : isCardMethod(name)
              ? "h-4 w-4"
              : "h-3.5 w-3.5",
        )}
      />
    </span>
  );
}
