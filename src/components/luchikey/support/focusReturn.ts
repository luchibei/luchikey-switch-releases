/**
 * 对话框关掉以后焦点该回到哪儿：打开它时焦点所在的元素（钱包页的「我的工单」……）。
 *
 * 从下拉菜单里打开的（账号菜单的「我的工单」），菜单项随菜单一起没了：记打开这个菜单的按钮。
 * Radix 的菜单（`role="menu"`）用 `aria-labelledby` 指着它的按钮。焦点不在任何元素上（body）时
 * 返回 null。
 */
export function focusReturnTarget(active: Element | null): HTMLElement | null {
  if (!(active instanceof HTMLElement)) return null;
  const doc = active.ownerDocument;
  if (active === doc.body) return null;
  const triggerId = active
    .closest('[role="menu"]')
    ?.getAttribute("aria-labelledby");
  const trigger = triggerId ? doc.getElementById(triggerId) : null;
  return trigger ?? active;
}
