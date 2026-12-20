import { useContext, type CSSProperties } from "react";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import {
  STRIP_CONTROLS_ATTR,
  TITLE_STRIP,
  WindowControlsContext,
} from "@/components/shell/AppPageHeader";
import { EDITION } from "@/config/edition";
import { DRAG_REGION_ATTR, DRAG_REGION_STYLE, isMac } from "@/lib/platform";
import { AppearanceMenu } from "../shell/AppearanceMenu";
import { LanguageMenu } from "../shell/LanguageMenu";
import { MirrorOriginButton } from "../shell/MirrorOriginMenu";

/**
 * 左边留白；macOS 左上角是红绿灯（约 70px），标志往右让开。和外壳的标题条（shell/TitleStrip）
 * 同一组数：登录后登录页撤掉，标志和窗口按钮原地不动。
 */
const START_PADDING = 16;
const MAC_TRAFFIC_LIGHTS_PADDING = 80;

/**
 * 只有 macOS 用原生拖拽 CSS（DRAG_REGION_STYLE），那里的按钮要标 no-drag 才点得动；
 * Windows 上不写任何 -webkit-app-region（WebView2 计算拖拽区域会持续占用 CPU，见 platform.ts）
 */
const NO_DRAG_STYLE: CSSProperties = isMac()
  ? ({ WebkitAppRegion: "no-drag" } as CSSProperties)
  : {};

/**
 * 登录页顶上 44px 的标题条：左边标志 + LuchiKey，右边窗口按钮（应用内画窗口按钮时才有，
 * 带 STRIP_CONTROLS_ATTR，尺寸和外壳标题条里的一样：Windows 照系统 46×44 贴着右上角，
 * Linux 44×36）。整条可以拖动窗口；标志不接收指针事件，按在上面也是在拖窗口。
 */
export function LoginTitleBar() {
  const windowControls = useContext(WindowControlsContext);

  // 自绘窗口按钮时没有系统标题栏，这一条必须能拖（Linux 也强制带上，同 AppPageHeader）
  const dragAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;
  const startPadding =
    isMac() && !windowControls ? MAC_TRAFFIC_LIGHTS_PADDING : START_PADDING;

  return (
    <header
      {...dragAttr}
      className="lk-on-window flex shrink-0 items-center gap-2"
      style={{
        height: TITLE_STRIP.height,
        paddingInlineStart: startPadding,
        paddingInlineEnd: windowControls
          ? TITLE_STRIP.controlsInset
          : TITLE_STRIP.endPadding,
        ...(DRAG_REGION_STYLE as CSSProperties),
      }}
    >
      <span className="pointer-events-none me-auto flex min-w-0 items-center gap-2.5">
        <img
          src={luchikeyLogo}
          alt=""
          draggable={false}
          className="h-7 w-7 shrink-0 rounded-[8px] shadow-[0_1px_2px_rgba(14,27,66,0.25)]"
        />
        <span className="truncate text-[15px] font-extrabold tracking-[-0.01em] text-[var(--lk-ink-1)]">
          {EDITION.appName}
        </span>
      </span>
      <div
        className="flex min-w-0 shrink-0 items-center gap-1"
        style={NO_DRAG_STYLE}
      >
        <MirrorOriginButton
          alwaysVisible
          testId="lk-login-mirror-badge"
        />
        <LanguageMenu />
        <AppearanceMenu />
        {windowControls && (
          <span
            aria-hidden
            className="ms-2 h-5 w-px bg-[var(--lk-line-strong)]"
          />
        )}
      </div>
      {windowControls && (
        <div
          {...STRIP_CONTROLS_ATTR}
          className="flex shrink-0 items-center gap-1"
          style={NO_DRAG_STYLE}
        >
          {windowControls}
        </div>
      )}
    </header>
  );
}
