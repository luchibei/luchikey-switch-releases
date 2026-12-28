import { KeyRound } from "lucide-react";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { cn } from "@/lib/utils";
import { ToolMark } from "./ToolMark";
import type { KeyTone } from "./types";

/** 效果图里卡面 196 × 124（接近银行卡的比例） */
const FACE_WIDTH = 196;
const FACE_RATIO = 124 / 196;
/** 再窄卡号就放不下了 */
const FACE_MIN_WIDTH = 150;
const CORNER_MARK_SIZE = 26;
const CORNER_GLYPH_SIZE = 15;

export interface KeyCardFaceProps {
  /** 卡面颜色：按分组平台取（`keyToneForPlatform`） */
  tone: KeyTone;
  /** Key 的名字（卡面左下） */
  name: string;
  /** 打码后的 Key（卡号位置，等宽字），如 `maskKey(key)` */
  maskedKey: string;
  /** 右下角的小字，如「长期有效」「12/31 23:59 到期」 */
  expiry?: string;
  /** 到期文字色调：已过期传 danger，右下角标红胶囊 */
  expiryTone?: "normal" | "danger";
  /** 宽度（px），默认 196，最小 150；高度按比例 */
  width?: number;
  /** 读屏名字；不给时是「名字 · 打码 Key · 有效期」 */
  ariaLabel?: string;
  className?: string;
}

/**
 * Key 卡面：像一张银行卡，卡号位置是打码的 Key，右上角是它能接的工具（default 是 LuchiKey 标志）。
 * 两种主题下都保持原色。整张是一个 role="img"，读屏只读 aria-label。
 */
export function KeyCardFace({
  tone,
  name,
  maskedKey,
  expiry,
  expiryTone = "normal",
  width = FACE_WIDTH,
  ariaLabel,
  className,
}: KeyCardFaceProps) {
  const faceWidth = Math.max(FACE_MIN_WIDTH, width);
  const label =
    ariaLabel ?? [name, maskedKey, expiry].filter(Boolean).join(" · ");
  return (
    <div
      role="img"
      aria-label={label}
      data-tone={tone}
      className={cn(
        "lk-keyface relative flex shrink-0 select-none flex-col overflow-hidden rounded-2xl px-3.5 py-3",
        className,
      )}
      style={{ width: faceWidth, height: Math.round(faceWidth * FACE_RATIO) }}
    >
      <span
        aria-hidden="true"
        className="lk-guilloche pointer-events-none absolute -right-[90px] -top-[90px] h-[180px] w-[180px]"
      />
      <span className="relative flex items-center justify-between">
        <span className="lk-keyface-ink flex items-center gap-1.5 text-badge font-extrabold leading-[14px] tracking-[0.02em]">
          <KeyRound
            aria-hidden="true"
            className="h-[13px] w-[13px]"
            strokeWidth={2}
          />
          LuchiKey
        </span>
        {tone === "default" ? (
          <span
            aria-hidden="true"
            className="lk-toolmark inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full"
          >
            <img
              src={luchikeyLogo}
              alt=""
              draggable={false}
              className="h-[18px] w-[18px] rounded-[5px]"
            />
          </span>
        ) : (
          <ToolMark
            app={tone}
            size={CORNER_MARK_SIZE}
            glyphSize={CORNER_GLYPH_SIZE}
          />
        )}
      </span>
      <span className="relative mt-auto truncate font-mono text-[15px] font-semibold leading-5 tracking-[0.04em]">
        {maskedKey}
      </span>
      <span className="relative mt-1.5 flex min-w-0 items-center justify-between gap-2 text-[11.5px] leading-[15px]">
        <span className="min-w-0 truncate font-bold">{name}</span>
        {expiry && (
          <span
            className={cn(
              "lk-num shrink-0 font-semibold",
              expiryTone === "danger"
                ? "rounded-full bg-[var(--lk-card-danger)] px-1.5 py-0.5 text-badge leading-none text-white ring-1 ring-white/20"
                : "lk-keyface-ink",
            )}
          >
            {expiry}
          </span>
        )}
      </span>
    </div>
  );
}
