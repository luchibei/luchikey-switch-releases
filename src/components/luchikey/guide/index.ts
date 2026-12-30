/**
 * 轻量入口导出：仅暴露全局唤起意图与章节类型。
 * 切勿在此静态重导出 DesktopGuideDialog 或 desktopGuideContent，确保 Vite 将弹窗与三语文案完整拆入懒加载 chunk。
 */
export {
  clearDesktopGuideIntent,
  openDesktopGuide,
  useDesktopGuideRequest,
  type DesktopGuideChapterId,
} from "./guideIntent";
