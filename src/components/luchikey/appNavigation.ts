import type { GlobalPage } from "@/lib/navigation";

type AppNavigator = (page: GlobalPage) => void;

let current: AppNavigator | null = null;

/**
 * App 把自己的「打开某一页」登记在这里：包在 App 外层的付款中心、通知这些 Provider，以及
 * 拿不到 onNavigate 的组件，也能跳页。跳页仍然经过 App 的保护（管理操作进行中不跳、
 * 有没保存的编辑先问）。返回注销函数：只清掉自己登记的那一个，新登记的不受影响。
 */
export function provideAppNavigation(navigator: AppNavigator): () => void {
  current = navigator;
  return () => {
    if (current === navigator) current = null;
  };
}

/** 跳到应用里的某一页；App 还没登记（比如单独渲染的测试）时返回 false */
export function navigateInApp(page: GlobalPage): boolean {
  if (current === null) return false;
  current(page);
  return true;
}
