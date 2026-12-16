import { z } from "zod";
import { bool, num, optionalStr, relayCall, str } from "./relayGateway";

const VALID_TRADE = /^[A-Za-z0-9_-]{1,64}$/;

export interface CryptoCheckout {
  orderId: number;
  outTradeNo: string;
  status: string;
  network: string;
  crypto: string;
  address: string;
  cryptoAmount: string;
  fiatAmount: string;
  currency: string;
  expiresAt: string;
  confirming: boolean;
  transactionHash: string | null;
  networkStatus: string | null;
}

const CryptoCheckoutSchema = z
  .object({
    order_id: num(),
    out_trade_no: str(),
    status: str(),
    network: str(),
    crypto: str(),
    address: str(),
    crypto_amount: str(),
    fiat_amount: str(),
    currency: str("CNY"),
    expires_at: str(),
    confirming: bool(false),
    transaction_hash: optionalStr(),
    network_status: optionalStr(),
  })
  .transform(
    (d): CryptoCheckout => ({
      orderId: d.order_id,
      outTradeNo: d.out_trade_no,
      status: d.status,
      network: d.network,
      crypto: d.crypto,
      address: d.address,
      cryptoAmount: d.crypto_amount,
      fiatAmount: d.fiat_amount,
      currency: d.currency,
      expiresAt: d.expires_at,
      confirming: d.confirming,
      transactionHash: d.transaction_hash,
      networkStatus: d.network_status,
    }),
  );

export function isValidCryptoTradeNo(outTradeNo: string): boolean {
  return VALID_TRADE.test(outTradeNo);
}

/**
 * 查询嵌入式 BEpusdt 订单收款详情（GET /payment/crypto/{trade}）。
 * 外部收银台单会返回 404 ORDER_NOT_FOUND，由调用方回退到 payUrl；单号不合法时不发请求。
 */
export async function fetchCryptoCheckout(
  outTradeNo: string,
): Promise<CryptoCheckout | null> {
  if (!isValidCryptoTradeNo(outTradeNo)) return null;
  return relayCall("payment.crypto", CryptoCheckoutSchema, {
    path: { trade: outTradeNo },
  });
}
