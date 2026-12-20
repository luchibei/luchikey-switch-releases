import { useEffect, useState } from "react";
import { qrApi, type QrMatrix } from "@/lib/api/relayQr";
import { cn } from "@/lib/utils";

/** 二维码四周的留白（格数；扫码规范要求至少 4 格） */
const QUIET_ZONE = 4;

type QrState =
  | { kind: "loading" }
  | { kind: "ready"; matrix: QrMatrix }
  | { kind: "failed" };

interface SecretQrProps {
  /** 二维码里的内容（otpauth 地址，带着密钥） */
  text: string;
  /** 读屏念的名字 */
  label: string;
  /** 画不出来时显示的话（下面另有手动添加的密钥） */
  failedText: string;
  /** 边长（CSS 像素） */
  size?: number;
}

/**
 * 两步验证的二维码。内容里有密钥，所以不用付款的 `QrCode`（它按内容做查询缓存的键，密钥会
 * 留在缓存里）：点阵在本机生成，只放在这个组件的状态里，换内容、卸载时丢掉。
 * 画法和付款二维码一样：白底黑格，深色主题、对比度主题里也不反色（反色的二维码有的认证器扫不出）。
 */
export function SecretQr({
  text,
  label,
  failedText,
  size = 168,
}: SecretQrProps) {
  const [state, setState] = useState<QrState>({ kind: "loading" });

  useEffect(() => {
    let current = true;
    qrApi.matrix(text).then(
      (matrix) => {
        if (current) setState({ kind: "ready", matrix });
      },
      () => {
        if (current) setState({ kind: "failed" });
      },
    );
    return () => {
      current = false;
      // 换了内容或关掉：上一个点阵不留
      setState({ kind: "loading" });
    };
  }, [text]);

  if (state.kind !== "ready") {
    const failed = state.kind === "failed";
    return (
      <div
        role={failed ? "alert" : undefined}
        aria-hidden={failed ? undefined : "true"}
        data-loading={failed ? undefined : ""}
        className={cn(
          "flex shrink-0 items-center justify-center rounded-[14px] bg-[var(--lk-fill)] p-4 text-center text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]",
          !failed && "motion-safe:animate-pulse",
        )}
        style={{ width: size, height: size }}
      >
        {failed ? failedText : null}
      </div>
    );
  }

  const extent = state.matrix.size + QUIET_ZONE * 2;
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`${-QUIET_ZONE} ${-QUIET_ZONE} ${extent} ${extent}`}
      shapeRendering="crispEdges"
      className="lk-qr lk-shadow-chip shrink-0 rounded-[14px]"
    >
      {/* 二维码固定白底黑格，不跟主题变色（所以这里不用 --lk-* 变量） */}
      <rect
        x={-QUIET_ZONE}
        y={-QUIET_ZONE}
        width={extent}
        height={extent}
        fill="#ffffff"
      />
      <path d={state.matrix.path} fill="#000000" />
    </svg>
  );
}
