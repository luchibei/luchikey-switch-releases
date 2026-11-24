import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { WindowControlsContext } from "@/components/shell/AppPageHeader";
import { DRAG_REGION_ATTR, DRAG_REGION_STYLE } from "@/lib/platform";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import { toast } from "@/lib/toast";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { LoginForm } from "./LoginForm";

const NO_DRAG = { WebkitAppRegion: "no-drag" } as React.CSSProperties;

/**
 * 整窗的登录页：左边品牌区，右边登录卡。没登录、也没点过「先不登录」时启动就显示；
 * 在别处点「登录」也会打开它。
 */
export function LoginScreen() {
  const { t } = useTranslation();
  const { completeLogin, skipLogin } = useRelayAccount();
  const windowControls = useContext(WindowControlsContext);
  const dragAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;

  const handleSignedIn = (status: RelayAccountStatus) => {
    completeLogin(status);
    toast.success(
      t("luchikey.login.signedIn", { email: status.user?.email ?? "" }),
      {
        description: status.remembered
          ? undefined
          : t("luchikey.login.notRemembered"),
        duration: status.remembered ? 3000 : 8000,
      },
    );
  };

  const points = [
    t("luchikey.login.point1"),
    t("luchikey.login.point2"),
    t("luchikey.login.point3"),
  ];

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-app text-fg-1"
      data-testid="luchikey-login-screen"
    >
      <div
        className="flex h-11 shrink-0 items-center justify-end px-2"
        {...dragAttr}
        style={DRAG_REGION_STYLE as React.CSSProperties}
      >
        {windowControls && (
          <div className="flex items-center gap-1" style={NO_DRAG}>
            {windowControls}
          </div>
        )}
      </div>

      {/* 用 m-auto 居中：内容比窗口高时从顶部排起、可以滚动（items-center 会把顶部裁掉） */}
      <div className="flex min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        <div className="m-auto flex w-full max-w-[920px] items-stretch gap-6 py-1">
          <section className="lk-hero hidden flex-1 flex-col justify-between p-9 md:flex">
            <div>
              <div className="flex items-center gap-3">
                <img
                  src={luchikeyLogo}
                  alt=""
                  draggable={false}
                  className="h-10 w-10 rounded-xl bg-white/90 p-1"
                />
                <span className="text-[24px] font-semibold tracking-tight">
                  LuchiKey
                </span>
              </div>
              <p className="mt-8 text-[26px] font-semibold leading-[36px]">
                {t("luchikey.login.tagline")}
              </p>
            </div>
            <ul className="mt-10 space-y-3">
              {points.map((point) => (
                <li
                  key={point}
                  className="flex items-start gap-2.5 text-body text-white/90"
                >
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/20">
                    <Check className="h-3.5 w-3.5" aria-hidden />
                  </span>
                  {point}
                </li>
              ))}
            </ul>
          </section>

          <section className="lk-card w-full max-w-[400px] shrink-0 px-8 py-6 md:w-[400px]">
            <h1 className="text-[22px] font-semibold text-fg-1">
              {t("luchikey.login.title")}
            </h1>
            <p className="mb-4 mt-1 text-body text-fg-3">
              {t("luchikey.login.subtitle")}
            </p>
            <LoginForm onSignedIn={handleSignedIn} />
            <div className="mt-6 border-t border-[var(--lk-border)] pt-4 text-center">
              <button
                type="button"
                className="text-caption text-fg-3 hover:text-fg-1 hover:underline"
                onClick={skipLogin}
              >
                {t("luchikey.login.skip")}
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
