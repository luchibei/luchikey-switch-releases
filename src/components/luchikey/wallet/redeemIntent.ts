import { createPageIntent } from "../pageIntent";

/**
 * 钱包栏的「兑换码」快捷操作要求把光标放进钱包页的兑换码框。钱包页还没打开时先记下，
 * 兑换码框挂载时读取；已经开着（在钱包页上点「兑换码」）就马上通知它（见 pageIntent.ts）。
 */
const redeemIntent = createPageIntent();

export const requestRedeemFocus = redeemIntent.request;
export const takeRedeemFocusRequest = redeemIntent.take;
export const clearRedeemFocusIntent = redeemIntent.clear;
/** 开着的兑换码框订阅请求；返回退订函数（给 useEffect 的清理用） */
export const subscribeRedeemFocusRequest = redeemIntent.subscribe;
