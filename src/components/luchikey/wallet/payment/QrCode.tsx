import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { qrApi } from "@/lib/api/relayQr";
import { cn } from "@/lib/utils";
import { relayQueryKeys } from "../../account/queries";

/** 二维码四周的留白（格数；扫码规范要求至少 4 格） */
const QUIET_ZONE = 4;

interface QrCodeProps {
  /** 二维码里的内容（付款链接、收款地址） */
  text: string;
  /** 读屏念的名字，如「支付宝付款码」 */
  label: string;
  /** 边长（CSS 像素） */
  size?: number;
}

/**
 * 付款二维码：点阵在本机生成，画成黑白 SVG（深色主题、对比度主题里也保持白底黑格，扫码才稳）。
 * 生成不出来时（内容太长）显示一句话，付款链接另有「复制」。
 */
export function QrCode({ text, label, size = 200 }: QrCodeProps) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: relayQueryKeys.qr(text),
    queryFn: () => qrApi.matrix(text),
    staleTime: Infinity,
    retry: false,
  });

  if (!query.data) {
    return (
      <div
        role={query.isError ? "alert" : undefined}
        aria-hidden={query.isError ? undefined : "true"}
        className={cn(
          "flex items-center justify-center rounded-[18px] bg-[var(--lk-fill)] p-4 text-center text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]",
          !query.isError && "motion-safe:animate-pulse",
        )}
        data-loading={query.isError ? undefined : ""}
        style={{ width: size, height: size }}
      >
        {query.isError ? t("luchikey.pay.qrFailed") : null}
      </div>
    );
  }

  const extent = query.data.size + QUIET_ZONE * 2;
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`${-QUIET_ZONE} ${-QUIET_ZONE} ${extent} ${extent}`}
      shapeRendering="crispEdges"
      className="lk-qr lk-shadow-raised rounded-[14px] border border-[var(--lk-line)] dark:border-transparent"
    >
      <rect
        x={-QUIET_ZONE}
        y={-QUIET_ZONE}
        width={extent}
        height={extent}
        fill="#ffffff"
      />
      <path d={query.data.path} fill="#000000" />
    </svg>
  );
}
