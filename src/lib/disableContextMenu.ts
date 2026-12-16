/**
 * 可编辑区域与可复制内容保留原生右键菜单（复制、粘贴、拼写检查等）。
 * 与 src/index.css 中的 user-select 白名单保持同步。
 */
const EDITABLE_SELECTOR =
  "input, textarea, select, [contenteditable='true'], [contenteditable=''], .cm-editor, pre, code, .selectable";

/** 右键（或菜单键）落在可编辑区域里：那里要用 WebView 的原生菜单 */
export function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest(EDITABLE_SELECTOR) !== null
  );
}

/**
 * 禁用 WebView 默认的浏览器右键菜单（后退、刷新、另存为、打印等）。
 * 只读文本被选中时仍保留原生菜单，方便鼠标右键复制。
 *
 * 有自己右键菜单的行（luchikey/kit/RowContextMenu，如 Key 行）不受影响：React 在根节点上先收到
 * contextmenu，行自己 preventDefault 再打开菜单；这里在 window 上，排在后面，只是兜底。
 * 返回取消监听的函数（应用里不用，单测用）。
 */
export function disableContextMenu(): () => void {
  if (typeof window === "undefined") return () => {};

  const onContextMenu = (event: MouseEvent) => {
    if (isEditableTarget(event.target)) return;

    if (window.getSelection()?.toString()) {
      return;
    }

    event.preventDefault();
  };
  window.addEventListener("contextmenu", onContextMenu);
  return () => window.removeEventListener("contextmenu", onContextMenu);
}
