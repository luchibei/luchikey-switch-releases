import { createPayloadIntent } from "../../pageIntent";
import { navigateInApp } from "../../appNavigation";

export const renewGroupIntent = createPayloadIntent<number>();

/** 从首页订阅到期提醒直达钱包页并打开对应分组的续费弹窗 */
export function requestRenewSubscription(groupId: number): void {
  if (!Number.isFinite(groupId) || groupId <= 0) return;
  renewGroupIntent.request(groupId);
  navigateInApp("lkWallet");
}
