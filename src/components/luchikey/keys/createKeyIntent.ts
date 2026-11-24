/**
 * 别的页面（首页的「新建 Key」）要求打开 API Key 页时直接弹出新建对话框。
 * 只在这一次页面切换里有效：Key 页挂载时读取并清掉。
 */
let pending = false;

export function requestCreateKey() {
  pending = true;
}

export function takeCreateKeyRequest(): boolean {
  const requested = pending;
  pending = false;
  return requested;
}
