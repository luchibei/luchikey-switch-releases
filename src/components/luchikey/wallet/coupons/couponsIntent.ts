import { createPageIntent } from "../../pageIntent";

/**
 * 「全部功能」「账号菜单」里的「优惠券」要求钱包页滚到优惠券那一节。钱包页还没打开时先记下，
 * 那一节挂载时读取；已经开着就马上通知它（见 pageIntent.ts）。
 */
const couponsIntent = createPageIntent();

export const requestCouponsView = couponsIntent.request;
export const takeCouponsViewRequest = couponsIntent.take;
export const clearCouponsViewIntent = couponsIntent.clear;
/** 开着的优惠券一节订阅请求；返回退订函数（给 useEffect 的清理用） */
export const subscribeCouponsViewRequest = couponsIntent.subscribe;
