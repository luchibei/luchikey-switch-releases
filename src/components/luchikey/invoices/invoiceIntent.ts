import type { InvoiceSourceType } from "@/lib/api/relayInvoices";
import { navigateInApp } from "../appNavigation";
import { createPayloadIntent } from "../pageIntent";

/** 从「我的订单」或「商店订单」跳转到自助开票页的深链意图 */
export interface InvoiceDeepLink {
  source?: InvoiceSourceType;
  orderId?: number;
  orderNo?: string;
  invoiceId?: number;
  invoiceNo?: string;
}

const invoiceIntent = createPayloadIntent<InvoiceDeepLink>();

/** 打开自助开票页，可选携带来源与预选订单或目标发票；经过 App 的跳页保护 */
export function openInvoicesPage(payload?: InvoiceDeepLink): boolean {
  if (
    payload &&
    (payload.source ||
      payload.orderId ||
      payload.orderNo ||
      payload.invoiceId ||
      payload.invoiceNo)
  ) {
    invoiceIntent.request(payload);
  }
  return navigateInApp("lkInvoices");
}

export const takeInvoiceIntent = invoiceIntent.take;
export const subscribeInvoiceIntent = invoiceIntent.subscribe;
export const clearInvoiceIntent = invoiceIntent.clear;
