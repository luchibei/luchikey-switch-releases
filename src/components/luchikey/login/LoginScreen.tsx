import { useId } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, LogIn } from "lucide-react";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import { toast } from "@/lib/toast";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { LoginBrandPanel } from "./LoginBrandPanel";
import { LoginForm } from "./LoginForm";
import { LoginTitleBar } from "./LoginTitleBar";

/** 登录成功的提示停多久：登录没能保存在这台电脑上时多停一会儿，让用户看清 */
const SIGNED_IN_TOAST_MS = 3000;
const NOT_REMEMBERED_TOAST_MS = 8000;

/**
 * 整窗的登录页（风格 D）：顶上 44px 标题条（标志 + 窗口按钮），左边铺在窗口底色上的品牌区，
 * 右边一张圆角 28 的白纸放登录表单。没登录、也没点过「先不登录」时启动就显示；
 * 在别处点「登录」也会打开它。
 */
export function LoginScreen() {
  const { t } = useTranslation();
  const { completeLogin, skipLogin } = useRelayAccount();
  const openConsole = useOpenRelayConsole();
  const titleId = useId();

  const handleSignedIn = (status: RelayAccountStatus) => {
    completeLogin(status);
    toast.success(
      t("luchikey.login.signedIn", { email: status.user?.email ?? "" }),
      {
        description: status.remembered
          ? undefined
          : t("luchikey.login.notRemembered"),
        duration: status.remembered
          ? SIGNED_IN_TOAST_MS
          : NOT_REMEMBERED_TOAST_MS,
      },
    );
  };

  return (
    <div
      className="lk-window flex h-screen flex-col overflow-hidden text-[var(--lk-ink-1)]"
      data-testid="luchikey-login-screen"
    >
      <LoginTitleBar />

      {/* 内容比窗口高时整页滚动、从顶部排起；够高时白纸铺到窗口底部。四周留白和主界面一样
          （上 8、左右下 16），白纸的上、右、下边和登录后主界面的白纸对齐 */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full items-stretch gap-3 pb-4 pe-4 ps-4 pt-2">
          <LoginBrandPanel />
          <section
            aria-labelledby={titleId}
            className="lk-shadow-sheet flex min-w-0 flex-[1_1_460px] flex-col rounded-[var(--lk-radius-sheet)] bg-[var(--lk-page)]"
          >
            <div className="m-auto flex w-full max-w-[408px] flex-col gap-4 px-7 py-5">
              <LoginSheetHeader titleId={titleId} />
              <LoginForm onSignedIn={handleSignedIn} />
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-[var(--lk-line)] pt-2.5">
                <PillButton
                  variant="link"
                  className="-ms-4"
                  onClick={() => void openConsole("register")}
                >
                  {t("luchikey.login.register")}
                </PillButton>
                <PillButton
                  variant="ghost"
                  trailingIcon={ArrowRight}
                  className="-me-4"
                  onClick={skipLogin}
                >
                  {t("luchikey.login.skip")}
                </PillButton>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

/** 白纸上的表头：圆形图标 + 标题 + 副标题（副标题可以换行，不截断） */
function LoginSheetHeader({ titleId }: { titleId: string }) {
  const { t } = useTranslation();
  return (
    <header className="flex items-center gap-3.5">
      <RoundBadge tone="navy" size={44} icon={LogIn} />
      <div className="min-w-0">
        <h1
          id={titleId}
          className="m-0 text-[22px] font-extrabold leading-7 tracking-[-0.01em] text-[var(--lk-ink-1)]"
        >
          {t("luchikey.login.title")}
        </h1>
        <p className="m-0 mt-px text-[13px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.login.subtitle")}
        </p>
      </div>
    </header>
  );
}
