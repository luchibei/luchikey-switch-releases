import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { INVOICES_MESSAGES } from "@/i18n/luchikeyInvoices";
import { PARITY_MESSAGES } from "@/i18n/luchikeyParity";
import type {
  Invoice,
  InvoiceOrder,
  InvoiceSummary,
} from "@/lib/api/relayInvoices";
import type { ShopBridgeOrder } from "@/lib/api/relayShopBridge";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const invoicesApi = vi.hoisted(() => ({
  summary: vi.fn(),
  list: vi.fn(),
  orders: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  updateHeader: vi.fn(),
  payFee: vi.fn(),
  cancel: vi.fn(),
  listProfiles: vi.fn(),
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
  deleteProfile: vi.fn(),
}));
const fetchShopBridgeOrders = vi.hoisted(() => vi.fn());
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const downloadInvoiceFile = vi.hoisted(() => vi.fn());
const openSavedInvoiceFile = vi.hoisted(() => vi.fn());
const account = vi.hoisted(() => ({
  signedIn: true,
  loading: false,
  status: {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchi.cc",
    user: { id: 1, email: "user@example.com", username: "demo" },
  },
  openLogin: vi.fn(),
  reportError: vi.fn(),
  watchRecharge: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayInvoices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayInvoices")>()),
  invoicesApi,
}));
vi.mock("@/lib/api/relayShopBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayShopBridge")>()),
  fetchShopBridgeOrders,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
  downloadInvoiceFile,
  openSavedInvoiceFile,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { InvoicesPage } from "@/components/luchikey/invoices/InvoicesPage";

const SUMMARY: InvoiceSummary = {
  enabled: true,
  maxOrders: 100,
  balance: 200,
  config: {
    startAt: "2026-12-19T22:27:00+08:00",
    shopStartAt: "2026-12-20T00:00:00+08:00",
    entities: ["永兴县闪匙互联网店（个体工商户）"],
    types: ["normal", "special"],
    taxOptions: [
      { label: "普票", feeRate: 0 },
      { label: "专票", feeRate: 5 },
    ],
    minAmount: 20,
    items: ["技术服务费"],
    cycleText: "2–3 个工作日",
    notice: "",
  },
};

const GW_ORDER: InvoiceOrder = {
  id: 101,
  outTradeNo: "LK20261220001",
  paymentType: "alipay",
  orderType: "balance",
  status: "COMPLETED",
  payAmount: 100,
  currency: "CNY",
  createdAt: "2026-12-20T02:00:00Z",
  paidAt: "2026-12-20T02:01:00Z",
  eligible: true,
  blockedReason: "",
  invoiceId: null,
  invoiceNo: null,
  invoiceStatus: null,
};

const SHOP_ORDER: ShopBridgeOrder = {
  orderNo: "DJ20261220001",
  createdAt: "2026-12-20T03:00:00Z",
  paidAt: "2026-12-20T03:01:00Z",
  status: "COMPLETED",
  currency: "CNY",
  totalAmount: 100,
  onlinePaidAmount: 100,
  walletPaidAmount: 0,
  refundedAmount: 0,
  hasRefundRecord: false,
  products: [
    {
      productId: 1,
      slug: "pro",
      title: "官方会员充值卡",
      quantity: 1,
      unitPrice: 100,
      skuName: null,
    },
  ],
  fulfillmentPayload: null,
  redemptionUrl: null,
  redemptionKind: null,
  invoiceEligible: true,
  invoiceBlockedReason: "",
  invoiceNo: null,
  invoiceStatus: null,
};

const ISSUED_INVOICE: Invoice = {
  id: 88,
  invoiceNo: "INV202612200001ABCD",
  sourceType: "gateway",
  status: "issued",
  type: "normal",
  entity: "永兴县闪匙互联网店（个体工商户）",
  taxLabel: "普票",
  feeRate: 0,
  orderAmount: 100,
  amount: 100,
  fee: 0,
  includeFee: false,
  feePaymentMode: "free",
  feePaymentOrderNo: null,
  feePaidAt: null,
  feeExpiresAt: null,
  feeRefundedAt: null,
  feeRefundStatus: "none",
  feeRefundRef: null,
  feeRefundNote: null,
  orderCount: 1,
  title: "测试科技有限公司",
  taxNo: "92431023MAK6M2X39B",
  itemName: "技术服务费",
  spec: "",
  unit: "",
  remark: "",
  officialNo: "264320000001",
  reason: "",
  files: ["pdf"],
  issuedAt: "2026-12-20T04:00:00Z",
  closedAt: null,
  createdAt: "2026-12-20T03:30:00Z",
  updatedAt: "2026-12-20T04:00:00Z",
  payUrl: null,
  qrCode: null,
  orders: [],
  externalOrders: [],
};

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle(
    "zh",
    "translation",
    { luchikey: { ...INVOICES_MESSAGES.zh, ...PARITY_MESSAGES.zh } },
    true,
    true,
  );
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue(account.status);
  invoicesApi.summary.mockReset().mockResolvedValue(SUMMARY);
  invoicesApi.list.mockReset().mockResolvedValue({
    items: [ISSUED_INVOICE],
    total: 1,
    page: 1,
    pageSize: 20,
    pages: 1,
  });
  invoicesApi.orders.mockReset().mockResolvedValue({
    items: [GW_ORDER],
    total: 1,
    page: 1,
    pageSize: 20,
    pages: 1,
  });
  invoicesApi.listProfiles.mockReset().mockResolvedValue([]);
  invoicesApi.create.mockReset();
  fetchShopBridgeOrders.mockReset().mockResolvedValue({
    items: [SHOP_ORDER],
    total: 1,
    page: 1,
    pageSize: 20,
    pages: 1,
  });
  downloadInvoiceFile.mockReset().mockResolvedValue({
    saved: true,
    path: "C:/Users/test/Downloads/invoice.pdf",
    filename: "invoice.pdf",
  });
  openSavedInvoiceFile.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

function renderPage() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <InvoicesPage />
    </QueryClientProvider>,
  );
}

describe("InvoicesPage", () => {
  it("clears selected orders whenever switching between gateway and shop sources", async () => {
    const user = userEvent.setup();
    renderPage();

    const checkbox = await screen.findByRole("checkbox", {
      name: "LK20261220001",
    });
    await user.click(checkbox);

    const mergeBar = await screen.findByTestId("lk-invoice-merge-bar");
    expect(mergeBar).toHaveTextContent("已选 1 笔");

    // 切到官方代充来源：必须清空已选站内订单，避免跨源混选
    await user.click(
      screen.getByRole("button", { name: /官方代充（普票 7%/ }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("lk-invoice-merge-bar")).toBeNull(),
    );
    expect(await screen.findByText("官方会员充值卡")).toBeInTheDocument();
  });

  it("reuses Idempotency-Key across network timeout retries, rotates on business refusal, and preserves form & error across summary refetch", async () => {
    const user = userEvent.setup();
    // Return a fresh summary object on every refetch (new entities/items arrays, mimicking Zod transform)
    invoicesApi.summary.mockImplementation(async () => ({
      ...SUMMARY,
      config: {
        ...SUMMARY.config,
        entities: [...SUMMARY.config.entities],
        items: [...SUMMARY.config.items],
      },
    }));
    invoicesApi.create
      .mockRejectedValueOnce({ kind: "timeout", message: "network timeout" })
      .mockRejectedValueOnce({
        kind: "conflict",
        reason: "INVOICE_QUOTE_CHANGED",
        metadata: { amount: "100.00", fee: "0.00" },
        message: "quote changed",
      })
      .mockResolvedValueOnce({ ...ISSUED_INVOICE, status: "pending" });

    renderPage();
    await user.click(
      await screen.findByRole("checkbox", { name: "LK20261220001" }),
    );
    await user.click(screen.getByRole("button", { name: "合并开票" }));

    const dialog = await screen.findByTestId("lk-invoice-apply-dialog");
    const titleInput = within(dialog).getByLabelText(/发票抬头/);
    await user.type(titleInput, "测试科技有限公司");

    const submitBtn = within(dialog).getByRole("button", { name: "提交审核" });

    // 第 1 次提交：遇到 timeout，保留幂等键
    await user.click(submitBtn);
    await waitFor(() => expect(invoicesApi.create).toHaveBeenCalledTimes(1));
    const key1 = invoicesApi.create.mock.calls[0][0].idempotencyKey;
    expect(key1).toMatch(/^[0-9a-f-]{36}$/i);

    // 第 2 次重试：必须复用 key1；服务端返回业务拒单 INVOICE_QUOTE_CHANGED，轮换幂等键并触发 summary refetch
    await user.click(submitBtn);
    await waitFor(() => expect(invoicesApi.create).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(invoicesApi.summary.mock.calls.length).toBeGreaterThanOrEqual(2),
    );
    const key2 = invoicesApi.create.mock.calls[1][0].idempotencyKey;
    expect(key2).toBe(key1);
    // summary 重拉后表单抬头与错误提示都必须保留，不得清空
    expect(within(dialog).getByRole("alert")).toHaveTextContent("100.00");
    expect(titleInput).toHaveValue("测试科技有限公司");

    // 第 3 次提交：必须使用新生成的 key3
    await user.click(submitBtn);
    await waitFor(() => expect(invoicesApi.create).toHaveBeenCalledTimes(3));
    const key3 = invoicesApi.create.mock.calls[2][0].idempotencyKey;
    expect(key3).not.toBe(key1);
    expect(key3).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("keeps history readable and PDF downloadable when invoice switch is closed, and uses relay_open_saved_invoice_file", async () => {
    const user = userEvent.setup();
    invoicesApi.summary.mockResolvedValue({ ...SUMMARY, enabled: false });
    renderPage();

    expect(
      await screen.findByText(/当前暂不开放新的开票申请/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "申请开票" })).toBeNull();

    const downloadBtn = await screen.findByRole("button", { name: "下载 PDF" });
    await user.click(downloadBtn);
    await waitFor(() =>
      expect(downloadInvoiceFile).toHaveBeenCalledWith(88, "pdf"),
    );
    expect(toast.success).toHaveBeenCalled();

    const toastOpts = toast.success.mock.calls[0]?.[1] as {
      action?: { onClick: () => void };
      cancel?: { onClick: () => void };
    };
    toastOpts.action?.onClick();
    toastOpts.cancel?.onClick();
    await waitFor(() => {
      expect(openSavedInvoiceFile).toHaveBeenCalledWith(
        "C:/Users/test/Downloads/invoice.pdf",
        false,
      );
      expect(openSavedInvoiceFile).toHaveBeenCalledWith(
        "C:/Users/test/Downloads/invoice.pdf",
        true,
      );
    });
  });
});
