import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  DialogActions,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import { paymentApi, type CreatedOrder } from "@/lib/api/relayPayment";
import type { BonusMode } from "@/lib/luchikey/payment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../../account/queries";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import { AmountForm } from "./AmountForm";
import { PayStep } from "./PayStep";
import { TopUpHeading } from "./TopUpHeading";

const CHECKOUT_STALE_MS = 60_000;
const CONFIG_STALE_MS = 5 * 60_000;

interface TopUpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 「我的订单」里点「继续支付」：直接到付款这一步 */
  resume: CreatedOrder | null;
  onOpenOrders: () => void;
  /** 从券卡「去使用」打开：预选这张券 */
  initialCoupon?: UserCoupon | null;
}

/**
 * 充值（原生，不再打开网页控制台）：选金额、付款方式和优惠券 → 二维码就在这里扫（支付宝 / 微信），
 * USDT 给地址和金额，其他方式在浏览器里打开付款页；应用一直查订单，到账了当场提示并刷新余额。
 * 银行卡（Stripe、Airwallex）要在网页里填卡，那两种交给网页控制台。
 */
export function TopUpDialog({
  open,
  onOpenChange,
  resume,
  onOpenOrders,
  initialCoupon = null,
}: TopUpDialogProps) {
  // 每次打开都是新挂载的（PaymentCenter 换 key），这里只取一次
  const [order, setOrder] = useState<CreatedOrder | null>(resume);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const busy = creating || cancelling;
  const close = () => {
    if (busy) return;
    onOpenChange(false);
  };
  const handleOpenChange = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-[540px]" data-testid="lk-topup-dialog">
        {open &&
          (order ? (
            <PayStep
              key={order.orderId}
              order={order}
              onRestart={() => setOrder(null)}
              onClose={close}
              onCancellingChange={setCancelling}
              onOpenOrders={onOpenOrders}
            />
          ) : (
            <AmountStep
              initialCoupon={initialCoupon}
              onCreated={setOrder}
              onClose={close}
              onCreatingChange={setCreating}
              onOpenOrders={onOpenOrders}
            />
          ))}
      </DialogContent>
    </Dialog>
  );
}

/** 先取充值信息（付款方式、档位）；取到了才画表单，没取到给重试和联系客服 */
function AmountStep({
  initialCoupon,
  onCreated,
  onClose,
  onCreatingChange,
  onOpenOrders,
}: {
  initialCoupon: UserCoupon | null;
  onCreated: (order: CreatedOrder) => void;
  onClose: () => void;
  onCreatingChange: (creating: boolean) => void;
  onOpenOrders: () => void;
}) {
  const { t } = useTranslation();
  const signedIn = useRelaySignedIn();
  const checkout = useQuery({
    queryKey: relayQueryKeys.paymentCheckout,
    queryFn: () => paymentApi.checkoutInfo(),
    enabled: signedIn,
    staleTime: CHECKOUT_STALE_MS,
    retry: retryTransient,
  });
  // 优惠模式只在 config 里；取不到就按赠送模式预览（网关下单时会再算一遍）
  const config = useQuery({
    queryKey: relayQueryKeys.paymentConfig,
    queryFn: () => paymentApi.config(),
    enabled: signedIn,
    staleTime: CONFIG_STALE_MS,
    retry: false,
  });
  const configMode: BonusMode = config.data?.bonusMode ?? "bonus";
  const timeoutMinutes = config.data?.orderTimeoutMinutes ?? 30;

  if (checkout.data) {
    return (
      <AmountForm
        info={checkout.data}
        configMode={configMode}
        timeoutMinutes={timeoutMinutes}
        initialCoupon={initialCoupon}
        onCreated={onCreated}
        onClose={onClose}
        onCreatingChange={onCreatingChange}
        onOpenOrders={onOpenOrders}
      />
    );
  }
  const loadError = checkout.isError
    ? t("luchikey.pay.loadFailed", {
        error: relayErrorMessage(t, checkout.error),
      })
    : null;
  return (
    <>
      <TopUpHeading />
      <div className="flex flex-col gap-2 px-7 py-3">
        {loadError ? (
          <>
            <FormErrorAlert>{loadError}</FormErrorAlert>
            <ContactSupportLink
              className="self-start"
              topic={t("luchikey.coupons.contactTopic")}
              detail={loadError}
            />
          </>
        ) : (
          <div
            aria-hidden="true"
            className="h-[280px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        )}
      </div>
      <DialogActions>
        <PillButton variant="muted" onClick={onClose}>
          {t("common.cancel")}
        </PillButton>
        {checkout.isError && (
          <PillButton
            variant="outline"
            loading={checkout.isFetching}
            onClick={() => void checkout.refetch()}
          >
            {t("luchikey.home.retry")}
          </PillButton>
        )}
      </DialogActions>
    </>
  );
}
