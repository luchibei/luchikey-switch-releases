import { useCallback, useEffect, useRef, type RefObject } from "react";

/**
 * 对话框关掉后把焦点还给打开它的按钮。不是用 DialogTrigger 打开的对话框，Radix 关掉时
 * 不知道还给谁，焦点会落到 <body>，下一次 Tab 又从窗口最上面开始。
 * effect 在对话框松开焦点陷阱之后才跑，这时候移焦点不会被拉回对话框里。
 */
export function useReturnFocus(open: boolean): RefObject<HTMLButtonElement> {
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) button.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return button;
}

/** 「记下打开它的按钮」和交给对话框 DialogContent 的 onCloseAutoFocus */
export interface OpenerFocus {
  remember: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * 同上，给一排按钮（每张券卡、每行记录各有一个「查看订单」）共用一个对话框时用：
 * 打开前调用 `remember()` 记下当时有焦点的按钮；把 `onCloseAutoFocus` 交给对话框的
 * DialogContent，关完（内容卸掉之后）还给那个按钮。
 * 不能在 open 变 false 的 effect 里还：那时候对话框内容还挂着、焦点还在里面，
 * 判断成「焦点没丢」就不还了，内容卸掉后焦点照样落到 <body>。
 * 只在焦点丢了（落到 <body>，或落回包着这个按钮的外层对话框）时才还：
 * 对话框里的操作若接着打开了别的对话框（如「继续付款」），焦点留在那边。
 */
export function useReturnFocusToOpener(): OpenerFocus {
  const opener = useRef<HTMLElement | null>(null);
  const remember = useCallback(() => {
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement ? active : null;
  }, []);
  const onCloseAutoFocus = useCallback((event: Event) => {
    const target = opener.current;
    opener.current = null;
    if (!target?.isConnected) return;
    const active = document.activeElement;
    const lost =
      active === null || active === document.body || active.contains(target);
    if (!lost) return;
    // 自己还焦点：不让 Radix 再去聚焦（没有 DialogTrigger 时它会把焦点放空）
    event.preventDefault();
    target.focus();
  }, []);
  return { remember, onCloseAutoFocus };
}
