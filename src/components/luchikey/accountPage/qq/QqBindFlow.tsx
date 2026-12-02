import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, RotateCw, TimerOff } from "lucide-react";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  bindingCommand,
  qqBotApi,
  type QqBindingState,
} from "@/lib/api/relayQqBot";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { relayQueryKeys } from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { useCooldown } from "../../account/useCooldown";
import { AccountRow, RowNote } from "../parts";
import { QqCodeBox } from "./QqCodeBox";
import { QqPendingCard } from "./QqPendingCard";
import { codeDeadline } from "./qqCode";
import { useQqClaimPolling } from "./useQqClaimPolling";

type QqAction = "create" | "confirm";

interface ShownCode {
  readonly value: string;
  /** 过期的时刻（本机 `Date.now()` 的毫秒数） */
  readonly deadline: number;
}

interface Failure {
  readonly action: QqAction;
  readonly error: unknown;
}

const FAILED_KEYS: Readonly<Record<QqAction, string>> = {
  create: "luchikey.qqBot.createFailed",
  confirm: "luchikey.qqBot.confirmFailed",
};

/**
 * 这两个接口自己拒绝时只回 400 和一句中文、没有原因码：通用的「填写的内容有误」在这里说不通
 * （根本没有表单），换成按这个操作最常见的原因说怎么办。断网、限流、登录失效照常用通用提示。
 */
const REFUSED_KEYS: Readonly<Record<QqAction, string>> = {
  create: "luchikey.qqBot.createFailedHint",
  confirm: "luchikey.qqBot.confirmFailedHint",
};

interface QqBindFlowProps {
  state: QqBindingState;
  /** 正在手动刷新（「刷新」转圈；自动查看时不转，免得每 5 秒闪一下） */
  refreshing: boolean;
  /** 刷新或自动查看失败的原因；没有时 null */
  refreshError: unknown;
  onRefresh: () => void;
  /** 确认绑定成功：这一块马上换成「已绑定」，焦点先挪到外面，不掉到页面最上面 */
  onBound: () => void;
}

/**
 * 还没绑定：生成绑定码 → 在群里发「绑定 <码>」→ 认领的 QQ 身份出现（每 5 秒自动看一次）→ 核对后
 * 确认。绑定码只在这个组件的状态里：不进查询缓存（所以不用 useMutation）、不存本机、不写日志，
 * 提示里也不带；绑定成功、离开这一页或者退出登录，它跟着组件一起没了。
 */
export function QqBindFlow({
  state,
  refreshing,
  refreshError,
  onRefresh,
  onBound,
}: QqBindFlowProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const countdown = useCooldown();
  const [code, setCode] = useState<ShownCode | null>(null);
  const [busy, setBusy] = useState<QqAction | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const createRef = useRef<HTMLButtonElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<"created" | "failed" | null>(null);

  const live = code !== null && countdown.remaining > 0;
  const expired = code !== null && !live;
  const { pending } = state;
  useQqClaimPolling(live && pending === null);

  // 生成码时「生成」按钮会禁用；完成后焦点直接到「复制」，失败时回到「生成」
  useEffect(() => {
    if (busy !== null) return;
    const next = pendingFocus.current;
    if (!next) return;
    pendingFocus.current = null;
    if (
      document.activeElement !== document.body &&
      document.activeElement !== createRef.current
    ) {
      return;
    }
    if (next === "created" && live && code) {
      copyRef.current?.focus();
    } else if (next === "failed") {
      createRef.current?.focus();
    }
  }, [busy, live, code]);

  const run = async (
    action: QqAction,
    task: (target: ReturnType<typeof captureProfileTarget>) => Promise<void>,
  ) => {
    // 连点两下也只发一次：按钮要等下一次渲染才变灰
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setFailure(null);
    const target = captureProfileTarget(queryClient);
    try {
      await task(target);
      if (
        mountedRef.current &&
        isSameSessionTarget(queryClient, target) &&
        action === "create"
      ) {
        pendingFocus.current = "created";
      }
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return;
      if (mountedRef.current) {
        setFailure({ action, error });
        if (action === "create") pendingFocus.current = "failed";
      }
      reportError(error);
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setBusy(null);
    }
  };

  const createCode = () =>
    run("create", async (target) => {
      const result = await qqBotApi.createCode();
      if (!isSameSessionTarget(queryClient, target)) return;
      const receivedAt = Date.now();
      const deadline = codeDeadline(result.expiresAt, receivedAt);
      if (mountedRef.current) {
        setCode({ value: result.code, deadline });
        countdown.start((deadline - receivedAt) / 1000);
      }
      // 新码一生成旧码就作废，拿旧码认领的身份也跟着没了：马上重查一次
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.qqBinding,
      });
    });

  const confirm = (memberId: string) =>
    run("confirm", async (target) => {
      await qqBotApi.confirm(memberId);
      if (!isSameSessionTarget(queryClient, target)) return;
      if (mountedRef.current) {
        setCode(null);
        countdown.reset();
        onBound();
      }
      toast.success(t("luchikey.qqBot.confirmed"));
      // 等状态换成「已绑定」再放开按钮，免得这期间又点一次「确认」
      await queryClient.invalidateQueries({
        queryKey: relayQueryKeys.qqBinding,
      });
    });

  const failureAlert = failure && <FailureAlert failure={failure} />;

  return (
    <AccountRow
      icon={KeyRound}
      tone="blue"
      title={t("luchikey.qqBot.codeTitle")}
      hint={t("luchikey.qqBot.codeHint")}
      trailing={
        <>
          <PillButton
            ref={createRef}
            variant="soft"
            size="sm"
            loading={busy === "create"}
            disabled={busy !== null}
            onClick={() => void createCode()}
          >
            {code
              ? t("luchikey.qqBot.recreateCode")
              : t("luchikey.qqBot.createCode")}
          </PillButton>
          <PillButton
            variant="muted"
            size="sm"
            icon={RotateCw}
            aria-label={t("luchikey.qqBot.refreshLabel")}
            loading={refreshing}
            disabled={busy !== null}
            onClick={onRefresh}
          >
            {t("luchikey.qqBot.refresh")}
          </PillButton>
        </>
      }
    >
      <div className="flex flex-col gap-2.5">
        {live && code && (
          <QqCodeBox
            copyRef={copyRef}
            command={bindingCommand(code.value)}
            deadline={code.deadline}
            secondsLeft={countdown.remaining}
          />
        )}
        {expired && (
          <ExpiredNote>{t("luchikey.qqBot.codeExpired")}</ExpiredNote>
        )}
        {pending && (
          <QqPendingCard
            pending={pending}
            confirming={busy === "confirm"}
            disabled={busy !== null}
            error={failure?.action === "confirm" ? failureAlert : undefined}
            onConfirm={(memberId) => void confirm(memberId)}
          />
        )}
        {/* 确认失败的提示跟着认领卡；卡没了（认领过期）就放在这里，不丢 */}
        {failure && (failure.action === "create" || !pending) && failureAlert}
        {refreshError !== null && (
          <FormErrorAlert>
            {t("luchikey.qqBot.refreshFailed", {
              error: relayErrorMessage(t, refreshError),
            })}
          </FormErrorAlert>
        )}
        <RowNote>{t("luchikey.qqBot.emailHint")}</RowNote>
        {/* 一直在的读屏播报区：认领是自动查到的、码是自己过期的，看不见的人也要知道 */}
        <p role="status" className="sr-only">
          {pending
            ? t("luchikey.qqBot.pendingAnnounce")
            : expired
              ? t("luchikey.qqBot.codeExpired")
              : ""}
        </p>
      </div>
    </AccountRow>
  );
}

/** 绑定码过期了（浅黄底、带图标，不只靠颜色）：要重新生成才能接着绑 */
function ExpiredNote({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]">
      <TimerOff aria-hidden="true" className="lk-icon mt-px h-4 w-4 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

function FailureAlert({ failure }: { failure: Failure }) {
  const { t } = useTranslation();
  const refused =
    isRelayError(failure.error) && failure.error.kind === "invalidRequest";
  return (
    <FormErrorAlert>
      {t(FAILED_KEYS[failure.action], {
        error: refused
          ? t(REFUSED_KEYS[failure.action])
          : relayErrorMessage(t, failure.error),
      })}
    </FormErrorAlert>
  );
}
