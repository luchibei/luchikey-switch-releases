import { createPageIntent } from "../pageIntent";

/**
 * 别的地方（首页、钱包栏的「新建 Key」快捷操作）要求在 API Key 页弹出新建对话框。
 * Key 页还没挂载时先记下，挂载（或登录后）时读取；已经开着就马上通知它（见 pageIntent.ts）。
 */
const createKeyIntent = createPageIntent();

export const requestCreateKey = createKeyIntent.request;
export const takeCreateKeyRequest = createKeyIntent.take;
/** 开着的 Key 页订阅新建请求；返回退订函数（给 useEffect 的清理用） */
export const subscribeCreateKeyRequest = createKeyIntent.subscribe;
