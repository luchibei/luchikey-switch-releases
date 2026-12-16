import { navigateInApp } from "../appNavigation";
import { createPayloadIntent } from "../pageIntent";

/** 打开作品页时选中哪个分组；null：全部分组 */
export interface PelicanIntent {
  groupId: number | null;
}

/**
 * 「查看全部作品」（服务状态页的摘要）要求作品页选中某个分组。作品页还没打开时先记下，
 * 页面挂载时读取；已经开着就马上通知它（见 pageIntent.ts）。请求几秒后自己作废；分组不在
 * 列表里时页面退回「全部分组」。
 */
const pelicanIntent = createPayloadIntent<PelicanIntent>();

/** 打开作品页（经过 App 的跳页保护）；App 不在时返回 false */
export function openPelicanPage(groupId?: number): boolean {
  pelicanIntent.request({ groupId: groupId ?? null });
  return navigateInApp("lkPelican");
}

export const takePelicanIntent = pelicanIntent.take;
/** 开着的作品页订阅请求；返回退订函数（给 useEffect 的清理用） */
export const subscribePelicanIntent = pelicanIntent.subscribe;
export const clearPelicanIntent = pelicanIntent.clear;
