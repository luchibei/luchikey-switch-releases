import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
const support = vi.hoisted(() => ({
  enabled: true,
  openTickets: vi.fn(),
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
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));
vi.mock("@/components/luchikey/wallet/payment/QrCode", () => ({
  QrCode: ({ text, label }: { text: string; label: string }) => (
    <div data-testid="mock-qr" aria-label={label}>
      {text}
    </div>
  ),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { InvoicesPage } from "@/components/luchikey/invoices/InvoicesPage";
import { InvoiceEditDialog } from "@/components/luchikey/invoices/InvoiceEditDialog";
import { InvoiceFeePayDialog } from "@/components/luchikey/invoices/InvoiceFeePayDialog";
import { InvoiceProfilesDialog } from "@/components/luchikey/invoices/InvoiceProfilesDialog";
import { openInvoicesPage } from "@/components/luchikey/invoices/invoiceIntent";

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
  paymentFeeAmount: 0,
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
  invoicesApi.createProfile.mockReset();
  invoicesApi.updateProfile.mockReset();
  invoicesApi.deleteProfile.mockReset();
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
  invoicesApi.payFee.mockReset();
  invoicesApi.get.mockReset();
  invoicesApi.cancel.mockReset();
  support.enabled = true;
  support.openTickets.mockReset();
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

    // 切到官方代充来源：必须清空已选站内订单，避免跨源混选（UX-17 短标签 + 旁侧费率说明）
    await user.click(screen.getByRole("button", { name: "官方代充" }));
    expect(screen.getByText(/官方代充（普票 7%/)).toBeInTheDocument();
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
    await user.clear(titleInput);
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

  it("renders submit-ticket shortcut on before_start blocked orders and opens prefilled ticket", async () => {
    const user = userEvent.setup();
    invoicesApi.orders.mockResolvedValue({
      items: [
        {
          ...GW_ORDER,
          id: 202,
          outTradeNo: "LK20250101001",
          eligible: false,
          blockedReason: "before_start",
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    renderPage();

    const ticketBtn = await screen.findByRole("button", { name: "提交工单" });
    await user.click(ticketBtn);
    expect(support.openTickets).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining("LK20250101001"),
        body: expect.stringContaining("LK20250101001"),
      }),
    );
  });

  it("opens invoice detail directly via invoiceId deep link and surfaces real errors", async () => {
    invoicesApi.get.mockResolvedValue({
      ...ISSUED_INVOICE,
      id: 99,
      invoiceNo: "INV202612209999",
      feeRefundStatus: "manual_required",
      feeRefundNote:
        "[lock_release_pending:invoice_cancelled] auto refund failed",
    });
    openInvoicesPage({ invoiceId: 99, invoiceNo: "INV202612209999" });
    renderPage();

    const detail = await screen.findByTestId("lk-invoice-detail-dialog");
    expect(
      within(detail).getAllByText("INV202612209999").length,
    ).toBeGreaterThan(0);
    expect(
      within(detail).getByText(/自动退款失败，已转人工处理/),
    ).toBeInTheDocument();
    expect(within(detail).queryByText(/lock_release_pending/)).toBeNull();
    expect(
      within(detail).getByRole("button", { name: "复制申请单号" }),
    ).toBeInTheDocument();
  });

  it("clamps invoice page back to page 1 when cancelling/filtering shrinks totalPages", async () => {
    const user = userEvent.setup();
    invoicesApi.list
      .mockResolvedValueOnce({
        items: [ISSUED_INVOICE],
        total: 25,
        page: 1,
        pageSize: 20,
        pages: 2,
      })
      .mockResolvedValueOnce({
        items: [{ ...ISSUED_INVOICE, id: 89, invoiceNo: "INV-P2" }],
        total: 21,
        page: 2,
        pageSize: 20,
        pages: 2,
      })
      .mockResolvedValue({
        items: [ISSUED_INVOICE],
        total: 1,
        page: 1,
        pageSize: 20,
        pages: 1,
      });

    renderPage();
    await user.click(await screen.findByRole("button", { name: "下一页" }));
    await waitFor(() => expect(screen.getByText("INV-P2")).toBeInTheDocument());

    // Refresh now returns only 1 total page -> invoicePage clamps from 2 to 1
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() =>
      expect(invoicesApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1 }),
      ),
    );
  });

  it("resets title/taxNo when InvoiceApplyDialog reopens without default profile or history and shows CNY 1:1 balance fee explanation", async () => {
    const user = userEvent.setup();
    invoicesApi.list.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      pages: 0,
    });
    renderPage();

    await user.click(
      await screen.findByRole("checkbox", { name: "LK20261220001" }),
    );
    await user.click(screen.getByRole("button", { name: "合并开票" }));
    const dialog1 = await screen.findByTestId("lk-invoice-apply-dialog");
    await user.type(within(dialog1).getByLabelText(/发票抬头/), "临时抬头");
    // Switch to special invoice -> fee shown in CNY with ¥1 = $1 balance conversion explanation (P0-3b)
    await user.click(within(dialog1).getByRole("button", { name: /专用发票/ }));
    expect(within(dialog1).getAllByText(/¥5\.00/).length).toBeGreaterThan(0);
    expect(within(dialog1).getByText(/¥1 = \$1/)).toBeInTheDocument();
    expect(
      within(dialog1).getByText(/\$200\.00 → \$195\.00/),
    ).toBeInTheDocument();
    // Close and reopen: title must be reset
    await user.click(
      within(dialog1).getByRole("button", { name: /取消|cancel/i }),
    );
    await user.click(screen.getByRole("button", { name: "合并开票" }));
    const dialog2 = await screen.findByTestId("lk-invoice-apply-dialog");
    expect(within(dialog2).getByLabelText(/发票抬头/)).toHaveValue("");
  });

  it("auto-invokes idempotent payFee on open when awaiting_fee_payment lacks QR/payUrl and omits live region from 1s countdown", async () => {
    const awaitingInvoice: Invoice = {
      ...ISSUED_INVOICE,
      id: 77,
      status: "awaiting_fee_payment",
      sourceType: "shop",
      fee: 7,
      feeRate: 7,
      feePaymentMode: "direct",
      feeExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      payUrl: null,
      qrCode: null,
    };
    invoicesApi.payFee.mockResolvedValue({
      ...awaitingInvoice,
      payUrl: "https://sub2api.luchi.cc/pay/fee/77",
      qrCode: "https://qr.alipay.com/bax12345",
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <InvoiceFeePayDialog
          invoice={awaitingInvoice}
          onClose={vi.fn()}
          onPaid={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(invoicesApi.payFee).toHaveBeenCalledWith(77));
    expect(invoicesApi.payFee).toHaveBeenCalledTimes(1);
    const dialog = screen.getByTestId("lk-invoice-fee-pay-dialog");
    expect(within(dialog).getByTestId("mock-qr")).toHaveTextContent(
      "https://qr.alipay.com/bax12345",
    );
    const countdown = within(dialog).getByText(/支付剩余时间/);
    expect(countdown).not.toHaveAttribute("role", "status");
    expect(countdown).not.toHaveAttribute("aria-live");
  });

  it("drops stale cross-invoice poll responses in InvoiceFeePayDialog", async () => {
    const user = userEvent.setup();
    let resolveSlowPoll: (inv: Invoice) => void = () => undefined;
    invoicesApi.get.mockImplementation(
      () =>
        new Promise<Invoice>((resolve) => {
          resolveSlowPoll = resolve;
        }),
    );
    const invoiceA: Invoice = {
      ...ISSUED_INVOICE,
      id: 71,
      invoiceNo: "INV-A",
      status: "awaiting_fee_payment",
      sourceType: "shop",
      fee: 7,
      feeRate: 7,
      feePaymentMode: "direct",
      feeExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      payUrl: "https://sub2api.luchi.cc/pay/fee/71",
      qrCode: "https://qr.alipay.com/71",
    };
    const invoiceB: Invoice = {
      ...invoiceA,
      id: 72,
      invoiceNo: "INV-B",
      payUrl: "https://sub2api.luchi.cc/pay/fee/72",
      qrCode: "https://qr.alipay.com/72",
    };
    const onPaid = vi.fn();
    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <InvoiceFeePayDialog
          invoice={invoiceA}
          onClose={vi.fn()}
          onPaid={onPaid}
        />
      </QueryClientProvider>,
    );

    const dialog = screen.getByTestId("lk-invoice-fee-pay-dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "我已支付，检查状态" }),
    );
    expect(invoicesApi.get).toHaveBeenCalledWith(71);

    // Switch dialog to invoice B while poll for A is still in flight
    rerender(
      <QueryClientProvider client={client}>
        <InvoiceFeePayDialog
          invoice={invoiceB}
          onClose={vi.fn()}
          onPaid={onPaid}
        />
      </QueryClientProvider>,
    );
    resolveSlowPoll({ ...invoiceA, status: "pending" });
    await Promise.resolve();
    await Promise.resolve();
    expect(onPaid).not.toHaveBeenCalled();
    expect(within(dialog).getByText("INV-B")).toBeInTheDocument();
  });

  it("renders a widened w-[220px] invoice_no search input to prevent placeholder clipping", async () => {
    const user = userEvent.setup();
    renderPage();

    const searchInput = await screen.findByLabelText("按申请单号搜索");
    expect(searchInput.className).toContain("w-[220px]");
    expect(searchInput.className).not.toContain("w-[180px]");

    await user.type(searchInput, "INV20261220");
    await waitFor(() =>
      expect(invoicesApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ invoiceNo: "INV20261220" }),
      ),
    );
  });

  it("clears the latest-invoice prefill notice when user manually edits header title", async () => {
    const user = userEvent.setup();
    invoicesApi.listProfiles.mockResolvedValue([]);
    invoicesApi.list.mockResolvedValue({
      items: [ISSUED_INVOICE],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    renderPage();

    await user.click(await screen.findByRole("button", { name: "申请开票" }));
    const dialog = await screen.findByTestId("lk-invoice-apply-dialog");
    expect(
      await within(dialog).findByTestId("lk-invoice-prefilled-latest"),
    ).toBeInTheDocument();

    const titleInput = within(dialog).getByLabelText(/发票抬头/);
    await user.clear(titleInput);
    await user.type(titleInput, "新公司有限公司");
    expect(
      within(dialog).queryByTestId("lk-invoice-prefilled-latest"),
    ).not.toBeInTheDocument();
  });

  it("closes open apply dialog and resets state when switching accounts", async () => {
    const user = userEvent.setup();
    account.status.user.id = 1;
    try {
      const client = createTestQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={client}>
          <InvoicesPage />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByRole("button", { name: "申请开票" }));
      expect(
        await screen.findByTestId("lk-invoice-apply-dialog"),
      ).toBeInTheDocument();

      account.status = {
        ...account.status,
        user: { ...account.status.user, id: 2 },
      };
      rerender(
        <QueryClientProvider client={client}>
          <InvoicesPage />
        </QueryClientProvider>,
      );

      await waitFor(() =>
        expect(
          screen.queryByTestId("lk-invoice-apply-dialog"),
        ).not.toBeInTheDocument(),
      );
    } finally {
      account.status = {
        ...account.status,
        user: { ...account.status.user, id: 1 },
      };
    }
  });

  it("resets InvoiceProfilesDialog editing state when closed via the Close button", async () => {
    const user = userEvent.setup();
    invoicesApi.listProfiles.mockResolvedValue([]);
    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <InvoiceProfilesDialog open onOpenChange={() => undefined} />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-invoice-profiles-dialog");
    await user.click(within(dialog).getByRole("button", { name: "新增抬头" }));
    expect(within(dialog).getByLabelText(/发票抬头/)).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("button", { name: "common.close" }),
    );
    rerender(
      <QueryClientProvider client={client}>
        <InvoiceProfilesDialog open={false} onOpenChange={() => undefined} />
      </QueryClientProvider>,
    );
    rerender(
      <QueryClientProvider client={client}>
        <InvoiceProfilesDialog open onOpenChange={() => undefined} />
      </QueryClientProvider>,
    );

    const reopened = await screen.findByTestId("lk-invoice-profiles-dialog");
    expect(
      within(reopened).queryByLabelText(/发票抬头/),
    ).not.toBeInTheDocument();
  });

  it("drops stale InvoiceEditDialog completion after switching to another invoice", async () => {
    const user = userEvent.setup();
    let resolveUpdate!: (inv: Invoice) => void;
    invoicesApi.updateHeader.mockImplementationOnce(
      () =>
        new Promise<Invoice>((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const invA: Invoice = {
      ...ISSUED_INVOICE,
      id: 81,
      status: "pending",
      title: "甲公司",
    };
    const invB: Invoice = {
      ...ISSUED_INVOICE,
      id: 82,
      status: "pending",
      title: "乙公司",
    };
    const onUpdated = vi.fn();
    const onClose = vi.fn();
    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <InvoiceEditDialog
          invoice={invA}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-invoice-edit-dialog");
    await user.click(
      within(dialog).getByRole("button", { name: /保存修改|保存/ }),
    );
    expect(invoicesApi.updateHeader).toHaveBeenCalledWith(
      81,
      expect.objectContaining({ title: "甲公司" }),
    );

    rerender(
      <QueryClientProvider client={client}>
        <InvoiceEditDialog
          invoice={invB}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      </QueryClientProvider>,
    );
    resolveUpdate({ ...invA, title: "甲公司-新" });
    await Promise.resolve();
    await Promise.resolve();

    expect(onUpdated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(within(dialog).getByLabelText(/发票抬头/)).toHaveValue("乙公司");
  });

  it("renders shop_end_at cutoff notice (upcoming & ended) and paymentFeeAmount on shop tab", async () => {
    const user = userEvent.setup();
    const futureCutoff = "2099-01-01T00:00:00+08:00";
    invoicesApi.summary.mockResolvedValueOnce({
      ...SUMMARY,
      config: { ...SUMMARY.config, shopEndAt: futureCutoff },
    });
    fetchShopBridgeOrders.mockResolvedValueOnce({
      items: [
        {
          ...SHOP_ORDER,
          paymentFeeAmount: 2.5,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    const { unmount } = renderPage();
    await user.click(await screen.findByRole("button", { name: "官方代充" }));
    const upcomingBanner = await screen.findByTestId(
      "lk-invoice-shop-end-at-banner",
    );
    expect(upcomingBanner).toHaveTextContent("不含");
    expect(await screen.findByText(/含支付渠道费 ¥2\.50/)).toBeInTheDocument();
    unmount();

    const pastCutoff = "2020-01-01T00:00:00+08:00";
    invoicesApi.summary.mockResolvedValueOnce({
      ...SUMMARY,
      config: { ...SUMMARY.config, shopEndAt: pastCutoff },
    });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "官方代充" }));
    const endedBanner = await screen.findByTestId(
      "lk-invoice-shop-end-at-banner",
    );
    expect(endedBanner).toHaveTextContent("已于");
  });

  it("shows emptySearch copy instead of empty list copy when invoice_no search returns no rows", async () => {
    const user = userEvent.setup();
    invoicesApi.list.mockImplementation(async (q?: { invoiceNo?: string }) =>
      q?.invoiceNo
        ? { items: [], total: 0, page: 1, pageSize: 20, pages: 1 }
        : {
            items: [ISSUED_INVOICE],
            total: 1,
            page: 1,
            pageSize: 20,
            pages: 1,
          },
    );
    renderPage();
    const searchInput = await screen.findByLabelText("按申请单号搜索");
    await user.type(searchInput, "INV-NO-MATCH");
    expect(
      await screen.findByText("没有找到匹配的开票记录"),
    ).toBeInTheDocument();
    expect(screen.queryByText("暂无开票记录")).not.toBeInTheDocument();
  });

  it("refreshes invoice queries on window focus with 15s throttle", async () => {
    renderPage();
    await screen.findByText("INV202612200001ABCD");
    const callsAfterMount = invoicesApi.list.mock.calls.length;

    const nowSpy = vi.spyOn(Date, "now");
    const base = 1_766_600_000_000;
    nowSpy.mockReturnValue(base);
    fireEvent(window, new Event("focus"));
    await waitFor(() =>
      expect(invoicesApi.list.mock.calls.length).toBeGreaterThan(
        callsAfterMount,
      ),
    );
    const callsAfterFirstFocus = invoicesApi.list.mock.calls.length;

    // Second focus within 15s should be throttled
    nowSpy.mockReturnValue(base + 5_000);
    fireEvent(window, new Event("focus"));
    await new Promise((r) => setTimeout(r, 30));
    expect(invoicesApi.list.mock.calls.length).toBe(callsAfterFirstFocus);

    // Focus after 15s should trigger another refresh
    nowSpy.mockReturnValue(base + 16_000);
    fireEvent(window, new Event("focus"));
    await waitFor(() =>
      expect(invoicesApi.list.mock.calls.length).toBeGreaterThan(
        callsAfterFirstFocus,
      ),
    );
    nowSpy.mockRestore();
  });

  it("blocks synchronous duplicate submissions in InvoiceProfilesDialog create/update", async () => {
    const user = userEvent.setup();
    let resolveCreate!: (val: unknown) => void;
    invoicesApi.createProfile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <InvoiceProfilesDialog open onOpenChange={() => undefined} />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-invoice-profiles-dialog");
    await user.click(within(dialog).getByRole("button", { name: "新增抬头" }));
    const titleInput = within(dialog).getByLabelText(/发票抬头/);
    await user.type(titleInput, "并发测试公司");

    const form = titleInput.closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(invoicesApi.createProfile).toHaveBeenCalledTimes(1);

    resolveCreate({
      id: 1,
      title: "并发测试公司",
      taxNo: "",
      isDefault: true,
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
    });
    await waitFor(() =>
      expect(
        within(dialog).queryByLabelText(/发票抬头/),
      ).not.toBeInTheDocument(),
    );
  });

  it("prevents overlapping polls via in-flight mutex and stops on terminal 404 in InvoiceFeePayDialog", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      shouldAdvanceTime: true,
    });
    try {
      let resolveSlow!: (inv: Invoice) => void;
      invoicesApi.get.mockImplementationOnce(
        () =>
          new Promise<Invoice>((resolve) => {
            resolveSlow = resolve;
          }),
      );
      const awaitingInvoice: Invoice = {
        ...ISSUED_INVOICE,
        id: 88,
        invoiceNo: "INV-MUTEX",
        status: "awaiting_fee_payment",
        sourceType: "shop",
        fee: 7,
        feeRate: 7,
        feePaymentMode: "direct",
        feeExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        payUrl: "https://sub2api.luchi.cc/pay/fee/88",
        qrCode: "https://qr.alipay.com/88",
      };
      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <InvoiceFeePayDialog
            invoice={awaitingInvoice}
            onClose={vi.fn()}
            onPaid={vi.fn()}
          />
        </QueryClientProvider>,
      );

      // Trigger first automatic poll at 5s (stays in-flight)
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      expect(invoicesApi.get).toHaveBeenCalledTimes(1);

      // Advancing further while first call is pending must NOT fire another overlapping request
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(invoicesApi.get).toHaveBeenCalledTimes(1);

      // Finish first call, then return terminal 404 on next poll -> polling must stop
      invoicesApi.get.mockRejectedValueOnce({
        kind: "notFound",
        status: 404,
        message: "invoice not found",
      });
      await act(async () => {
        resolveSlow(awaitingInvoice);
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      await waitFor(() => expect(invoicesApi.get).toHaveBeenCalledTimes(2));

      // No more polls after terminal 404
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(invoicesApi.get).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("backs off on 429 retryAfter in InvoiceFeePayDialog", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      shouldAdvanceTime: true,
    });
    try {
      invoicesApi.get
        .mockRejectedValueOnce({
          kind: "rateLimited",
          status: 429,
          retryAfter: 20,
          message: "too many requests",
        })
        .mockResolvedValue({
          ...ISSUED_INVOICE,
          id: 89,
          invoiceNo: "INV-429",
          status: "awaiting_fee_payment",
          sourceType: "shop",
          fee: 7,
          feeRate: 7,
          feePaymentMode: "direct",
          feeExpiresAt: null,
          payUrl: "https://sub2api.luchi.cc/pay/fee/89",
          qrCode: "https://qr.alipay.com/89",
        });
      const awaitingInvoice: Invoice = {
        ...ISSUED_INVOICE,
        id: 89,
        invoiceNo: "INV-429",
        status: "awaiting_fee_payment",
        sourceType: "shop",
        fee: 7,
        feeRate: 7,
        feePaymentMode: "direct",
        feeExpiresAt: null,
        payUrl: "https://sub2api.luchi.cc/pay/fee/89",
        qrCode: "https://qr.alipay.com/89",
      };
      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <InvoiceFeePayDialog
            invoice={awaitingInvoice}
            onClose={vi.fn()}
            onPaid={vi.fn()}
          />
        </QueryClientProvider>,
      );

      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      await waitFor(() => expect(invoicesApi.get).toHaveBeenCalledTimes(1));

      // Must wait 20s retryAfter before next poll (15s is too early)
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(invoicesApi.get).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      await waitFor(() => expect(invoicesApi.get).toHaveBeenCalledTimes(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it("awaits overlapping background poll when user clicks check status manually and surfaces transient errors", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      shouldAdvanceTime: true,
    });
    const user = userEvent.setup();
    try {
      let rejectPoll!: (err: unknown) => void;
      invoicesApi.get.mockImplementationOnce(
        () =>
          new Promise<Invoice>((_resolve, reject) => {
            rejectPoll = reject;
          }),
      );
      const awaitingInvoice: Invoice = {
        ...ISSUED_INVOICE,
        id: 93,
        invoiceNo: "INV-OVERLAP",
        status: "awaiting_fee_payment",
        sourceType: "shop",
        fee: 7,
        feeRate: 7,
        feePaymentMode: "direct",
        feeExpiresAt: null,
        payUrl: "https://sub2api.luchi.cc/pay/fee/93",
        qrCode: "https://qr.alipay.com/93",
      };
      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <InvoiceFeePayDialog
            invoice={awaitingInvoice}
            onClose={vi.fn()}
            onPaid={vi.fn()}
          />
        </QueryClientProvider>,
      );

      // Kick off silent background poll at 5s
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      expect(invoicesApi.get).toHaveBeenCalledTimes(1);

      const dialog = screen.getByTestId("lk-invoice-fee-pay-dialog");
      // Click manual check while background poll is still in flight
      await user.click(
        within(dialog).getByRole("button", { name: "我已支付，检查状态" }),
      );
      expect(invoicesApi.get).toHaveBeenCalledTimes(1);
      expect(
        within(dialog).getByRole("button", { name: /正在查询/ }),
      ).toBeDisabled();

      // Background poll fails with transient 500 -> manual click must surface error and clear spinner
      await act(async () => {
        rejectPoll({
          kind: "serverError",
          status: 500,
          message: "temporary failure",
        });
      });
      await waitFor(() =>
        expect(within(dialog).getByRole("alert")).toBeInTheDocument(),
      );
      expect(
        within(dialog).getByRole("button", { name: "我已支付，检查状态" }),
      ).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });
});
