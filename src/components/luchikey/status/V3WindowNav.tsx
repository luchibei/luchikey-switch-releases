import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  IconCircleButton,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import type { V3StatusData } from "@/lib/api/relayStatus";
import { V3Legend } from "./V3Legend";
import { formatDayClock } from "./statusFormat";
import type { V3NavDirection } from "./useV3Window";
import { normalizeV3Range } from "./v3Format";

const P = "luchikey.status.v3";

/** 时段文字的结束：不晚于生成时间（网页 monitorV3.ts:75-78） */
function windowTo(end: string, generatedAt: string): string {
  const endMs = Date.parse(end);
  const genMs = Date.parse(generatedAt);
  return Number.isFinite(endMs) && Number.isFinite(genMs) && genMs < endMs
    ? generatedAt
    : end;
}

/**
 * 「系统状态」工具条：更早 / 时段 / 更新 / 回到最新，图例和判断规则，可用率口径。
 * canPage=false（窗口时间解析不了）时只留标题和图例，不出翻页控件。
 */
export function V3WindowNav({
  shown,
  latest,
  canPage,
  fetching,
  fetchingDirection,
  locale,
  onOlder,
  onNewer,
  onBackToLatest,
}: {
  shown: V3StatusData;
  /** 正在看最新时段 */
  latest: boolean;
  canPage: boolean;
  fetching: boolean;
  /** 实际触发翻页的方向（避免点「更新」或顶部刷新时错误把转圈画在「更早」上） */
  fetchingDirection?: V3NavDirection | null;
  locale: string;
  onOlder: () => void;
  onNewer: () => void;
  onBackToLatest: () => void;
}) {
  const { t } = useTranslation();
  const [localDir, setLocalDir] = useState<V3NavDirection | null>(null);
  const [wasFetching, setWasFetching] = useState(fetching);
  if (wasFetching !== fetching) {
    setWasFetching(fetching);
    if (!fetching && localDir !== null) {
      setLocalDir(null);
    }
  }
  const activeDir =
    fetchingDirection !== undefined
      ? fetchingDirection
      : fetching
        ? localDir
        : null;
  const rangeName = t(
    `${P}.rangeName.${normalizeV3Range(shown.availabilityRange)}`,
  );
  const win = shown.window;

  const handleOlder = () => {
    setLocalDir("older");
    onOlder();
  };
  const handleNewer = () => {
    setLocalDir("newer");
    onNewer();
  };
  const handleBackToLatest = () => {
    setLocalDir(null);
    onBackToLatest();
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <h2 className="m-0 me-1 text-[15px] font-bold text-[var(--lk-ink-1)]">
          {t(`${P}.systemStatus`)}
        </h2>
        {canPage && (
          <>
            <IconCircleButton
              size={32}
              variant="ghost"
              icon={ChevronLeft}
              aria-label={t(`${P}.older`)}
              loading={fetching && activeDir === "older"}
              disabled={fetching || !win.hasOlder}
              onClick={handleOlder}
            />
            <span
              aria-live="polite"
              className="lk-num text-[12.5px] text-[var(--lk-ink-2)]"
            >
              {t(`${P}.windowRange`, {
                from: formatDayClock(win.start, locale),
                to: formatDayClock(
                  windowTo(win.end, shown.generatedAt),
                  locale,
                ),
              })}
            </span>
            {!win.hasOlder && (
              <span className="text-[11.5px] text-[var(--lk-ink-3)]">
                {t(`${P}.historyLimit`)}
              </span>
            )}
            <IconCircleButton
              size={32}
              variant="ghost"
              icon={ChevronRight}
              aria-label={t(`${P}.newer`)}
              loading={fetching && activeDir === "newer"}
              disabled={fetching || latest}
              onClick={handleNewer}
            />
            {!latest && (
              <PillButton
                size="sm"
                variant="link"
                onClick={handleBackToLatest}
              >
                {t(`${P}.backToLatest`)}
              </PillButton>
            )}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {latest ? (
          <p className="m-0 text-[11.5px] text-[var(--lk-ink-3)]">
            {t(`${P}.availabilityBasis`, { range: rangeName })}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone="info">{t(`${P}.historyNotice`)}</StatusPill>
            <span className="text-[11.5px] text-[var(--lk-ink-3)]">
              {t(`${P}.historyBasis`, { range: rangeName })}
            </span>
          </div>
        )}
        <V3Legend data={shown} />
      </div>
    </div>
  );
}
