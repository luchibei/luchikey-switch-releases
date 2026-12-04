import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird, MonitorPlay, Scan } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  PillButton,
  SegmentedSwitch,
  type SegmentedOption,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { PelicanShowcaseItem } from "@/lib/api/relayPelican";
import { formatDateTime } from "@/lib/luchikey/format";
import type { PelicanFitMode } from "@/lib/luchikey/pelicanHtml";
import { cn } from "@/lib/utils";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { PelicanStage } from "./PelicanStage";
import { usePelicanItem } from "./pelicanQueries";
import { durationLabel, effortLabel } from "./pelicanText";

/** 对话框里看哪一张：作品和它的分组名 */
export interface PelicanPreviewTarget {
  item: PelicanShowcaseItem;
  group: string;
}

/** 舞台高度：窗口矮时让出标题、说明和按钮，最高 640 */
const STAGE_HEIGHT_CLASS = "h-[clamp(200px,calc(88vh_-_300px),640px)]";

/**
 * 作品预览：大图（适应窗口 / 100%）、信息行、隔离说明。动画靠脚本的作品在应用里是静态的，
 * 可以到控制台窗口（独立的网页窗口，碰不到应用的 IPC）里播放；网页没有单个作品的深链，
 * 打开的是列表页。作品框不能获得焦点，Esc 总能关掉对话框。
 */
export function PelicanPreviewDialog({
  target,
  onClose,
  onGone,
}: {
  target: PelicanPreviewTarget | null;
  onClose: () => void;
  onGone: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[88vh] max-w-[min(1100px,92vw)]"
        data-testid="lk-pelican-preview"
      >
        {target && (
          <PreviewBody
            key={target.item.id}
            target={target}
            onClose={onClose}
            onGone={onGone}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PreviewBody({
  target,
  onClose,
  onGone,
}: {
  target: PelicanPreviewTarget;
  onClose: () => void;
  onGone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { item, group } = target;
  const query = usePelicanItem(item.id, true);
  const [mode, setMode] = useState<PelicanFitMode>("fit");
  const openConsole = useOpenRelayConsole();
  const meta = [
    effortLabel(t, item.reasoningEffort),
    durationLabel(t, item.latencyMs),
    t("luchikey.pelican.generatedAt", {
      time: formatDateTime(item.generatedAt, i18n.language),
    }),
  ]
    .filter(Boolean)
    .join(" · ");
  const options: readonly SegmentedOption<PelicanFitMode>[] = [
    { value: "fit", label: t("luchikey.pelican.dialog.fit"), icon: Scan },
    { value: "actual", label: t("luchikey.pelican.dialog.actual") },
  ];
  const scrollable = mode === "actual";

  return (
    <>
      <DialogHeading
        icon={Bird}
        tone="purple"
        title={t("luchikey.pelican.dialog.title", { group, model: item.model })}
        description={meta}
      />
      <div className="flex min-h-0 flex-auto flex-col gap-3 overflow-y-auto px-7 pt-2">
        <SegmentedSwitch
          options={options}
          value={mode}
          onChange={setMode}
          ariaLabel={t("luchikey.pelican.dialog.sizing")}
          className="self-start"
        />
        <div
          data-testid="lk-pelican-stage"
          role={scrollable ? "region" : undefined}
          aria-label={
            scrollable ? t("luchikey.pelican.dialog.stageLabel") : undefined
          }
          tabIndex={scrollable ? 0 : undefined}
          className={cn(
            "w-full shrink-0 rounded-[var(--lk-radius-inner)] bg-[var(--lk-fill)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]",
            STAGE_HEIGHT_CLASS,
            scrollable ? "overflow-auto" : "overflow-hidden",
          )}
        >
          <PelicanStage
            query={query}
            load
            variant="dialog"
            title={t("luchikey.pelican.stage.frameTitle", {
              group,
              model: item.model,
            })}
            mode={mode}
            onGone={onGone}
          />
        </div>
        <p className="m-0 text-[12px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.pelican.dialog.sandboxNote")}
        </p>
        {query.data?.hadScripts && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="m-0 text-[12px] leading-[18px] text-[var(--lk-ink-2)]">
              {t("luchikey.pelican.dialog.scriptNote")}
            </p>
            <PillButton
              size="sm"
              variant="outline"
              icon={MonitorPlay}
              onClick={() => void openConsole("pelicanShowcase")}
            >
              {t("luchikey.pelican.dialog.playInConsole")}
            </PillButton>
          </div>
        )}
      </div>
      <DialogActions>
        <PillButton onClick={onClose}>
          {t("luchikey.pelican.dialog.close")}
        </PillButton>
      </DialogActions>
    </>
  );
}
