import type { TFunction } from "i18next";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import type { ErrorRequestDetail } from "@/lib/api/relayUsage";
import { TICKET_BODY_MAX, TICKET_TITLE_MAX } from "@/lib/api/relayTickets";

/** 提交工单时预先填好的内容（从失败的请求、订单过来） */
export interface TicketPrefill {
  title: string;
  body: string;
  /**
   * 想选的分类（管理员配的分类名，比如「API 使用问题」「账户与充值」）：只有网关的分类里
   * 有它（不分大小写）时才选上，没有就留空让用户自己选。
   */
  category?: string;
}

/** 错误原文最多带多少字进工单（太长的截掉，客服用请求 ID 能查到全文） */
const MESSAGE_EXCERPT = 500;

const clip = (text: string, max: number) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
};

const line = (label: string, value: string | number | null | undefined) =>
  value === null || value === undefined || value === ""
    ? null
    : `${label}: ${value}`;

/** 从一条失败的请求开工单：标题写模型和状态码，正文带上请求 ID、Key、时间和错误摘要 */
export function draftFromFailedRequest(
  t: TFunction,
  error: Pick<
    ErrorRequestDetail,
    | "model"
    | "statusCode"
    | "requestId"
    | "keyName"
    | "endpoint"
    | "createdAt"
    | "message"
  >,
): TicketPrefill {
  const model = error.model?.trim() || error.endpoint?.trim() || "—";
  const body = [
    line(t("luchikey.tickets.prefill.model"), model),
    line(t("luchikey.tickets.prefill.status"), error.statusCode),
    line(t("luchikey.tickets.prefill.requestId"), error.requestId),
    line(t("luchikey.tickets.prefill.key"), error.keyName),
    line(t("luchikey.tickets.prefill.endpoint"), error.endpoint),
    line(t("luchikey.tickets.prefill.time"), error.createdAt),
    line(
      t("luchikey.tickets.prefill.message"),
      error.message ? clip(error.message.trim(), MESSAGE_EXCERPT) : null,
    ),
    "",
    t("luchikey.tickets.prefill.describe"),
  ].filter((item): item is string => item !== null);
  return {
    title: clip(
      t("luchikey.tickets.prefill.requestTitle", {
        model,
        status: error.statusCode,
      }),
      TICKET_TITLE_MAX,
    ),
    body: clip(body.join("\n"), TICKET_BODY_MAX),
    category: t("luchikey.tickets.prefill.apiCategory"),
  };
}

/** 订单工单的两种：「开票 / 售后」（invoice）和「问题反馈」（problem） */
export type OrderTicketKind = "invoice" | "problem";

/**
 * 从一笔订单开工单。开哪种由调用方定（订单列表按订单状态选一次，按钮上的字和这里的标题、
 * 正文用同一个），这里不再自己看状态。正文带上订单 ID、订单号、金额、付款方式和时间
 * （控制台这里的正文丢了，这里补上）。
 */
export function draftFromOrder(
  t: TFunction,
  order: Pick<
    PaymentOrder,
    | "id"
    | "outTradeNo"
    | "amount"
    | "payAmount"
    | "currency"
    | "paymentType"
    | "status"
    | "createdAt"
  >,
  kind: OrderTicketKind,
  payment: { method: string; amount: string },
): TicketPrefill {
  const invoice = kind === "invoice";
  const number = order.outTradeNo || `#${order.id}`;
  const body = [
    line(t("luchikey.tickets.prefill.orderId"), `#${order.id}`),
    line(t("luchikey.tickets.prefill.orderNo"), order.outTradeNo),
    line(t("luchikey.tickets.prefill.paid"), payment.amount),
    line(t("luchikey.tickets.prefill.method"), payment.method),
    line(t("luchikey.tickets.prefill.orderStatus"), order.status),
    line(t("luchikey.tickets.prefill.time"), order.createdAt),
    "",
    t(
      invoice
        ? "luchikey.tickets.prefill.invoiceAsk"
        : "luchikey.tickets.prefill.problemAsk",
    ),
  ].filter((item): item is string => item !== null);
  return {
    title: clip(
      t(
        invoice
          ? "luchikey.tickets.prefill.invoiceTitle"
          : "luchikey.tickets.prefill.problemTitle",
        { number },
      ),
      TICKET_TITLE_MAX,
    ),
    body: clip(body.join("\n"), TICKET_BODY_MAX),
    category: t("luchikey.tickets.prefill.billingCategory"),
  };
}

/** 选分类：想要的分类在网关的分类里（不分大小写）就用网关的写法，否则留空 */
export function matchCategory(
  wanted: string | undefined,
  categories: readonly string[],
): string {
  if (!wanted) return "";
  const target = wanted.trim().toLowerCase();
  return categories.find((item) => item.trim().toLowerCase() === target) ?? "";
}

/**
 * 正文里像不像贴了 API Key 或登录令牌（`sk-` 开头的长串、JWT）：提交前提醒一句（不拦）。
 * 不查长的十六进制串：USDT 的交易哈希就是那样，付款问题里本来就要贴。
 */
export function looksLikeSecret(text: string): boolean {
  return (
    /\bsk-[A-Za-z0-9_-]{16,}/.test(text) ||
    /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(
      text,
    )
  );
}
