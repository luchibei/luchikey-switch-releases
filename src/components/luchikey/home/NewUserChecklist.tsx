import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BookOpen,
  Check,
  Gift,
  KeyRound,
  SlidersHorizontal,
  Wallet,
  X,
} from "lucide-react";
import {
  IconCircleButton,
  PillButton,
  type KitIcon,
} from "@/components/luchikey/kit";
import { cn } from "@/lib/utils";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { useTopUpState } from "../wallet/payment/useTopUpState";
import { useOnboardingProgress, type OnboardingProgress } from "./onboarding";

const HEADING_ID = "lk-home-checklist";

interface NewUserChecklistProps {
  /** 第 1 步（仅兑换码模式）：去钱包页兑换码 */
  onRedeem?: () => void;
  /** 第 2 步「新建 Key」：去 API Key 页并弹出新建 */
  onCreateKey: () => void;
  /** 第 3 步「去配置」：打开某个工具的快速配置 */
  onSetUpTool: () => void;
  /** 第 4 步「看教程」 */
  onOpenTutorial: () => void;
}

interface StepSpec {
  id: string;
  title: string;
  done: boolean;
  action: string;
  icon: KitIcon;
  onAction: () => void;
}

/**
 * 新手三步（登录后、还没有 Key 或还没把中转站配到任何工具时）：新建 Key → 配置到工具 →
 * 发第一条消息 / 看教程。前两步都做完（或者已经用过）就不再出现；也可以点「×」隐藏。
 */
export function NewUserChecklist(props: NewUserChecklistProps) {
  const progress = useOnboardingProgress();
  const [hiddenNow, setHiddenNow] = useState(false);
  if (!progress || !progress.visible || hiddenNow) return null;
  return (
    <ChecklistCard
      {...props}
      progress={progress}
      onHide={() => {
        progress.hide();
        setHiddenNow(true);
      }}
    />
  );
}

function ChecklistCard({
  onRedeem,
  onCreateKey,
  onSetUpTool,
  onOpenTutorial,
  progress,
  onHide,
}: NewUserChecklistProps & {
  progress: OnboardingProgress;
  onHide: () => void;
}) {
  const { t } = useTranslation();
  const payment = usePaymentCenter();
  const canTopUp = useTopUpState() === "available";
  const steps: StepSpec[] = [
    {
      id: "fund",
      title: t("luchikey.homeGlance.stepFund"),
      done: progress.hasBalance,
      action: canTopUp
        ? t("luchikey.homeGlance.stepFundAction")
        : t("luchikey.balanceAlert.redeem"),
      icon: canTopUp ? Wallet : Gift,
      onAction: canTopUp ? () => payment.openTopUp() : (onRedeem ?? (() => {})),
    },
    {
      id: "key",
      title: t("luchikey.homeGlance.stepKey"),
      done: progress.hasKey,
      action: t("luchikey.homeGlance.stepKeyAction"),
      icon: KeyRound,
      onAction: onCreateKey,
    },
    {
      id: "tool",
      title: t("luchikey.homeGlance.stepTool"),
      done: progress.toolConfigured,
      action: t("luchikey.homeGlance.stepToolAction"),
      icon: SlidersHorizontal,
      onAction: onSetUpTool,
    },
    {
      id: "message",
      title: t("luchikey.homeGlance.stepMessage"),
      done: progress.hasRequests,
      action: t("luchikey.homeGlance.stepMessageAction"),
      icon: BookOpen,
      onAction: onOpenTutorial,
    },
  ];
  const doneCount = steps.filter((step) => step.done).length;
  // 只有下一步用藏青主按钮，其余是次按钮
  const nextId = steps.find((step) => !step.done)?.id;

  return (
    <section
      aria-labelledby={HEADING_ID}
      data-testid="lk-home-checklist"
      className="lk-panel p-[18px]"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2
            id={HEADING_ID}
            className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
          >
            {t("luchikey.homeGlance.checklistTitle")}
            <span className="lk-num ms-2 text-[12.5px] font-semibold text-[var(--lk-ink-3)]">
              {t("luchikey.homeGlance.progress", {
                done: doneCount,
                total: steps.length,
              })}
            </span>
          </h2>
          <p className="m-0 mt-1 text-[13px] leading-5 text-[var(--lk-ink-3)]">
            {t("luchikey.homeGlance.checklistBody")}
          </p>
        </div>
        <IconCircleButton
          aria-label={t("luchikey.homeGlance.hideLabel")}
          icon={X}
          variant="ghost"
          size={32}
          className="-me-1.5 -mt-1.5"
          onClick={onHide}
        />
      </div>
      <ol className="m-0 mt-3 flex list-none flex-col gap-1.5 p-0">
        {steps.map((step, index) => (
          <ChecklistStep
            key={step.id}
            step={step}
            number={index + 1}
            primary={step.id === nextId}
          />
        ))}
      </ol>
    </section>
  );
}

function ChecklistStep({
  step,
  number,
  primary,
}: {
  step: StepSpec;
  number: number;
  primary: boolean;
}) {
  const { t } = useTranslation();
  return (
    <li
      data-testid={`lk-home-checklist-${step.id}`}
      data-done={step.done || undefined}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] bg-[var(--lk-page)] py-2 pe-2 ps-3"
    >
      <span
        aria-hidden="true"
        className={cn(
          "lk-num inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[13px] font-extrabold",
          step.done
            ? "bg-[var(--lk-status-ok-bg)] text-[var(--lk-status-ok-fg)]"
            : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)]",
        )}
      >
        {step.done ? <Check className="lk-icon h-4 w-4" /> : number}
      </span>
      <span
        className={cn(
          "min-w-0 flex-[1_1_180px] text-[13.5px] font-semibold leading-5",
          step.done ? "text-[var(--lk-ink-3)]" : "text-[var(--lk-ink-1)]",
        )}
      >
        {step.title}
        {step.done && (
          <span className="sr-only">{` ${t("luchikey.homeGlance.stepDone")}`}</span>
        )}
      </span>
      {step.done ? (
        <span
          aria-hidden="true"
          className="pe-2 text-[12.5px] font-semibold text-[var(--lk-status-ok-fg)]"
        >
          {t("luchikey.homeGlance.stepDone")}
        </span>
      ) : (
        <PillButton
          size="sm"
          variant={primary ? "primary" : "outline"}
          icon={step.icon}
          onClick={step.onAction}
        >
          {step.action}
        </PillButton>
      )}
    </li>
  );
}
