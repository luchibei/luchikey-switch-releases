import { useEffect, useRef } from "react";
import { createPayloadIntent } from "../pageIntent";

export type DesktopGuideChapterId =
  | "overview"
  | "setup"
  | "routing"
  | "tips"
  | "troubleshoot";

interface DesktopGuideRequest {
  chapterId?: DesktopGuideChapterId;
}

const desktopGuideIntent = createPayloadIntent<DesktopGuideRequest>();

/**
 * 从应用内任意入口（标题条、账号菜单、关于页、全部功能/快捷搜索）唤起《桌面端使用教程》弹窗。
 * 可选传入 `chapterId` 直达指定章节。
 */
export function openDesktopGuide(chapterId?: DesktopGuideChapterId): void {
  desktopGuideIntent.request({ chapterId });
}

/** 清理未消费的教程打开意图（供测试隔离或切换上下文时使用）。 */
export function clearDesktopGuideIntent(): void {
  desktopGuideIntent.clear();
}

/** 由 LuchiKeyShell 订阅全局使用教程唤起请求，无需逐层透传 props。 */
export function useDesktopGuideRequest(
  onOpen: (chapterId?: DesktopGuideChapterId) => void,
): void {
  const callbackRef = useRef(onOpen);
  callbackRef.current = onOpen;

  useEffect(() => {
    const consume = () => {
      const payload = desktopGuideIntent.take();
      if (payload !== undefined) {
        callbackRef.current(payload.chapterId);
      }
    };
    consume();
    return desktopGuideIntent.subscribe(consume);
  }, []);
}
