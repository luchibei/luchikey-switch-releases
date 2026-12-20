import { navigateInApp } from "../appNavigation";
import { createPageIntent, createPayloadIntent } from "../pageIntent";

/**
 * 钱包栏的「兑换码」快捷操作要求把光标放进钱包页的兑换码框。钱包页还没打开时先记下，
 * 兑换码框挂载时读取；已经开着（在钱包页上点「兑换码」）就马上通知它（见 pageIntent.ts）。
 */
const redeemIntent = createPageIntent();
const redeemCodeIntent = createPayloadIntent<string>();

export const requestRedeemFocus = redeemIntent.request;
export const takeRedeemFocusRequest = redeemIntent.take;
export const clearRedeemFocusIntent = () => {
  redeemIntent.clear();
  redeemCodeIntent.clear();
};
/** 开着的兑换码框订阅请求；返回退订函数（给 useEffect 的清理用） */
export const subscribeRedeemFocusRequest = redeemIntent.subscribe;

/** 从商店订单「一键兑换」：预填卡密并跳到钱包页聚焦兑换框 */
export function requestRedeemWithCode(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed) return false;
  redeemCodeIntent.request(trimmed);
  redeemIntent.request();
  return navigateInApp("lkWallet");
}

export const takeRedeemCodeRequest = redeemCodeIntent.take;
export const subscribeRedeemCodeRequest = redeemCodeIntent.subscribe;
