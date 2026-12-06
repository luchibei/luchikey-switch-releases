import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Slot } from "@radix-ui/react-slot";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isEditableTarget } from "@/lib/disableContextMenu";

interface Point {
  x: number;
  y: number;
}

/** 用键盘打开、焦点在行本身上时，菜单从行的左上角往里这么多的地方弹出 */
const KEYBOARD_INSET = 12;

export interface RowContextMenuProps {
  /** 菜单项（DropdownMenuItem）：和这一行「⋯」菜单是同一份 */
  items: ReactNode;
  /** 菜单的名字：行标题的 id（读屏念「<标题>，菜单」） */
  labelledBy?: string;
  /** 菜单的样式：和「⋯」菜单一样的圆角、宽度 */
  contentClassName?: string;
  /** 行本身：一个能接 ref 的元素。外面不包新的 DOM，ref、tabIndex 和事件直接加在它上面 */
  children: ReactElement;
}

/**
 * 行的右键菜单（HIG context-menus：凡是有「⋯」菜单的行，右键弹出同一组项）。
 * 鼠标右键在指针处弹出；焦点在行里时按 Shift+F10 或菜单键，在焦点所在的地方弹出。
 * 菜单关上后，焦点回到打开前它在行里的位置（没有就回到行上），所以行带 tabIndex=-1。
 * 右键点在输入框里、或行里选中了文字时，照旧给 WebView 原生菜单（复制、粘贴）。
 * 没有新依赖：拿 DropdownMenu 做，触发点是一个贴在指针位置、0×0 的锚点。
 */
export function RowContextMenu({
  items,
  labelledBy,
  contentClassName,
  children,
}: RowContextMenuProps) {
  const {
    rowRef,
    anchor,
    open,
    setOpen,
    onContextMenu,
    onKeyDown,
    onCloseAutoFocus,
  } = useRowContextMenu();

  return (
    <>
      <Slot
        ref={rowRef}
        tabIndex={-1}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
      >
        {children}
      </Slot>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        {anchor &&
          createPortal(
            <DropdownMenuTrigger asChild>
              <span
                aria-hidden="true"
                data-lk-row-menu-anchor=""
                style={anchorStyle(anchor)}
              />
            </DropdownMenuTrigger>,
            document.body,
          )}
        <DropdownMenuContent
          // 和系统的右键菜单一样：左上角对着指针，往右下展开；放不下时 Radix 翻到另一边。
          // 往右错开 2px：在指针按下就弹菜单的系统上，松开右键不会正好落在第一项上把它选中
          side="right"
          align="start"
          sideOffset={2}
          aria-labelledby={labelledBy}
          className={contentClassName}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** 菜单开没开、开在哪，行上的右键 / 按键处理，以及关上后把焦点送回去 */
function useRowContextMenu() {
  const rowRef = useRef<HTMLElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [anchor, setAnchor] = useState<Point | null>(null);
  const [open, setOpen] = useState(false);

  const openAt = (point: Point, returnFocusTo: HTMLElement) => {
    returnFocusRef.current = returnFocusTo;
    setAnchor(point);
    setOpen(true);
  };

  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    const row = rowRef.current;
    // 行里的菜单内容是 portal：React 事件会冒到这里，只认真的落在行里的
    if (!row || event.defaultPrevented || !containsTarget(row, event.target)) {
      return;
    }
    if (isEditableTarget(event.target) || hasTextSelectedIn(row)) return;
    event.preventDefault();
    openAt({ x: event.clientX, y: event.clientY }, focusedIn(row));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const row = rowRef.current;
    if (!row || event.defaultPrevented || !isContextMenuKey(event)) return;
    if (!containsTarget(row, event.target)) return;
    if (isEditableTarget(event.target)) return;
    event.preventDefault();
    const target = event.target as HTMLElement;
    openAt(keyboardPoint(row, target), target);
  };

  const onCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    // 选了一项、打开了对话框之类：焦点已经有去处，不抢回来
    if (!focusIsLost()) return;
    const next = target?.isConnected ? target : rowRef.current;
    next?.focus({ preventScroll: true });
  };

  return {
    rowRef,
    anchor,
    open,
    setOpen,
    onContextMenu,
    onKeyDown,
    onCloseAutoFocus,
  };
}

function anchorStyle({ x, y }: Point): CSSProperties {
  return {
    position: "fixed",
    left: x,
    top: y,
    width: 0,
    height: 0,
    pointerEvents: "none",
  };
}

function containsTarget(row: HTMLElement, target: EventTarget): boolean {
  return target instanceof Node && row.contains(target);
}

/** Shift+F10 或菜单键（Windows、Linux 打开右键菜单的键） */
function isContextMenuKey(event: KeyboardEvent): boolean {
  if (event.key === "ContextMenu") return true;
  return (
    event.key === "F10" &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey
  );
}

/** 行里选中了文字：右键要的是原生菜单里的「复制」 */
function hasTextSelectedIn(row: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return false;
  }
  return (
    selection.toString().trim() !== "" &&
    selection.getRangeAt(0).intersectsNode(row)
  );
}

/** 右键按下时焦点已经跟到点中的按钮或行上；不在行里就回到行本身 */
function focusedIn(row: HTMLElement): HTMLElement {
  const active = document.activeElement;
  return active instanceof HTMLElement && row.contains(active) ? active : row;
}

/** 键盘打开：焦点在行里的某个按钮上就从它下沿弹出，焦点在行本身上就从行的左上角往里一点 */
function keyboardPoint(row: HTMLElement, target: HTMLElement): Point {
  const rect = target.getBoundingClientRect();
  if (target === row) {
    return { x: rect.left + KEYBOARD_INSET, y: rect.top + KEYBOARD_INSET };
  }
  return { x: rect.left, y: rect.bottom };
}

/** 菜单关上时焦点没有着落（落在 body 上）：菜单项随菜单一起卸掉了 */
function focusIsLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}
