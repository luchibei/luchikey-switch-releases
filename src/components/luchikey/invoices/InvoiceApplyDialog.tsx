import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  Info,
  ReceiptText,
  X,
} from "lucide-react";
import {
  ChipGroup,
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FieldError,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  INVOICE_PROFILES_MAX,
  SHOP_DIRECT_FEE_MIN_CNY,
  calcInvoiceQuote,
  invoicesApi,
  type Invoice,
  type InvoiceOrder,
  type InvoiceProfile,
  type InvoiceSourceType,
  type InvoiceSummary,
  type InvoiceType,
} from "@/lib/api/relayInvoices";
import {
  fetchShopBridgeOrders,
  type ShopBridgeOrder,
} from "@/lib/api/relayShopBridge";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import {
  formatCny,
  isInvoiceBusinessRefusal,
  isValidTaxNo,
  normalizeInvoiceTitle,
  normalizeTaxNo,
  parsePastedInvoiceHeader,
  runeLength,
} from "./invoiceFormat";
import {
  invoiceQueryKeys,
  useInvoiceOrders,
  useInvoiceProfiles,
  useShopBridgeOrders,
} from "./invoiceQueries";

export interface SelectedApplyOrder {
  key: string;
  gatewayId?: number;
  shopOrderNo?: string;
  label: string;
  amount: number;
  paidAt?: string | null;
}

export function fromGatewayOrder(order: InvoiceOrder): SelectedApplyOrder {
  return {
    key: `gw:${order.id}`,
    gatewayId: order.id,
    label: order.outTradeNo || `#${order.id}`,
    amount: order.payAmount,
    paidAt: order.paidAt ?? order.createdAt,
  };
}

export function fromShopOrder(order: ShopBridgeOrder): SelectedApplyOrder {
  return {
    key: `shop:${order.orderNo}`,
    shopOrderNo: order.orderNo,
    label: order.orderNo,
    amount: order.totalAmount,
    paidAt: order.paidAt ?? order.createdAt,
  };
}

export interface InvoiceSubmitAttempt {
  fingerprint: string;
  key: string;
}

/**
 * 为同一份序列化载荷保持同一个 UUID 幂等键（供网络超时重发复用）；
 * 载荷发生变化时生成新 UUID。
 */
export function resolveInvoiceIdempotencyAttempt(
  prev: InvoiceSubmitAttempt | null,
  fingerprint: string,
  makeKey: () => string = () => crypto.randomUUID(),
): InvoiceSubmitAttempt {
  if (prev && prev.fingerprint === fingerprint) {
    return prev;
  }
  return { fingerprint, key: makeKey() };
}

export interface SubmittedInvoiceOrders {
  source: InvoiceSourceType;
  gatewayIds?: number[];
  shopOrderNos?: string[];
}

interface InvoiceApplyDialogProps {
  open: boolean;
  source: InvoiceSourceType;
  summary: InvoiceSummary;
  initialOrders: readonly SelectedApplyOrder[];
  /** 最近一条历史发票：无默认常用抬头时自动沿用其抬头、税号与开票类目 */
  latestInvoice?: Invoice | null;
  onOpenChange: (open: boolean) => void;
  onOpenProfiles: () => void;
  onCreated: (invoice: Invoice, submitted?: SubmittedInvoiceOrders) => void;
}

export function InvoiceApplyDialog({
  open,
  source,
  summary,
  initialOrders,
  latestInvoice = null,
  onOpenChange,
  onOpenProfiles,
  onCreated,
}: InvoiceApplyDialogProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const payment = usePaymentCenter();
  const { config, maxOrders, balance } = summary;

  const profilesQuery = useInvoiceProfiles(open);
  const profiles = profilesQuery.data ?? [];

  const [pickerOpen, setPickerOpen] = useState(initialOrders.length === 0);
  const eligibleGatewayQuery = useInvoiceOrders(
    "eligible",
    1,
    100,
    open && pickerOpen && source === "gateway",
  );
  const eligibleShopQuery = useShopBridgeOrders(
    true,
    1,
    100,
    open && pickerOpen && source === "shop",
  );

  const [selectedMap, setSelectedMap] = useState<
    Map<string, SelectedApplyOrder>
  >(() => new Map(initialOrders.map((o) => [o.key, o])));

  const availableTypes: InvoiceType[] =
    config.types.length > 0 ? config.types : ["normal", "special"];
  const [type, setType] = useState<InvoiceType>(availableTypes[0] ?? "normal");
  const [entity, setEntity] = useState<string>(config.entities[0] ?? "");
  const [includeFee, setIncludeFee] = useState(false);

  const [title, setTitle] = useState("");
  const [taxNo, setTaxNo] = useState("");
  const defaultItemFallback = t("luchikey.invoices.apply.defaultItemName", {
    defaultValue: "技术服务费",
  });
  const [itemName, setItemName] = useState(
    config.items[0] ?? defaultItemFallback,
  );
  const [optionalOpen, setOptionalOpen] = useState(false);
  const [spec, setSpec] = useState("");
  const [unit, setUnit] = useState("");
  const [remark, setRemark] = useState("");

  const [saveProfile, setSaveProfile] = useState(false);
  const [saveAsDefault, setSaveAsDefault] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pruneNotice, setPruneNotice] = useState<string | null>(null);
  const [prefilledFromLatest, setPrefilledFromLatest] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    orders?: string;
    entity?: string;
    title?: string;
    taxNo?: string;
    itemName?: string;
  }>({});

  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const defaultAppliedRef = useRef(false);
  const attemptRef = useRef<InvoiceSubmitAttempt | null>(null);
  const openSessionRef = useRef<{
    open: boolean;
    source: InvoiceSourceType;
  }>({ open: false, source });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const ids = {
    ordersErr: useId(),
    entityErr: useId(),
    title: useId(),
    titleErr: useId(),
    taxNo: useId(),
    taxNoErr: useId(),
    itemName: useId(),
    itemNameErr: useId(),
    itemList: useId(),
    spec: useId(),
    unit: useId(),
    remark: useId(),
    saveProfile: useId(),
    saveDefault: useId(),
  };

  // 仅在弹窗由关转开或打开期间切换订单来源时全量初始化，避免 summary refetch 清空表单与错误提示
  useEffect(() => {
    const prev = openSessionRef.current;
    openSessionRef.current = { open, source };
    if (!open) return;
    if (prev.open && prev.source === source) return;
    setSelectedMap(new Map(initialOrders.map((o) => [o.key, o])));
    setPickerOpen(initialOrders.length === 0);
    setType(availableTypes[0] ?? "normal");
    setEntity(config.entities[0] ?? "");
    setIncludeFee(false);
    setTitle("");
    setTaxNo("");
    setItemName(config.items[0] ?? defaultItemFallback);
    setSpec("");
    setUnit("");
    setRemark("");
    setOptionalOpen(false);
    setSaveProfile(false);
    setSaveAsDefault(false);
    setFormError(null);
    setPruneNotice(null);
    setPrefilledFromLatest(false);
    setFieldErrors({});
    defaultAppliedRef.current = false;
    attemptRef.current = null;
  }, [
    open,
    source,
    initialOrders,
    availableTypes,
    config.entities,
    config.items,
    defaultItemFallback,
  ]);

  // summary 异步返回后仅回填空的主体 / 项目名称，不动已填内容与错误提示
  useEffect(() => {
    if (!open) return;
    if (!entity && config.entities.length > 0) {
      setEntity(config.entities[0]);
    }
    if (!itemName && config.items.length > 0) {
      setItemName(config.items[0]);
    }
  }, [open, entity, itemName, config.entities, config.items]);

  // 自动填充默认常用抬头；无默认抬头时沿用最近一次历史发票的抬头、税号与类目（仅打开/切源后首次）
  useEffect(() => {
    if (!open || defaultAppliedRef.current) return;
    if (profilesQuery.isLoading) return;
    const def = profiles.find((p) => p.isDefault);
    if (def) {
      setTitle((prev) => (prev.trim() ? prev : def.title));
      setTaxNo((prev) => (prev.trim() ? prev : def.taxNo));
      setPrefilledFromLatest(false);
      defaultAppliedRef.current = true;
      return;
    }
    if (latestInvoice && latestInvoice.title.trim()) {
      setTitle((prev) => (prev.trim() ? prev : latestInvoice.title));
      setTaxNo((prev) => (prev.trim() ? prev : latestInvoice.taxNo));
      if (latestInvoice.itemName.trim()) {
        setItemName(latestInvoice.itemName);
      }
      setPrefilledFromLatest(true);
      defaultAppliedRef.current = true;
      return;
    }
    if (profilesQuery.isFetched) {
      defaultAppliedRef.current = true;
    }
  }, [
    open,
    source,
    profiles,
    profilesQuery.isLoading,
    profilesQuery.isFetched,
    latestInvoice,
  ]);

  const selectedOrders = useMemo(
    () => Array.from(selectedMap.values()),
    [selectedMap],
  );
  const orderAmount = useMemo(() => {
    const cents = selectedOrders.reduce(
      (sum, o) => sum + Math.round(o.amount * 100),
      0,
    );
    return cents / 100;
  }, [selectedOrders]);

  const quote = useMemo(
    () => calcInvoiceQuote(source, type, orderAmount, includeFee, config),
    [source, type, orderAmount, includeFee, config],
  );
  const excludePreview = useMemo(
    () => calcInvoiceQuote("shop", type, orderAmount, false, config),
    [type, orderAmount, config],
  );
  const includePreview = useMemo(
    () => calcInvoiceQuote("shop", type, orderAmount, true, config),
    [type, orderAmount, config],
  );

  const belowMin = config.minAmount > 0 && orderAmount < config.minAmount;
  const minDiff = Math.max(
    0,
    Math.round((config.minAmount - orderAmount) * 100) / 100,
  );
  const directFeeTooLow =
    source === "shop" &&
    selectedOrders.length > 0 &&
    quote.fee < SHOP_DIRECT_FEE_MIN_CNY;
  const gatewayBalanceShort =
    source === "gateway" &&
    quote.feePaymentMode === "balance" &&
    quote.fee > balance;
  const balanceAfter = Math.max(
    0,
    Math.round((balance - quote.fee) * 100) / 100,
  );

  const normalizedTax = normalizeTaxNo(taxNo);
  const trimmedTitle = normalizeInvoiceTitle(title);
  const canSaveProfile =
    profiles.length < INVOICE_PROFILES_MAX &&
    trimmedTitle.length > 0 &&
    !profiles.some(
      (p) =>
        normalizeInvoiceTitle(p.title) === trimmedTitle &&
        normalizeTaxNo(p.taxNo) === normalizedTax,
    );

  const toggleOrder = (order: SelectedApplyOrder) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(order.key)) {
        next.delete(order.key);
      } else if (next.size < maxOrders) {
        next.set(order.key, order);
      }
      return next;
    });
    setFieldErrors((prev) => ({ ...prev, orders: undefined }));
  };

  const applyProfile = (profile: InvoiceProfile) => {
    setTitle(profile.title);
    setTaxNo(profile.taxNo);
    setSaveProfile(false);
    setFieldErrors((prev) => ({
      ...prev,
      title: undefined,
      taxNo: undefined,
    }));
  };

  const pickerCandidates: SelectedApplyOrder[] = useMemo(() => {
    if (source === "gateway") {
      return (eligibleGatewayQuery.data?.items ?? [])
        .filter((o) => o.eligible)
        .map(fromGatewayOrder);
    }
    return (eligibleShopQuery.data?.items ?? [])
      .filter((o) => o.invoiceEligible)
      .map(fromShopOrder);
  }, [source, eligibleGatewayQuery.data, eligibleShopQuery.data]);

  const selectAllCandidates = () => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const order of pickerCandidates) {
        if (next.size >= maxOrders) break;
        next.set(order.key, order);
      }
      return next;
    });
    setFieldErrors((prev) => ({ ...prev, orders: undefined }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRef.current || submitting) return;

    const trimmedItem = itemName.trim();
    const nextErrors: typeof fieldErrors = {};
    if (selectedOrders.length === 0) {
      nextErrors.orders = t("luchikey.invoices.apply.validationNoOrders", {
        defaultValue: "请至少选择一笔订单",
      });
    }
    if (!entity.trim()) {
      nextErrors.entity = t("luchikey.invoices.apply.validationEntity", {
        defaultValue: "请选择开票主体",
      });
    }
    if (!trimmedTitle) {
      nextErrors.title = t("luchikey.invoices.apply.validationTitle", {
        defaultValue: "请填写发票抬头",
      });
    } else if (runeLength(trimmedTitle) > 100) {
      nextErrors.title = t("luchikey.invoices.errors.INVOICE_TEXT_TOO_LONG", {
        defaultValue: "填写的内容超出字数限制，请精简后重试",
      });
    }
    if (type === "special" && !normalizedTax) {
      nextErrors.taxNo = t("luchikey.invoices.apply.validationTaxRequired", {
        defaultValue: "专用发票必须填写纳税人识别号",
      });
    } else if (normalizedTax && !isValidTaxNo(normalizedTax)) {
      nextErrors.taxNo = t("luchikey.invoices.apply.taxNoInvalid", {
        defaultValue: "税号需为 15–20 位数字或大写字母",
      });
    }
    if (!trimmedItem) {
      nextErrors.itemName = t("luchikey.invoices.apply.validationItem", {
        defaultValue: "请填写开票类目",
      });
    } else if (runeLength(trimmedItem) > 100) {
      nextErrors.itemName = t(
        "luchikey.invoices.errors.INVOICE_TEXT_TOO_LONG",
        { defaultValue: "填写的内容超出字数限制，请精简后重试" },
      );
    }

    if (
      nextErrors.orders ||
      nextErrors.entity ||
      nextErrors.title ||
      nextErrors.taxNo ||
      nextErrors.itemName
    ) {
      setFieldErrors(nextErrors);
      return;
    }
    if (belowMin || directFeeTooLow || gatewayBalanceShort) return;

    const orderIds =
      source === "gateway"
        ? selectedOrders
            .map((o) => o.gatewayId)
            .filter((id): id is number => typeof id === "number")
            .sort((a, b) => a - b)
        : undefined;
    const externalOrderNos =
      source === "shop"
        ? selectedOrders
            .map((o) => o.shopOrderNo)
            .filter((no): no is string => Boolean(no))
            .sort()
        : undefined;

    const payloadBody = {
      sourceType: source,
      orderIds,
      externalOrderNos,
      includeFee: source === "shop" ? includeFee : false,
      type,
      entity: entity.trim(),
      taxLabel: quote.taxLabel,
      title: trimmedTitle,
      taxNo: normalizedTax,
      itemName: trimmedItem,
      spec: spec.trim(),
      unit: unit.trim(),
      remark: remark.trim(),
      expectedAmount: quote.amount,
      expectedFee: quote.fee,
    };

    const fingerprint = JSON.stringify(payloadBody);
    const attempt = resolveInvoiceIdempotencyAttempt(
      attemptRef.current,
      fingerprint,
    );
    attemptRef.current = attempt;

    const sessionTarget = captureProfileTarget(queryClient);
    submittingRef.current = true;
    setSubmitting(true);
    setFormError(null);
    setPruneNotice(null);
    setFieldErrors({});
    try {
      const created = await invoicesApi.create({
        ...payloadBody,
        idempotencyKey: attempt.key,
      });
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      attemptRef.current = null;

      if (saveProfile && canSaveProfile) {
        await invoicesApi
          .createProfile({
            title: trimmedTitle,
            taxNo: normalizedTax,
            isDefault: saveAsDefault,
          })
          .then(() => {
            if (isSameSessionTarget(queryClient, sessionTarget)) {
              return queryClient.invalidateQueries({
                queryKey: invoiceQueryKeys.profiles,
              });
            }
          })
          .catch(() => {
            if (isSameSessionTarget(queryClient, sessionTarget)) {
              toast.warning(
                t("luchikey.invoices.apply.saveProfileFailed", {
                  defaultValue:
                    "开票申请已提交，但保存为常用抬头失败，请稍后手动添加。",
                }),
              );
            }
          });
      }

      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      void queryClient.invalidateQueries({ queryKey: invoiceQueryKeys.all });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });

      if (created.status !== "awaiting_fee_payment") {
        toast.success(
          t("luchikey.invoices.apply.submittedToast", {
            defaultValue: "开票申请已提交，请等待审核",
          }),
        );
      }
      if (!mountedRef.current) return;
      onCreated(created, {
        source,
        ...(orderIds ? { gatewayIds: orderIds } : {}),
        ...(externalOrderNos ? { shopOrderNos: externalOrderNos } : {}),
      });
    } catch (error) {
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      if (isInvoiceBusinessRefusal(error)) {
        // 业务拒单：轮换幂等键并刷新摘要与订单状态
        attemptRef.current = null;
        void queryClient.invalidateQueries({
          queryKey: invoiceQueryKeys.summary,
        });
        void queryClient.invalidateQueries({
          queryKey:
            source === "shop"
              ? invoiceQueryKeys.shopOrdersAll
              : invoiceQueryKeys.ordersAll,
        });

        const reason = isRelayError(error) ? error.reason : undefined;
        if (
          reason === "INVOICE_ORDER_UNAVAILABLE" ||
          reason === "INVOICE_QUOTE_CHANGED" ||
          reason === "INVOICE_ORDER_NOT_FOUND"
        ) {
          try {
            const removedLabels: string[] = [];
            if (source === "gateway" && orderIds && orderIds.length > 0) {
              const refreshed = await invoicesApi.orders({
                ids: orderIds,
                page: 1,
                pageSize: Math.max(orderIds.length, 20),
              });
              if (
                mountedRef.current &&
                isSameSessionTarget(queryClient, sessionTarget)
              ) {
                const byId = new Map(refreshed.items.map((o) => [o.id, o]));
                const nextMap = new Map<string, SelectedApplyOrder>();
                for (const [k, sel] of selectedMap.entries()) {
                  const fresh =
                    sel.gatewayId !== undefined
                      ? byId.get(sel.gatewayId)
                      : undefined;
                  if (!fresh || !fresh.eligible) {
                    removedLabels.push(sel.label);
                  } else {
                    nextMap.set(k, fromGatewayOrder(fresh));
                  }
                }
                if (
                  removedLabels.length > 0 ||
                  nextMap.size === selectedMap.size
                ) {
                  setSelectedMap(nextMap);
                }
                if (removedLabels.length > 0) {
                  setPruneNotice(
                    nextMap.size === 0
                      ? t("luchikey.invoices.apply.ordersAllPrunedNotice", {
                          defaultValue:
                            "所选订单均已不可开票，请重新选择可开票订单。",
                        })
                      : t("luchikey.invoices.apply.ordersPrunedNotice", {
                          orders: removedLabels.join("、"),
                          defaultValue: `已自动移除暂不可开票的订单（${removedLabels.join("、")}），请核对最新报价后重试。`,
                        }),
                  );
                }
              }
            } else if (
              source === "shop" &&
              externalOrderNos &&
              externalOrderNos.length > 0
            ) {
              const targetNos = new Set(externalOrderNos);
              const foundMap = new Map<string, ShopBridgeOrder>();
              let exhaustedAll = false;
              for (let p = 1; p <= 5; p += 1) {
                const res = await fetchShopBridgeOrders({
                  page: p,
                  pageSize: 100,
                });
                for (const item of res.items) {
                  if (targetNos.has(item.orderNo)) {
                    foundMap.set(item.orderNo, item);
                  }
                }
                if (
                  foundMap.size >= targetNos.size ||
                  p >= res.pages ||
                  res.items.length === 0
                ) {
                  exhaustedAll = p >= res.pages || res.items.length === 0;
                  break;
                }
              }
              if (
                mountedRef.current &&
                isSameSessionTarget(queryClient, sessionTarget)
              ) {
                const nextMap = new Map<string, SelectedApplyOrder>();
                for (const [k, sel] of selectedMap.entries()) {
                  const fresh = sel.shopOrderNo
                    ? foundMap.get(sel.shopOrderNo)
                    : undefined;
                  if (fresh && !fresh.invoiceEligible) {
                    removedLabels.push(sel.label);
                  } else if (fresh) {
                    nextMap.set(k, fromShopOrder(fresh));
                  } else if (exhaustedAll) {
                    removedLabels.push(sel.label);
                  } else {
                    nextMap.set(k, sel);
                  }
                }
                if (removedLabels.length > 0 || foundMap.size > 0) {
                  setSelectedMap(nextMap);
                }
                if (removedLabels.length > 0) {
                  setPruneNotice(
                    nextMap.size === 0
                      ? t("luchikey.invoices.apply.ordersAllPrunedNotice", {
                          defaultValue:
                            "所选订单均已不可开票，请重新选择可开票订单。",
                        })
                      : t("luchikey.invoices.apply.ordersPrunedNotice", {
                          orders: removedLabels.join("、"),
                          defaultValue: `已自动移除暂不可开票的订单（${removedLabels.join("、")}），请核对最新报价后重试。`,
                        }),
                  );
                }
              }
            }
          } catch {
            // 同步刷单失败时保留原始业务拒单提示
          }
        }
      }
      if (mountedRef.current) {
        const message = relayErrorMessage(t, error);
        setFormError(
          isRelayError(error) && error.reason === "INVOICE_QUOTE_CHANGED"
            ? `${message}`
            : message,
        );
      }
      reportError(error);
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const gatewaySpecialRate =
    config.taxOptions.find((opt) => opt.feeRate > 0)?.feeRate ?? 5;

  const submitLabel = submitting
    ? t("luchikey.invoices.apply.submitting", { defaultValue: "提交中…" })
    : quote.feePaymentMode === "direct"
      ? t("luchikey.invoices.apply.submitDirect", {
          fee: formatCny(quote.fee, locale),
          defaultValue: `提交并支付手续费 ${formatCny(quote.fee, locale)}`,
        })
      : quote.feePaymentMode === "balance" && quote.fee > 0
        ? t("luchikey.invoices.apply.submitBalance", {
            fee: formatCny(quote.fee, locale),
            defaultValue: `确认扣费 ${formatCny(quote.fee, locale)} 并提交审核`,
          })
        : t("luchikey.invoices.apply.submitFree", {
            defaultValue: "提交审核",
          });

  const blockedByRules =
    selectedOrders.length === 0 ||
    belowMin ||
    directFeeTooLow ||
    gatewayBalanceShort;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) onOpenChange(false);
      }}
    >
      <DialogContent
        className="max-w-[640px]"
        data-testid="lk-invoice-apply-dialog"
      >
        <form
          className="flex min-h-0 flex-auto flex-col"
          onSubmit={(e) => void handleSubmit(e)}
          noValidate
        >
          <DialogHeading
            icon={ReceiptText}
            tone="blue"
            title={t("luchikey.invoices.apply.title", {
              defaultValue: "申请开票",
            })}
            description={
              source === "shop"
                ? t("luchikey.invoices.sources.shop", {
                    defaultValue: "官方代充（普票 7% / 专票 10%）",
                  })
                : t("luchikey.invoices.sources.gateway", {
                    rate: gatewaySpecialRate,
                    defaultValue: `中转站充值（普票免费 / 专票 ${gatewaySpecialRate}%）`,
                  })
            }
          />

          <div className="flex min-h-0 flex-auto flex-col gap-4 overflow-y-auto px-7 py-2">
            {config.notice && (
              <div className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-info-bg)] px-3.5 py-2.5 text-[12.5px] leading-5 text-[var(--lk-status-info-fg)]">
                <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="min-w-0 whitespace-pre-wrap">
                  {config.notice}
                </span>
              </div>
            )}

            {pruneNotice && (
              <div
                role="status"
                data-testid="lk-invoice-pruned-notice"
                className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3.5 py-2.5 text-[12.5px] leading-5 text-[var(--lk-status-warn-fg)]"
              >
                <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="min-w-0">{pruneNotice}</span>
              </div>
            )}

            {/* 1. 已选订单与内联选单器 */}
            <div className="lk-panel flex flex-col gap-2.5 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-bold text-[var(--lk-ink-1)]">
                  {t("luchikey.invoices.apply.selectedOrders", {
                    count: selectedOrders.length,
                    defaultValue: `已选订单（${selectedOrders.length} 笔）`,
                  })}
                  <span className="lk-num ms-2 font-extrabold text-[var(--lk-navy)]">
                    {formatCny(orderAmount, locale)}
                  </span>
                </span>
                <PillButton
                  size="sm"
                  variant="ghost"
                  aria-expanded={pickerOpen}
                  disabled={submitting}
                  onClick={() => setPickerOpen((v) => !v)}
                >
                  {pickerOpen
                    ? t("luchikey.invoices.apply.hidePicker", {
                        defaultValue: "收起订单列表",
                      })
                    : t("luchikey.invoices.apply.togglePicker", {
                        defaultValue: "增减订单",
                      })}
                </PillButton>
              </div>

              {selectedOrders.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedOrders.map((o) => (
                    <span
                      key={o.key}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--lk-line)] bg-[var(--lk-page)] px-2.5 py-0.5 text-[12px] text-[var(--lk-ink-1)]"
                    >
                      <span className="lk-num max-w-[140px] truncate">
                        {o.label}
                      </span>
                      <span className="lk-num font-bold">
                        {formatCny(o.amount, locale)}
                      </span>
                      <button
                        type="button"
                        aria-label={t("luchikey.invoices.apply.removeOrder", {
                          order: o.label,
                          defaultValue: `移除订单 ${o.label}`,
                        })}
                        disabled={submitting}
                        onClick={() => toggleOrder(o)}
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)]"
                      >
                        <X aria-hidden="true" className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {pickerOpen && (
                <div className="flex flex-col gap-2 border-t border-[var(--lk-line)] pt-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] text-[var(--lk-ink-3)]">
                      {t("luchikey.invoices.orders.maxSelectedHint", {
                        max: maxOrders,
                        defaultValue: `单次最多合并 ${maxOrders} 笔订单`,
                      })}
                    </span>
                    {pickerCandidates.length > 0 && (
                      <PillButton
                        size="sm"
                        variant="link"
                        disabled={submitting}
                        onClick={selectAllCandidates}
                      >
                        {t("luchikey.invoices.apply.selectAllEligible", {
                          defaultValue: "全选可开票",
                        })}
                      </PillButton>
                    )}
                  </div>
                  {(
                    source === "gateway"
                      ? eligibleGatewayQuery.isError
                      : eligibleShopQuery.isError
                  ) ? (
                    <div className="flex flex-col gap-2">
                      <FormErrorAlert>
                        {relayErrorMessage(
                          t,
                          source === "gateway"
                            ? eligibleGatewayQuery.error
                            : eligibleShopQuery.error,
                        )}
                      </FormErrorAlert>
                      <PillButton
                        size="sm"
                        variant="outline"
                        className="self-start"
                        loading={
                          source === "gateway"
                            ? eligibleGatewayQuery.isFetching
                            : eligibleShopQuery.isFetching
                        }
                        onClick={() =>
                          void (source === "gateway"
                            ? eligibleGatewayQuery.refetch()
                            : eligibleShopQuery.refetch())
                        }
                      >
                        {t("common.retry")}
                      </PillButton>
                    </div>
                  ) : (
                      source === "gateway"
                        ? eligibleGatewayQuery.isLoading
                        : eligibleShopQuery.isLoading
                    ) ? (
                    <div className="h-[72px] rounded-[12px] bg-[var(--lk-fill)] motion-safe:animate-pulse" />
                  ) : pickerCandidates.length === 0 ? (
                    <p className="m-0 py-2 text-center text-[12.5px] text-[var(--lk-ink-3)]">
                      {t("luchikey.invoices.apply.noEligibleOrders", {
                        defaultValue: "当前来源下暂无可开票订单",
                      })}
                    </p>
                  ) : (
                    <>
                      <ul className="m-0 flex max-h-[160px] list-none flex-col gap-1 overflow-y-auto p-0">
                        {pickerCandidates.map((cand) => {
                          const checked = selectedMap.has(cand.key);
                          return (
                            <li key={cand.key}>
                              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-[12.5px] hover:bg-[var(--lk-fill)]">
                                <span className="flex min-w-0 items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={
                                      submitting ||
                                      (!checked &&
                                        selectedMap.size >= maxOrders)
                                    }
                                    onChange={() => toggleOrder(cand)}
                                    className="ui-checkbox shrink-0"
                                  />
                                  <span className="lk-num truncate font-medium text-[var(--lk-ink-1)]">
                                    {cand.label}
                                  </span>
                                  {cand.paidAt && (
                                    <span className="lk-num hidden text-[11px] text-[var(--lk-ink-3)] sm:inline">
                                      {formatDateTime(cand.paidAt, locale)}
                                    </span>
                                  )}
                                </span>
                                <span className="lk-num shrink-0 font-bold text-[var(--lk-ink-1)]">
                                  {formatCny(cand.amount, locale)}
                                </span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                      {(source === "gateway"
                        ? (eligibleGatewayQuery.data?.total ?? 0)
                        : (eligibleShopQuery.data?.total ?? 0)) >
                        pickerCandidates.length && (
                        <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                          {t("luchikey.invoices.apply.pickerTruncated", {
                            shown: pickerCandidates.length,
                            total:
                              source === "gateway"
                                ? (eligibleGatewayQuery.data?.total ?? 0)
                                : (eligibleShopQuery.data?.total ?? 0),
                            defaultValue: `当前仅展示前 ${pickerCandidates.length} 笔可开票订单（共 ${
                              source === "gateway"
                                ? (eligibleGatewayQuery.data?.total ?? 0)
                                : (eligibleShopQuery.data?.total ?? 0)
                            } 笔），如需选择更多订单请返回列表分页勾选。`,
                          })}
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              {fieldErrors.orders && (
                <FieldError id={ids.ordersErr}>{fieldErrors.orders}</FieldError>
              )}

              {belowMin && selectedOrders.length > 0 && (
                <p className="m-0 text-[12px] font-medium text-[var(--lk-status-warn-fg)]">
                  {t("luchikey.invoices.apply.belowMinHint", {
                    current: formatCny(orderAmount, locale),
                    min: formatCny(config.minAmount, locale),
                    diff: formatCny(minDiff, locale),
                    defaultValue: `当前合计 ${formatCny(orderAmount, locale)}，低于最低开票门槛 ${formatCny(config.minAmount, locale)}，还差 ${formatCny(minDiff, locale)}，建议合并更多订单。`,
                  })}
                </p>
              )}
              {directFeeTooLow && (
                <p className="m-0 text-[12px] font-medium text-[var(--lk-status-warn-fg)]">
                  {t("luchikey.invoices.apply.feeBelowMinHint", {
                    fee: formatCny(quote.fee, locale),
                    defaultValue: `官方代充手续费需满 ¥1.00，当前预计 ${formatCny(quote.fee, locale)}，请合并更多订单。`,
                  })}
                </p>
              )}
            </div>

            {/* 2. 发票类型与开票主体 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.invoiceType", {
                    defaultValue: "发票类型",
                  })}
                </span>
                <ChipGroup
                  ariaLabel={t("luchikey.invoices.apply.invoiceType", {
                    defaultValue: "发票类型",
                  })}
                  value={type}
                  onChange={setType}
                  options={availableTypes.map((tp) => {
                    const rate =
                      source === "shop"
                        ? tp === "special"
                          ? 10
                          : 7
                        : tp === "special"
                          ? gatewaySpecialRate
                          : 0;
                    const label = t(`luchikey.invoices.types.${tp}`, {
                      defaultValue: tp === "special" ? "专用发票" : "普通发票",
                    });
                    return {
                      value: tp,
                      label:
                        rate > 0
                          ? `${label} (${rate}%)`
                          : `${label} (${t("luchikey.invoices.apply.freeLabel", { defaultValue: "免费" })})`,
                    };
                  })}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.entity", {
                    defaultValue: "开票主体",
                  })}
                </span>
                {config.entities.length <= 1 ? (
                  <div className="flex h-10 items-center rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-fill)] px-3.5 text-[13px] font-medium text-[var(--lk-ink-1)]">
                    <span className="truncate">{entity || "—"}</span>
                  </div>
                ) : (
                  <Select
                    value={entity || undefined}
                    disabled={submitting}
                    onValueChange={(next) => {
                      if (!next) return;
                      setEntity(next);
                      setFieldErrors((p) => ({ ...p, entity: undefined }));
                    }}
                  >
                    <SelectTrigger
                      aria-label={t("luchikey.invoices.apply.entity", {
                        defaultValue: "开票主体",
                      })}
                      aria-invalid={fieldErrors.entity ? true : undefined}
                      aria-describedby={
                        fieldErrors.entity ? ids.entityErr : undefined
                      }
                      className={cn(FIELD_CLASS, "w-full")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="rounded-2xl p-1 shadow-v7-lg">
                      {config.entities
                        .filter((ent) => ent.trim().length > 0)
                        .map((ent) => (
                          <SelectItem
                            key={ent}
                            value={ent}
                            className="rounded-xl py-2"
                          >
                            {ent}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                )}
                {fieldErrors.entity && (
                  <FieldError id={ids.entityErr}>
                    {fieldErrors.entity}
                  </FieldError>
                )}
              </div>
            </div>

            {/* 3. 官方代充独有：是否包含手续费双选卡片 */}
            {source === "shop" && (
              <div className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.includeFeeLabel", {
                    defaultValue: "票面金额方式（官方代充）",
                  })}
                </span>
                <div
                  role="radiogroup"
                  aria-label={t("luchikey.invoices.apply.includeFeeLabel", {
                    defaultValue: "票面金额方式（官方代充）",
                  })}
                  onKeyDown={(event) => {
                    if (submitting) return;
                    let nextValue: boolean | null = null;
                    if (
                      event.key === "ArrowDown" ||
                      event.key === "ArrowRight" ||
                      event.key === "ArrowUp" ||
                      event.key === "ArrowLeft"
                    ) {
                      nextValue = !includeFee;
                    } else if (event.key === "Home") {
                      nextValue = false;
                    } else if (event.key === "End") {
                      nextValue = true;
                    }
                    if (nextValue === null) return;
                    event.preventDefault();
                    setIncludeFee(nextValue);
                    const buttons =
                      event.currentTarget.querySelectorAll<HTMLButtonElement>(
                        '[role="radio"]',
                      );
                    buttons[nextValue ? 1 : 0]?.focus();
                  }}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!includeFee}
                    tabIndex={!includeFee ? 0 : -1}
                    disabled={submitting}
                    onClick={() => setIncludeFee(false)}
                    className={cn(
                      "lk-choice flex flex-col gap-1 rounded-[16px] border p-3 text-start motion-safe:transition-colors",
                      !includeFee
                        ? "border-[var(--lk-navy)] bg-[var(--lk-page)] ring-1 ring-[var(--lk-navy)]"
                        : "border-[var(--lk-line)] bg-[var(--lk-fill)] hover:bg-[var(--lk-fill-hover)]",
                    )}
                  >
                    <span className="text-[13px] font-bold text-[var(--lk-ink-1)]">
                      {t("luchikey.invoices.apply.excludeFeeTitle", {
                        defaultValue: "不含手续费",
                      })}
                    </span>
                    <span className="lk-num text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                      {t("luchikey.invoices.apply.excludeFeeDesc", {
                        order: formatCny(excludePreview.orderAmount, locale),
                        rate: excludePreview.feeRate,
                        fee: formatCny(excludePreview.fee, locale),
                        defaultValue: `票面金额 = 订单合计 ${formatCny(excludePreview.orderAmount, locale)}，另付 ${excludePreview.feeRate}% 手续费 ${formatCny(excludePreview.fee, locale)}`,
                      })}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={includeFee}
                    tabIndex={includeFee ? 0 : -1}
                    disabled={submitting}
                    onClick={() => setIncludeFee(true)}
                    className={cn(
                      "lk-choice flex flex-col gap-1 rounded-[16px] border p-3 text-start motion-safe:transition-colors",
                      includeFee
                        ? "border-[var(--lk-navy)] bg-[var(--lk-page)] ring-1 ring-[var(--lk-navy)]"
                        : "border-[var(--lk-line)] bg-[var(--lk-fill)] hover:bg-[var(--lk-fill-hover)]",
                    )}
                  >
                    <span className="text-[13px] font-bold text-[var(--lk-ink-1)]">
                      {t("luchikey.invoices.apply.includeFeeTitle", {
                        defaultValue: "包含手续费",
                      })}
                    </span>
                    <span className="lk-num text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                      {t("luchikey.invoices.apply.includeFeeDesc", {
                        amount: formatCny(includePreview.amount, locale),
                        rate: includePreview.feeRate,
                        fee: formatCny(includePreview.fee, locale),
                        defaultValue: `票面金额 = ${formatCny(includePreview.amount, locale)}（含 ${includePreview.feeRate}% 手续费 ${formatCny(includePreview.fee, locale)}），订单与手续费一并开具`,
                      })}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {/* 4. 常用抬头快速填充 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.savedProfiles", {
                    defaultValue: "常用抬头快速填充",
                  })}
                </span>
                <PillButton
                  size="sm"
                  variant="link"
                  icon={Bookmark}
                  disabled={submitting}
                  onClick={onOpenProfiles}
                >
                  {t("luchikey.invoices.manageProfiles", {
                    defaultValue: "常用抬头",
                  })}
                </PillButton>
              </div>
              {profiles.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {profiles.map((p) => (
                    <PillButton
                      key={p.id}
                      size="sm"
                      variant="outline"
                      disabled={submitting}
                      onClick={() => {
                        setPrefilledFromLatest(false);
                        applyProfile(p);
                      }}
                    >
                      {p.title}
                    </PillButton>
                  ))}
                </div>
              )}
              {prefilledFromLatest && (
                <p
                  data-testid="lk-invoice-prefilled-latest"
                  className="m-0 text-[11.5px] text-[var(--lk-ink-3)]"
                >
                  {t("luchikey.invoices.apply.prefilledFromLatest", {
                    defaultValue: "已自动沿用最近一次开票抬头",
                  })}
                </p>
              )}
            </div>

            {/* 5. 抬头表单字段 */}
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.title} className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.headerTitle", {
                    defaultValue: "发票抬头",
                  })}{" "}
                  *
                </Label>
                <Input
                  id={ids.title}
                  className={FIELD_CLASS}
                  value={title}
                  maxLength={100}
                  disabled={submitting}
                  aria-invalid={fieldErrors.title ? true : undefined}
                  aria-describedby={
                    fieldErrors.title ? ids.titleErr : undefined
                  }
                  placeholder={t(
                    "luchikey.invoices.apply.headerTitlePlaceholder",
                    { defaultValue: "个人姓名或企业全称" },
                  )}
                  onPaste={(e) => {
                    const pasted = e.clipboardData?.getData("text") ?? "";
                    if (!pasted) return;
                    const parsed = parsePastedInvoiceHeader(pasted);
                    if (parsed?.title && parsed?.taxNo) {
                      e.preventDefault();
                      setTitle(parsed.title.slice(0, 100));
                      setTaxNo(parsed.taxNo);
                      setPrefilledFromLatest(false);
                      setFieldErrors((p) => ({
                        ...p,
                        title: undefined,
                        taxNo: undefined,
                      }));
                      return;
                    }
                    const cleaned = normalizeInvoiceTitle(pasted);
                    if (cleaned && cleaned !== pasted) {
                      e.preventDefault();
                      setTitle(cleaned.slice(0, 100));
                      setPrefilledFromLatest(false);
                      setFieldErrors((p) => ({ ...p, title: undefined }));
                    }
                  }}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setPrefilledFromLatest(false);
                    setFieldErrors((p) => ({ ...p, title: undefined }));
                  }}
                />
                {fieldErrors.title && (
                  <FieldError id={ids.titleErr}>{fieldErrors.title}</FieldError>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.taxNo} className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.taxNo", {
                    defaultValue: "纳税人识别号 / 统一社会信用代码",
                  })}
                  {type === "special" ? " *" : ""}
                </Label>
                <Input
                  id={ids.taxNo}
                  className={`${FIELD_CLASS} lk-num uppercase`}
                  value={taxNo}
                  maxLength={80}
                  disabled={submitting}
                  aria-invalid={fieldErrors.taxNo ? true : undefined}
                  aria-describedby={
                    fieldErrors.taxNo ? ids.taxNoErr : undefined
                  }
                  placeholder={
                    type === "special"
                      ? t("luchikey.invoices.apply.taxNoRequiredHint", {
                          defaultValue: "专票必填，15–20 位数字或大写字母",
                        })
                      : t("luchikey.invoices.apply.taxNoOptionalHint", {
                          defaultValue: "普票选填，企业报销建议填写",
                        })
                  }
                  onPaste={(e) => {
                    const pasted = e.clipboardData?.getData("text") ?? "";
                    if (!pasted) return;
                    const parsed = parsePastedInvoiceHeader(pasted);
                    if (parsed?.taxNo && parsed?.title) {
                      e.preventDefault();
                      setTaxNo(parsed.taxNo);
                      if (!title.trim()) {
                        setTitle(parsed.title.slice(0, 100));
                      }
                      setPrefilledFromLatest(false);
                      setFieldErrors((p) => ({
                        ...p,
                        title: undefined,
                        taxNo: undefined,
                      }));
                      return;
                    }
                    const cleaned = normalizeTaxNo(pasted);
                    if (cleaned && cleaned !== pasted) {
                      e.preventDefault();
                      setTaxNo(cleaned);
                      setPrefilledFromLatest(false);
                      setFieldErrors((p) => ({ ...p, taxNo: undefined }));
                    }
                  }}
                  onChange={(e) => {
                    setTaxNo(e.target.value);
                    setPrefilledFromLatest(false);
                    setFieldErrors((p) => ({ ...p, taxNo: undefined }));
                  }}
                />
                {fieldErrors.taxNo && (
                  <FieldError id={ids.taxNoErr}>{fieldErrors.taxNo}</FieldError>
                )}
              </div>

              {canSaveProfile && (
                <div className="flex flex-wrap items-center gap-4">
                  <label
                    htmlFor={ids.saveProfile}
                    className="flex cursor-pointer items-center gap-2 text-[12.5px] text-[var(--lk-ink-2)]"
                  >
                    <input
                      id={ids.saveProfile}
                      type="checkbox"
                      checked={saveProfile}
                      disabled={submitting}
                      onChange={(e) => setSaveProfile(e.target.checked)}
                      className="ui-checkbox shrink-0"
                    />
                    <span>
                      {t("luchikey.invoices.apply.saveAsProfile", {
                        defaultValue: "保存为常用抬头",
                      })}
                    </span>
                  </label>
                  {saveProfile && (
                    <label
                      htmlFor={ids.saveDefault}
                      className="flex cursor-pointer items-center gap-2 text-[12.5px] text-[var(--lk-ink-2)]"
                    >
                      <input
                        id={ids.saveDefault}
                        type="checkbox"
                        checked={saveAsDefault}
                        disabled={submitting}
                        onChange={(e) => setSaveAsDefault(e.target.checked)}
                        className="ui-checkbox shrink-0"
                      />
                      <span>
                        {t("luchikey.invoices.apply.saveAsDefault", {
                          defaultValue: "并设为默认",
                        })}
                      </span>
                    </label>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.itemName} className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.itemName", {
                    defaultValue: "开票类目",
                  })}{" "}
                  *
                </Label>
                <Input
                  id={ids.itemName}
                  list={config.items.length > 0 ? ids.itemList : undefined}
                  className={FIELD_CLASS}
                  value={itemName}
                  maxLength={100}
                  disabled={submitting}
                  aria-invalid={fieldErrors.itemName ? true : undefined}
                  aria-describedby={
                    fieldErrors.itemName ? ids.itemNameErr : undefined
                  }
                  placeholder={t(
                    "luchikey.invoices.apply.itemNamePlaceholder",
                    {
                      defaultValue: "如：技术服务费",
                    },
                  )}
                  onChange={(e) => {
                    setItemName(e.target.value);
                    setFieldErrors((p) => ({ ...p, itemName: undefined }));
                  }}
                />
                {config.items.length > 0 && (
                  <datalist id={ids.itemList}>
                    {config.items.map((item) => (
                      <option key={item} value={item} />
                    ))}
                  </datalist>
                )}
                {fieldErrors.itemName && (
                  <FieldError id={ids.itemNameErr}>
                    {fieldErrors.itemName}
                  </FieldError>
                )}
              </div>

              {/* 折叠选填字段 */}
              <div>
                <button
                  type="button"
                  aria-expanded={optionalOpen}
                  onClick={() => setOptionalOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-[var(--lk-link)] hover:opacity-80"
                >
                  {optionalOpen ? (
                    <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {t("luchikey.invoices.apply.optionalToggle", {
                      defaultValue: "更多选填信息（规格型号、单位、备注）",
                    })}
                  </span>
                </button>
                {optionalOpen && (
                  <div className="mt-2.5 flex flex-col gap-2.5 rounded-[14px] bg-[var(--lk-fill)] p-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="flex flex-col gap-1">
                        <Label htmlFor={ids.spec} className={FIELD_LABEL_CLASS}>
                          {t("luchikey.invoices.apply.spec", {
                            defaultValue: "规格型号",
                          })}
                        </Label>
                        <Input
                          id={ids.spec}
                          className={FIELD_CLASS}
                          value={spec}
                          maxLength={100}
                          disabled={submitting}
                          placeholder={t(
                            "luchikey.invoices.apply.specPlaceholder",
                            { defaultValue: "选填，最多 100 字" },
                          )}
                          onChange={(e) => setSpec(e.target.value)}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor={ids.unit} className={FIELD_LABEL_CLASS}>
                          {t("luchikey.invoices.apply.unit", {
                            defaultValue: "单位",
                          })}
                        </Label>
                        <Input
                          id={ids.unit}
                          className={FIELD_CLASS}
                          value={unit}
                          maxLength={20}
                          disabled={submitting}
                          placeholder={t(
                            "luchikey.invoices.apply.unitPlaceholder",
                            { defaultValue: "选填，如：项 / 次" },
                          )}
                          onChange={(e) => setUnit(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={ids.remark} className={FIELD_LABEL_CLASS}>
                        {t("luchikey.invoices.apply.remark", {
                          defaultValue: "备注",
                        })}
                      </Label>
                      <Input
                        id={ids.remark}
                        className={FIELD_CLASS}
                        value={remark}
                        maxLength={200}
                        disabled={submitting}
                        placeholder={t(
                          "luchikey.invoices.apply.remarkPlaceholder",
                          { defaultValue: "选填，最多 200 字" },
                        )}
                        onChange={(e) => setRemark(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 6. 实时报价与余额预览卡片 */}
            <div className="lk-panel flex flex-col gap-2 p-4">
              <div className="text-[13px] font-bold text-[var(--lk-ink-1)]">
                {t("luchikey.invoices.apply.quoteTitle", {
                  defaultValue: "开票报价预览",
                })}
              </div>
              <dl className="m-0 grid grid-cols-[1fr_auto] gap-y-1.5 text-[12.5px]">
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.invoices.apply.orderAmountLabel", {
                    defaultValue: "订单合计",
                  })}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {formatCny(quote.orderAmount, locale)}
                </dd>

                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.invoices.apply.invoiceAmountLabel", {
                    defaultValue: "预计票面金额",
                  })}
                </dt>
                <dd className="lk-num m-0 text-[15px] font-extrabold text-[var(--lk-ink-1)]">
                  {formatCny(quote.amount, locale)}
                </dd>

                <dt className="text-[var(--lk-ink-3)]">
                  {quote.feeRate > 0
                    ? t("luchikey.invoices.apply.feeLabel", {
                        rate: quote.feeRate,
                        defaultValue: `开票手续费（${quote.feeRate}%）`,
                      })
                    : t("luchikey.invoices.detail.fee", {
                        defaultValue: "手续费",
                      })}
                </dt>
                <dd className="lk-num m-0 font-bold text-[var(--lk-ink-1)]">
                  {quote.fee > 0
                    ? formatCny(quote.fee, locale)
                    : t("luchikey.invoices.apply.freeLabel", {
                        defaultValue: "免费",
                      })}
                </dd>

                {source === "gateway" && quote.feePaymentMode === "balance" && (
                  <>
                    <dt className="text-[var(--lk-ink-3)]">
                      {t("luchikey.invoices.apply.balanceAfterLabel", {
                        defaultValue: "中转站余额变动",
                      })}
                    </dt>
                    <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                      {formatUsd(balance, locale)} →{" "}
                      {formatUsd(balanceAfter, locale)}
                    </dd>
                  </>
                )}

                {config.cycleText && (
                  <>
                    <dt className="text-[var(--lk-ink-3)]">
                      {t("luchikey.invoices.apply.cycleLabel", {
                        defaultValue: "预计开票周期",
                      })}
                    </dt>
                    <dd className="m-0 font-medium text-[var(--lk-ink-2)]">
                      {config.cycleText}
                    </dd>
                  </>
                )}
              </dl>

              {source === "gateway" &&
                quote.feePaymentMode === "balance" &&
                quote.fee > 0 && (
                  <p
                    data-testid="lk-invoice-balance-fee-note"
                    className="lk-num m-0 border-t border-[var(--lk-line)] pt-2 text-[12px] text-[var(--lk-ink-3)]"
                  >
                    {formatCny(quote.fee, locale)}（
                    {t("luchikey.invoices.apply.balanceFeeConversionNote", {
                      balance: formatUsd(balance, locale),
                      after: formatUsd(balanceAfter, locale),
                      defaultValue: `按 ¥1 = $1 扣减站内余额（可用 ${formatUsd(balance, locale)} → 扣后 ${formatUsd(balanceAfter, locale)}）`,
                    })}
                    ）
                  </p>
                )}

              {source === "shop" && (
                <p className="m-0 border-t border-[var(--lk-line)] pt-2 text-[12px] text-[var(--lk-ink-3)]">
                  {t("luchikey.invoices.apply.shopDirectFeeNote", {
                    defaultValue:
                      "单独通过支付宝支付手续费，不扣减中转站余额。",
                  })}
                </p>
              )}

              {gatewayBalanceShort && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--lk-danger-bg)] px-3 py-2 text-[12px] font-medium text-[var(--lk-danger-fg)]">
                  <span>
                    {t("luchikey.invoices.apply.balanceInsufficientCny", {
                      fee: formatCny(quote.fee, locale),
                      balance: formatUsd(balance, locale),
                      defaultValue: `余额不足（手续费 ${formatCny(quote.fee, locale)}，按 ¥1 = $1 扣减站内余额，当前可用 ${formatUsd(balance, locale)}），请先充值。`,
                    })}
                  </span>
                  <PillButton
                    size="sm"
                    variant="soft"
                    onClick={() => {
                      onOpenChange(false);
                      payment.openTopUp();
                    }}
                  >
                    {t("luchikey.invoices.apply.goTopUp", {
                      defaultValue: "去充值",
                    })}
                  </PillButton>
                </div>
              )}
            </div>
          </div>

          <DialogActions error={formError}>
            <PillButton
              variant="muted"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {t("common.cancel")}
            </PillButton>
            <PillButton
              type="submit"
              loading={submitting}
              disabled={submitting || blockedByRules}
            >
              {submitLabel}
            </PillButton>
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
