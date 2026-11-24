import { useTranslation } from "react-i18next";
import { CalendarCheck, CircleDollarSign, Gift, Plus } from "lucide-react";
import {
  PillButton,
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import type { GlobalPage } from "@/lib/navigation";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { requestCreateKey } from "../keys/createKeyIntent";
import { requestRedeemFocus } from "../wallet/redeemIntent";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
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
 * 悬停提示里。
 */
export function QuickActions({ onSelectPage }: QuickActionsProps) {
  const { t } = useTranslation();
  const { signedIn, openLogin, watchRecharge } = useRelayAccount();
  const openConsole = useOpenRelayConsole();
  const rail = useShellRail();

  const actions: QuickAction[] = [
    {
      id: "recharge",
      label: t("luchikey.home.recharge"),
      icon: CircleDollarSign,
      tone: "green",
      run: () => {
        // 打开充值后盯着余额，到账了提示
        watchRecharge();
        void openConsole("purchase");
      },
    },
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
      label: t("luchikey.home.checkin"),
      icon: CalendarCheck,
      tone: "purple",
      run: () => void openConsole("checkin"),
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

  if (rail) {
    return (
      <div
        role="group"
        aria-label={t("luchikey.home.quickTitle")}
        className="mt-[var(--lk-pane-gap-actions)] grid shrink-0 grid-cols-2 justify-items-center gap-1.5"
      >
        {actions.map((action) => (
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
              className="rounded-full motion-safe:transition-transform motion-safe:hover:-translate-y-px"
            >
              <RoundBadge tone={action.tone} size={32} icon={action.icon} />
            </button>
          </HoverTip>
        ))}
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={t("luchikey.home.quickTitle")}
      className="mt-[var(--lk-pane-gap-actions)] grid shrink-0 grid-cols-2 gap-2"
    >
      {actions.map((action) => (
        <PillButton
          key={action.id}
          variant="white"
          size="lg"
          fullWidth
          badge={<RoundBadge tone={action.tone} size={32} icon={action.icon} />}
          // 字号照效果图 13.5；行高跟在字号后面写，不然 tailwind-merge 会把 leading-none 去掉
          className="h-[var(--lk-pane-action-h)] justify-start text-[13.5px] leading-none"
          onClick={signedIn ? action.run : openLogin}
        >
          {/* 按钮是 leading-none（文字居中），这里给回正常行高：truncate 会裁掉 y、g 的下半截 */}
          <span className="min-w-0 truncate leading-[18px]">
            {action.label}
          </span>
        </PillButton>
      ))}
    </div>
  );
}
