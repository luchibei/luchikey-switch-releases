import { useEffect, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Maximize2, Minimize2, Minus, X, type LucideIcon } from "lucide-react";
import { extractErrorMessage } from "@/utils/errorUtils";
import { isWindows } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { HoverTip } from "@/components/ui/hover-tip";
import { reportFrontendError } from "@/lib/frontendLogger";

const BUTTON =
  "flex h-7 w-7 items-center justify-center rounded-control text-fg-2 transition-colors hover:bg-subtle hover:text-fg-1";

type CaptionGlyph = "minimize" | "maximize" | "restore" | "close";

/**
 * Windows 窗口按钮的系统字形：Windows 11 是 Segoe Fluent Icons，Windows 10 是 Segoe MDL2 Assets，
 * 两种字体码位相同。标题条里那组的尺寸、悬停色见 luchikey/shell/shell.css（data-caption="windows"）。
 */
const CAPTION_CODE_POINTS: Record<CaptionGlyph, number> = {
  minimize: 0xe921,
  maximize: 0xe922,
  restore: 0xe923,
  close: 0xe8bb,
};
const CAPTION_FONTS = ["Segoe Fluent Icons", "Segoe MDL2 Assets"] as const;
const CAPTION_GLYPH_STYLE: CSSProperties = {
  fontFamily: CAPTION_FONTS.map((name) => `"${name}"`).join(", "),
  fontSize: 10,
  lineHeight: 1,
};

/** Linux 的应用内按钮，以及 Windows 上两种字体都找不到时用的图标 */
const LUCIDE_GLYPHS: Record<CaptionGlyph, LucideIcon> = {
  minimize: Minus,
  maximize: Maximize2,
  restore: Minimize2,
  close: X,
};

let captionFontCheck: Promise<boolean> | undefined;

/**
 * 系统里有没有窗口按钮字形的字体（local() 按字体全名找，找不到时 load() 失败）。
 * 只查一次；查不了（没有 FontFace，或构造就报错）时当作有，照常画系统字形。
 */
function checkCaptionFont(): Promise<boolean> {
  if (typeof FontFace === "undefined") return Promise.resolve(true);
  if (!captionFontCheck) {
    try {
      const source = CAPTION_FONTS.map((name) => `local("${name}")`).join(", ");
      captionFontCheck = new FontFace("lk-caption-glyphs-probe", source)
        .load()
        .then(
          () => true,
          () => false,
        );
    } catch {
      captionFontCheck = Promise.resolve(true);
    }
  }
  return captionFontCheck;
}

/** Windows 上照系统画窗口按钮的字形；字体找不到时退回 lucide 图标（不会画出方块乱码） */
function useSystemCaptionGlyphs(): boolean {
  const [enabled, setEnabled] = useState(isWindows);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void checkCaptionFont().then((found) => {
      if (active && !found) setEnabled(false);
    });
    return () => {
      active = false;
    };
  }, [enabled]);
  return enabled;
}

function CaptionIcon({
  glyph,
  system,
}: {
  glyph: CaptionGlyph;
  system: boolean;
}) {
  if (!system) {
    const Icon = LUCIDE_GLYPHS[glyph];
    return <Icon aria-hidden="true" className="h-4 w-4" />;
  }
  return (
    <span
      aria-hidden="true"
      data-caption-glyph={glyph}
      style={CAPTION_GLYPH_STYLE}
    >
      {String.fromCodePoint(CAPTION_CODE_POINTS[glyph])}
    </span>
  );
}

/** 窗口是不是最大化了：跟着窗口尺寸变化同步（拖到屏幕顶上、双击标题条也算） */
function useWindowMaximized() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    const sync = async () => {
      try {
        const win = getCurrentWindow();
        const update = async () => {
          try {
            const value = await win.isMaximized();
            if (active) setMaximized(value);
          } catch (error) {
            if (active) {
              reportFrontendError(
                "[WindowControls] Failed to sync maximized state",
                error,
              );
            }
          }
        };
        await update();
        if (!active) return;
        const off = await win.onResized(() => void update());
        if (!active) {
          off();
          return;
        }
        unlisten = off;
      } catch (error) {
        reportFrontendError(
          "[WindowControls] Failed to sync maximized state",
          error,
        );
      }
    };
    void sync();
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  return [maximized, setMaximized] as const;
}

/**
 * 接在标题条（或页头）最右端的最小化 / 最大化 / 关闭：Windows 一律用它，Linux 打开「使用应用内窗口按钮」后用它。
 * Windows 上画系统的字形，标题条里那组的尺寸和悬停照系统（shell.css）；Linux 保持 lucide 图标。
 */
export function WindowControls() {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useWindowMaximized();
  const system = useSystemCaptionGlyphs();

  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      reportFrontendError("[WindowControls] Window control failed", error);
      toast.error(
        t("notifications.windowControlFailed", {
          defaultValue: "窗口控制失败：{{error}}",
          error: extractErrorMessage(error),
        }),
      );
    }
  };

  const maximizeLabel = maximized
    ? t("header.windowRestore")
    : t("header.windowMaximize");

  return (
    <>
      <HoverTip content={t("header.windowMinimize")}>
        <button
          type="button"
          className={BUTTON}
          aria-label={t("header.windowMinimize")}
          onClick={() => void run(() => getCurrentWindow().minimize())}
        >
          <CaptionIcon glyph="minimize" system={system} />
        </button>
      </HoverTip>
      <HoverTip content={maximizeLabel}>
        <button
          type="button"
          className={BUTTON}
          aria-label={maximizeLabel}
          onClick={() =>
            void run(async () => {
              const win = getCurrentWindow();
              await win.toggleMaximize();
              setMaximized(await win.isMaximized());
            })
          }
        >
          <CaptionIcon
            glyph={maximized ? "restore" : "maximize"}
            system={system}
          />
        </button>
      </HoverTip>
      <HoverTip content={t("header.windowClose")}>
        <button
          type="button"
          // 标题条里那组的关闭钮悬停是系统的红底白字（shell.css 认 data-window-close）
          data-window-close=""
          className={cn(BUTTON, "hover:bg-danger-soft hover:text-danger-text")}
          aria-label={t("header.windowClose")}
          onClick={() => void run(() => getCurrentWindow().close())}
        >
          <CaptionIcon glyph="close" system={system} />
        </button>
      </HoverTip>
    </>
  );
}
