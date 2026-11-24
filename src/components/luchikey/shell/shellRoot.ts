/**
 * 外壳最外层的标记。登录页盖住主界面时，LoginOverlay 用它把整个外壳（标题条、钱包栏、
 * 白纸）设成 inert：Tab 不会跑到登录页后面去。
 */
export const SHELL_ROOT_ATTR = "data-lk-shell-root";
export const SHELL_ROOT_SELECTOR = `[${SHELL_ROOT_ATTR}]`;
/** 展开到外壳最外层元素上的属性 */
export const SHELL_ROOT_PROPS: Record<string, string> = {
  [SHELL_ROOT_ATTR]: "",
};

/** 外壳挂着时 `<html data-lk-shell="on">`：theme.css 按它换窗口底色、放大上游控件的圆角 */
export const SHELL_FLAG_VALUE = "on";
