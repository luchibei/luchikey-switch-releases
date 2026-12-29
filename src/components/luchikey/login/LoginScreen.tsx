import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowRight,
  KeyRound,
  LockKeyhole,
  LogIn,
  TriangleAlert,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import {
  IconCircleButton,
  PillButton,
  RoundBadge,
  isImeComposing,
} from "@/components/luchikey/kit";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import { toast } from "@/lib/toast";
import { ContactSupportLink } from "../support/contact/ContactSupportLink";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { useGatewaySettings } from "../account/queries";
import {
  formatSessionExpiredMessage,
  useRelayAccount,
  useRelayTransientState,
} from "../account/RelayAccountProvider";
import { ForgotPasswordForm } from "./ForgotPasswordForm";
import { LoginBrandPanel } from "./LoginBrandPanel";
import { LoginForm } from "./LoginForm";
import { LoginNotice } from "./LoginNotice";
import { LoginTitleBar } from "./LoginTitleBar";
import { RegisterForm } from "./RegisterForm";
import { ResetPasswordForm } from "./ResetPasswordForm";
import { entryModes, type EntryMode } from "./loginEntries";

/** 登录成功的提示停多久：登录没能保存在这台电脑上时多停一会儿，让用户看清 */
const SIGNED_IN_TOAST_MS = 3000;
const NOT_REMEMBERED_TOAST_MS = 8000;

/** 注册页带着打开时的站点设置：设置正好在重新读取时（没有数据）表单也不会空掉 */
type LoginView =
  | { name: "login" }
  | { name: "register"; settings: GatewaySettings }
  | { name: "forgot" }
  | { name: "reset" };

type ViewName = LoginView["name"];
type Intent = "register" | "forgot";

const HEADERS: Record<
  ViewName,
  { icon: LucideIcon; title: string; subtitle: string }
> = {
  login: {
    icon: LogIn,
    title: "luchikey.login.title",
    subtitle: "luchikey.login.subtitle",
  },
  register: {
    icon: UserPlus,
    title: "luchikey.auth.registerTitle",
    subtitle: "luchikey.auth.registerSubtitle",
  },
  forgot: {
    icon: KeyRound,
    title: "luchikey.auth.forgotTitle",
    subtitle: "luchikey.auth.forgotSubtitle",
  },
  reset: {
    icon: LockKeyhole,
    title: "luchikey.auth.resetTitle",
    subtitle: "luchikey.auth.resetSubtitle",
  },
};

/**
 * 整窗的登录页（风格 D）：顶上 44px 标题条（标志 + 窗口按钮），左边铺在窗口底色上的品牌区，
 * 右边一张圆角 28 的白纸。白纸上依次是登录、注册、找回密码（发邮件）、重设密码（贴链接）
 * 四个视图；站点设置决定注册、找回密码在应用里做还是打开网页。没登录、也没点过「先不登录」
 * 时启动就显示；在别处点「登录」、改密码等之后应用自己退出时也会打开它。
 */
export function LoginScreen({ onOpenProxy }: { onOpenProxy?: () => void }) {
  const { t } = useTranslation();
  const { completeLogin, skipLogin, showLoginNotice, sessionError } =
    useRelayAccount();
  const { loginNotice } = useRelayTransientState();
  const openConsole = useOpenRelayConsole();
  const settingsQuery = useGatewaySettings(true);
  const settings = settingsQuery.data;
  const modes = entryModes(settings, settingsQuery.isError);
  const titleId = useId();
  const noticeId = useId();
  const sheetRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<LoginView>({ name: "login" });
  // 各个视图带着同一个邮箱：登录页填了的，到找回密码、注册里接着用，反过来也一样
  const [email, setEmail] = useState(() => loginNotice?.email ?? "");
  // 站点设置还没读到时点了「注册」「忘记密码」：先转圈，读到后接着办
  const [queued, setQueued] = useState<Intent | null>(null);
  // 表单正在提交中：锁住视图切换、返回、Esc 和「先不登录」
  const [formBusy, setFormBusy] = useState(false);

  const handleSignedIn = (
    status: RelayAccountStatus,
    via: "login" | "register" | "emailCodeCreated",
  ) => {
    completeLogin(status);
    toast.success(
      t(
        via === "register"
          ? "luchikey.auth.register.signedIn"
          : via === "emailCodeCreated"
            ? "luchikey.auth.emailCode.createdSignedIn"
            : "luchikey.login.signedIn",
        { email: status.user?.email ?? "" },
      ),
      {
        description: status.remembered
          ? undefined
          : t("luchikey.login.notRemembered"),
        duration: status.remembered
          ? via === "emailCodeCreated"
            ? 5000
            : SIGNED_IN_TOAST_MS
          : NOT_REMEMBERED_TOAST_MS,
      },
    );
  };

  const openIntent = useCallback(
    (intent: Intent, mode: EntryMode) => {
      if (mode === "pending") {
        setQueued(intent);
      } else if (mode === "web") {
        void openConsole(intent === "register" ? "register" : "forgotPassword");
      } else if (mode === "native" && settings) {
        setFormBusy(false);
        setView(
          intent === "register"
            ? { name: "register", settings }
            : { name: "forgot" },
        );
      }
      // closed：注册那里换成一句「暂不开放注册」，忘记密码那里登录表单自己说明
    },
    [openConsole, settings],
  );

  useEffect(() => {
    if (queued === null) return;
    const mode = queued === "register" ? modes.register : modes.forgot;
    if (mode === "pending") return;
    setQueued(null);
    openIntent(queued, mode);
  }, [queued, modes.register, modes.forgot, openIntent]);

  const showView = useCallback((next: LoginView, nextEmail?: string) => {
    setFormBusy(false);
    if (nextEmail !== undefined) setEmail(nextEmail);
    setView(next);
  }, []);

  // 二级视图（注册 / 找回 / 重设）支持全屏按 Esc 返回登录页，但有模态对话框（协议全文、联系客服）
  // 打开或焦点落在 Portal 弹窗内时不拦截，以免 Esc 关闭弹窗的同时误销毁正在填写的表单。
  useEffect(() => {
    if (view.name === "login") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        formBusy ||
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeComposing({ nativeEvent: event })
      ) {
        return;
      }
      if (
        document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
      ) {
        return;
      }
      if (
        event.target instanceof Node &&
        event.target !== document.body &&
        event.target !== document.documentElement &&
        !screenRef.current?.contains(event.target)
      ) {
        return;
      }
      event.preventDefault();
      showView({ name: "login" });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [formBusy, view.name, showView]);

  const dismissNotice = () => {
    showLoginNotice(null);
    // 关掉的按钮带着焦点一起没了：交给表单第一格，键盘用户不会掉回页面最前面
    sheetRef.current?.querySelector<HTMLInputElement>("form input")?.focus();
  };

  const body = (() => {
    switch (view.name) {
      case "register":
        return (
          <RegisterForm
            settings={settings ?? view.settings}
            initialEmail={email}
            onEmailChange={setEmail}
            onRegistered={(status) => handleSignedIn(status, "register")}
            onSignIn={(address) => showView({ name: "login" }, address)}
            onBusyChange={setFormBusy}
            onOpenProxy={onOpenProxy}
          />
        );
      case "forgot":
        return (
          <ForgotPasswordForm
            initialEmail={email}
            onEmailChange={setEmail}
            onSignIn={(address) => showView({ name: "login" }, address)}
            onReset={() => showView({ name: "reset" })}
            onOpenWeb={() => void openConsole("forgotPassword")}
            settings={settings}
            onSignedIn={(status) => handleSignedIn(status, "login")}
            onBusyChange={setFormBusy}
            onOpenProxy={onOpenProxy}
            onRetrySettings={() => {
              if (settingsQuery.isError) void settingsQuery.refetch();
            }}
          />
        );
      case "reset":
        return (
          <ResetPasswordForm
            onDone={(address) => showView({ name: "login" }, address)}
            onResend={(address) => showView({ name: "forgot" }, address)}
            onBusyChange={setFormBusy}
          />
        );
      default:
        return (
          <>
            {loginNotice ? (
              <LoginNotice
                id={noticeId}
                notice={loginNotice}
                onDismiss={dismissNotice}
              />
            ) : sessionError ? (
              <div
                role="status"
                className="mb-4 flex items-start gap-2.5 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3.5 py-2.5 text-[13px] leading-5 text-[var(--lk-ink-1)]"
              >
                <TriangleAlert
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--lk-status-warn-fg)]"
                />
                <span className="min-w-0 flex-1">
                  {formatSessionExpiredMessage(t, sessionError)}
                </span>
              </div>
            ) : null}
            <LoginForm
              initialEmail={email}
              onEmailChange={setEmail}
              onSignedIn={(status) => handleSignedIn(status, "login")}
              onCreatedAccount={(status) =>
                handleSignedIn(status, "emailCodeCreated")
              }
              onForgot={() => openIntent("forgot", modes.forgot)}
              forgotClosed={modes.forgot === "closed"}
              forgotBusy={queued === "forgot"}
              noticeId={loginNotice ? noticeId : undefined}
              onBusyChange={setFormBusy}
              onOpenProxy={onOpenProxy}
              preferSwitchAccountHint={Boolean(
                loginNotice || sessionError || email.trim(),
              )}
            />
          </>
        );
    }
  })();

  return (
    <div
      ref={screenRef}
      className="lk-window flex h-screen flex-col overflow-hidden text-[var(--lk-ink-1)]"
      data-testid="luchikey-login-screen"
    >
      <LoginTitleBar />

      {/* 内容比窗口高时整页滚动、从顶部排起；够高时白纸铺到窗口底部。四周留白和主界面一样
          （上 8、左右下 16），白纸的上、右、下边和登录后主界面的白纸对齐 */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full items-stretch gap-3 pb-4 pe-4 ps-4 pt-2">
          <LoginBrandPanel disabled={formBusy} />
          <section
            aria-labelledby={titleId}
            className="lk-shadow-sheet flex min-w-0 flex-[1_1_460px] flex-col rounded-[var(--lk-radius-sheet)] bg-[var(--lk-page)]"
          >
            <div
              ref={sheetRef}
              className="m-auto flex w-full max-w-[432px] flex-col gap-3.5 px-7 py-4 [@media(max-height:860px)]:gap-2 [@media(max-height:860px)]:py-2.5"
            >
              <LoginSheetHeader
                titleId={titleId}
                view={view.name}
                disabled={formBusy}
                onBack={() => showView({ name: "login" })}
              />
              {body}
            </div>
            <div
              data-testid="lk-login-footer"
              className="sticky bottom-0 mt-auto rounded-b-[var(--lk-radius-sheet)] border-t border-[var(--lk-line-soft)] bg-[color-mix(in_srgb,var(--lk-page)_95%,transparent)] px-7 py-2 backdrop-blur-sm [@media(prefers-reduced-transparency:reduce)]:bg-[var(--lk-page)] [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none"
            >
              <div className="mx-auto flex w-full max-w-[432px] flex-col gap-0.5">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  {view.name === "login" ? (
                    <RegisterEntry
                      mode={modes.register}
                      busy={queued === "register"}
                      disabled={formBusy}
                      onOpen={() => openIntent("register", modes.register)}
                    />
                  ) : null}
                  {view.name === "login" &&
                  settingsQuery.isError &&
                  onOpenProxy ? (
                    <PillButton
                      variant="link"
                      disabled={formBusy}
                      onClick={onOpenProxy}
                    >
                      {t("luchikey.nav.checkProxy")}
                    </PillButton>
                  ) : null}
                  <PillButton
                    variant="ghost"
                    trailingIcon={ArrowRight}
                    disabled={formBusy}
                    className={
                      view.name === "login" ? "-me-4" : "-me-4 ms-auto"
                    }
                    onClick={skipLogin}
                  >
                    {t("luchikey.login.skip")}
                  </PillButton>
                </div>
                <LoginHelpLine />
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

/** 白纸上的表头：返回箭头（二级视图）+ 圆形图标 + 标题 + 副标题（副标题可以换行，不截断） */
function LoginSheetHeader({
  titleId,
  view,
  disabled = false,
  onBack,
}: {
  titleId: string;
  view: ViewName;
  disabled?: boolean;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const header = HEADERS[view];
  return (
    <header className="flex items-center gap-3.5">
      {view !== "login" && (
        <IconCircleButton
          variant="ghost"
          size={36}
          icon={ArrowLeft}
          disabled={disabled}
          aria-label={t("luchikey.auth.backToLogin")}
          className="-ms-2 shrink-0"
          onClick={onBack}
        />
      )}
      <RoundBadge tone="navy" size={44} icon={header.icon} />
      <div className="min-w-0">
        <h1
          id={titleId}
          className="m-0 text-[22px] font-extrabold leading-7 tracking-[-0.01em] text-[var(--lk-ink-1)]"
        >
          {t(header.title)}
        </h1>
        <p className="m-0 mt-px text-balance text-[13px] leading-[18px] text-[var(--lk-ink-3)]">
          {t(header.subtitle)}
        </p>
      </div>
    </header>
  );
}

/** 底部的「注册账号」：站点没开放注册时换成一句灰字，设置还在读时点了先转圈 */
function RegisterEntry({
  mode,
  busy,
  disabled = false,
  onOpen,
}: {
  mode: EntryMode;
  busy: boolean;
  disabled?: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  if (mode === "closed") {
    return (
      <span className="flex h-9 items-center text-[13px] font-semibold text-[var(--lk-ink-3)]">
        {t("luchikey.auth.registerClosed")}
      </span>
    );
  }
  return (
    <PillButton
      variant="link"
      className="-ms-4"
      loading={busy}
      disabled={disabled}
      onClick={onOpen}
    >
      {t("luchikey.login.register")}
    </PillButton>
  );
}

/** 白纸最下面一行不显眼的「登录遇到问题？联系客服」：没登录也能找到客服 */
function LoginHelpLine() {
  const { t } = useTranslation();
  return (
    <p
      data-testid="lk-login-help"
      className="m-0 flex flex-wrap items-center justify-center gap-x-1 text-[12px] leading-[17px] text-[var(--lk-ink-3)]"
    >
      <span>{t("luchikey.contact.loginHelp")}</span>
      <ContactSupportLink
        topic={t("luchikey.contact.topics.loginHelp")}
        className="text-[12px]"
      />
    </p>
  );
}
