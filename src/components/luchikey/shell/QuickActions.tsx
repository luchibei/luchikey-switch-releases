import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CalendarCheck,
  CircleCheck,
  CircleDollarSign,
  Gift,
  Plus,
} from "lucide-react";
import {
  PillButton,
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import type { GlobalPage } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useCheckinStatus } from "../account/queries";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { useTopUpState } from "../wallet/payment/useTopUpState";

const CheckinDialog = lazy(() =>
  import("../checkin/CheckinDialog").then((m) => ({
    default: m.CheckinDialog,
  })),
);
import { requestCreateKey } from "../keys/createKeyIntent";
import { requestRedeemFocus } from "../wallet/redeemIntent";
import { useShellRail } from "./rail";

interface QuickAction {
  id: "recharge" | "redeem" | "checkin" | "newKey";
  label: string;
  icon: KitIcon;
  tone: BadgeTone;
  run: () => void;
}

interface QuickActionsProps {
  onSelectPage: (page: GlobalPage) => void;
}

/**
 * 会员卡下面 2×2 的白色快捷胶囊：充值、兑换码、每日签到、新建 Key（和首页原来的「常用操作」
 * 同样的去处）。这几样都要账号：没登录时点了先去登录。图标轨里是 2×2 的彩色小圆钮，名字在
 * 悬停提示里。每日签到在应用里直接转轮盘（今天签过了显示「今日已签」）。
 */
export function QuickActions({ onSelectPage }: QuickActionsProps) {
  const { t } = useTranslation();
  const { signedIn, status, openLogin } = useRelayAccount();
  const currentOwner = signedIn ? (status?.user?.id ?? null) : null;
  const lastOwnerRef = useRef<number | null>(currentOwner);
  const { openTopUp } = usePaymentCenter();
  // 网关关了在线支付或余额充值：不放「充值」（点进去也付不了）
  const balanceDisabled = useTopUpState() !== "available";
  const rail = useShellRail();
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [checkinEverOpened, setCheckinEverOpened] = useState(false);
  if (checkinOpen && signedIn && !checkinEverOpened) {
    setCheckinEverOpened(true);
  }
  const checkedInToday = Boolean(useCheckinStatus().data?.today);

  useEffect(() => {
    const prevOwner = lastOwnerRef.current;
    lastOwnerRef.current = currentOwner;
    const switchedAccount = prevOwner !== null && prevOwner !== currentOwner;
    if (!signedIn || switchedAccount) {
      setCheckinOpen(false);
    }
  }, [signedIn, currentOwner]);

  const actions: QuickAction[] = [
    ...(balanceDisabled
      ? []
      : [
          {
            id: "recharge" as const,
            label: t("luchikey.home.recharge"),
            icon: CircleDollarSign,
            tone: "green" as const,
            // 应用里直接付（二维码就在对话框里），到账了提示
            run: openTopUp,
          },
        ]),
    {
      id: "redeem",
      label: t("luchikey.home.redeem"),
      icon: Gift,
      tone: "amber",
      run: () => {
        // 钱包页（已经开着也一样）看到这个请求就把光标放进兑换码框
        requestRedeemFocus();
        onSelectPage("lkWallet");
      },
    },
    {
      id: "checkin",
      label: checkedInToday
        ? t("luchikey.checkin.doneToday")
        : t("luchikey.home.checkin"),
      icon: checkedInToday ? CircleCheck : CalendarCheck,
      tone: "purple",
      run: () => setCheckinOpen(true),
    },
    {
      id: "newKey",
      label: t("luchikey.home.newKey"),
      icon: Plus,
      tone: "blue",
      run: () => {
        // Key 页（已经开着也一样）看到这个请求就弹出新建对话框
        requestCreateKey();
        onSelectPage("lkKeys");
      },
    },
  ];

  // 单数个时（网关关了充值，只剩 3 个）最后一个占满一行，不空出一格
  const spansRow = (index: number) =>
    actions.length % 2 === 1 && index === actions.length - 1;

  const checkinDialog =
    (checkinOpen && signedIn) || checkinEverOpened ? (
      <Suspense fallback={null}>
        <CheckinDialog
          key={currentOwner ?? "guest"}
          open={checkinOpen && signedIn}
          onOpenChange={(next) => {
            if (next && !signedIn) {
              openLogin();
              return;
            }
            setCheckinOpen(next);
          }}
        />
      </Suspense>
    ) : null;

  if (rail) {
    return (
      <>
        <div
          role="group"
          aria-label={t("luchikey.home.quickTitle")}
          className="mt-[var(--lk-pane-gap-actions)] grid shrink-0 grid-cols-2 justify-items-center gap-1.5"
        >
          {actions.map((action, index) => (
            <HoverTip
              key={action.id}
              content={action.label}
              side="right"
              disableHoverableContent
            >
              <button
                type="button"
                aria-label={action.label}
                onClick={signedIn ? action.run : openLogin}
                className={cn(
                  "rounded-full motion-safe:transition-transform motion-safe:hover:-translate-y-px",
                  spansRow(index) && "col-span-2",
                )}
              >
                <RoundBadge tone={action.tone} size={32} icon={action.icon} />
              </button>
            </HoverTip>
          ))}
        </div>
        {checkinDialog}
      </>
    );
  }

  return (
    <>
      <div
        role="group"
        aria-label={t("luchikey.home.quickTitle")}
        className="mt-[var(--lk-pane-gap-actions)] grid shrink-0 grid-cols-2 gap-2"
      >
        {actions.map((action, index) => (
          <PillButton
            key={action.id}
            data-lk-pane-action=""
            variant="white"
            size="lg"
            fullWidth
            badge={
              <RoundBadge tone={action.tone} size={32} icon={action.icon} />
            }
            title={action.label}
            // 字号收紧并压低左右内边距，确保英文「Redeem / Check in」与中文四格在 280px 侧栏内不裁切
            className={cn(
              "h-[var(--lk-pane-action-h)] justify-start gap-1.5 pe-2.5 ps-1.5 text-[13px] leading-none",
              spansRow(index) && "col-span-2",
            )}
            onClick={signedIn ? action.run : openLogin}
          >
            {/* 按钮是 leading-none（文字居中），这里给回正常行高：truncate 会裁掉 y、g 的下半截 */}
            <span className="min-w-0 truncate leading-[18px]">
              {action.label}
            </span>
          </PillButton>
        ))}
      </div>
      {checkinDialog}
    </>
  );
}
