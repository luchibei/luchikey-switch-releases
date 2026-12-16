import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { IconCircleButton } from "@/components/luchikey/kit";
import {
  PELICAN_THUMB_MAX_CHARS,
  type PelicanArtwork,
  type PelicanFitMode,
} from "@/lib/luchikey/pelicanHtml";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { PelicanFrame } from "./PelicanFrame";
import { isPelicanItemGone } from "./pelicanQueries";

export interface PelicanStageProps {
  query: UseQueryResult<PelicanArtwork>;
  /** 卡片在视口附近 / 对话框开着：才显示（false 时只画占位） */
  load: boolean;
  /** thumb：卡片里的缩略图（太大的作品不画）；dialog：对话框里的舞台 */
  variant: "thumb" | "dialog";
  title: string;
  mode: PelicanFitMode;
  paused?: boolean;
  /** 作品过期或被移除（404）：页面刷新一次列表 */
  onGone: () => void;
}

/** 作品框里的各种状态：占位、骨架、静态沙箱框、无法预览的原因、加载失败加重试 */
export function PelicanStage({
  query,
  load,
  variant,
  title,
  mode,
  paused,
  onGone,
}: PelicanStageProps) {
  const { t } = useTranslation();
  const gone = query.isError && isPelicanItemGone(query.error);
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);

  if (!load) return <div className="h-full w-full bg-[var(--lk-fill)]" />;
  if (query.isError && !query.data) {
    return gone ? (
      <StageMessage>{t("luchikey.pelican.stage.gone")}</StageMessage>
    ) : (
      <StageFailed query={query} detailed={variant === "dialog"} />
    );
  }
  const artwork = query.data;
  if (!artwork) {
    return variant === "dialog" ? (
      <div
        role="status"
        aria-busy="true"
        className="h-full w-full bg-[var(--lk-fill)] motion-safe:animate-pulse"
      >
        <span className="sr-only">{t("luchikey.pelican.stage.loading")}</span>
      </div>
    ) : (
      <div
        aria-hidden="true"
        className="h-full w-full bg-[var(--lk-fill)] motion-safe:animate-pulse"
      />
    );
  }
  if (artwork.problem) {
    return (
      <StageMessage>
        {t(`luchikey.pelican.stage.${artwork.problem}`)}
      </StageMessage>
    );
  }
  if (variant === "thumb" && artwork.size > PELICAN_THUMB_MAX_CHARS) {
    return (
      <StageMessage>{t("luchikey.pelican.stage.thumbTooBig")}</StageMessage>
    );
  }
  return (
    <PelicanFrame
      doc={artwork.doc}
      viewport={artwork.viewport}
      title={title}
      mode={mode}
      paused={paused}
      decorative={variant === "thumb"}
    />
  );
}

function StageMessage({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full w-full items-center justify-center bg-[var(--lk-fill)] px-3 text-center text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
      {children}
    </div>
  );
}

/** 其他错误：说原因（对话框里写全，卡片上悬停可见），只重拉这一个作品 */
function StageFailed({
  query,
  detailed,
}: {
  query: UseQueryResult<PelicanArtwork>;
  detailed: boolean;
}) {
  const { t } = useTranslation();
  const reason = relayErrorMessage(t, query.error);
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[var(--lk-fill)] px-3 text-center">
      <span
        title={reason}
        className="text-[12px] leading-[17px] text-[var(--lk-ink-3)]"
      >
        {t("luchikey.pelican.stage.failed")}
        {detailed && <span className="block">{reason}</span>}
      </span>
      {/* 卡片整张是按钮：重试按钮要盖在它上面 */}
      <IconCircleButton
        className="relative z-10"
        size={32}
        icon={RotateCw}
        loading={query.isFetching}
        aria-label={t("luchikey.pelican.stage.reload")}
        onClick={() => void query.refetch()}
      />
    </div>
  );
}
