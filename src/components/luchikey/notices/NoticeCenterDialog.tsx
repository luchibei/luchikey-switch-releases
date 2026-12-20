import { Suspense, lazy, useState, type RefObject } from "react";

export interface NoticeCenterDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * 关掉后焦点放回哪儿（标题条的铃铛）。不是用 DialogTrigger 打开的，Radix 不知道该放回哪儿，
   * 焦点会掉到页面最前面
   */
  returnFocusRef?: RefObject<HTMLElement>;
}

const NoticeCenterDialogBody = lazy(() =>
  import("./NoticeCenterDialogBody").then((m) => ({
    default: m.NoticeCenterDialogBody,
  })),
);

/**
 * 公告对话框轻壳：首次打开前不下载或挂载列表、详情、Markdown 渲染与抽奖汇总逻辑，
 * 打开后保持挂载以保留 Radix 关闭退场动画。
 */
export function NoticeCenterDialog(props: NoticeCenterDialogProps) {
  const [everOpened, setEverOpened] = useState(props.open);
  if (props.open && !everOpened) {
    setEverOpened(true);
  }
  if (!props.open && !everOpened) return null;
  return (
    <Suspense fallback={null}>
      <NoticeCenterDialogBody {...props} />
    </Suspense>
  );
}
