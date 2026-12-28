import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bird, Lock, LogIn, RotateCw } from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  RoundBadge,
} from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import type { GlobalPage } from "@/lib/navigation";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useRelayAccountActions } from "../account/RelayAccountProvider";
import { ContactSupportLink } from "../support/contact/ContactSupportLink";

/* 作品页的整页状态：没登录、加载中、读取失败、没开放、没有作品（照抽奖页） */

export function PelicanSignedOut() {
  const { t } = useTranslation();
  const { openLogin } = useRelayAccountActions();
  return (
    <div className="lk-row flex flex-col items-center gap-3 px-6 py-10 text-center">
      <RoundBadge icon={Bird} tone="purple" size={44} />
      <p className="m-0 text-[13px] leading-5 text-[var(--lk-ink-2)]">
        {t("luchikey.pelican.signedOut")}
      </p>
      <PillButton icon={LogIn} onClick={openLogin}>
        {t("luchikey.pelican.signIn")}
      </PillButton>
    </div>
  );
}

export function PelicanEmpty({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div
      data-testid="lk-pelican-empty"
      className="lk-row flex flex-col items-center gap-2 px-6 py-10 text-center"
    >
      <RoundBadge icon={Bird} tone="purple" size={44} />
      <p className="m-0 text-[15px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]">
        {title}
      </p>
      <p className="m-0 max-w-[420px] text-[13px] leading-5 text-[var(--lk-ink-3)]">
        {body}
      </p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** 回到「全部功能」看看别的 */
export function PelicanAllFeaturesButton({
  onNavigate,
}: {
  onNavigate: (page: GlobalPage) => void;
}) {
  const { t } = useTranslation();
  return (
    <PillButton variant="outline" onClick={() => onNavigate("lkAll")}>
      {t("luchikey.pelican.allFeatures")}
    </PillButton>
  );
}

/** 403 无访问权限：不展示无效的重试按钮，引导联系客服或返回全部功能 */
export function PelicanForbidden({
  onNavigate,
}: {
  onNavigate: (page: GlobalPage) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="lk-pelican-forbidden"
      className="lk-row flex flex-col items-center gap-2.5 px-6 py-10 text-center"
    >
      <RoundBadge icon={Lock} tone="amber" size={44} />
      <p className="m-0 text-[15px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]">
        {t("luchikey.pelican.forbiddenTitle")}
      </p>
      <p className="m-0 max-w-[420px] text-[13px] leading-5 text-[var(--lk-ink-3)]">
        {t("luchikey.pelican.forbiddenBody")}
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
        <PelicanAllFeaturesButton onNavigate={onNavigate} />
        <ContactSupportLink />
      </div>
    </div>
  );
}

/** 列表读取失败：说原因，加「重试」（403 权限拒绝时不展示重试；已有旧列表时放在列表上面） */
export function PelicanLoadFailed({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const forbidden = isRelayError(error) && error.kind === "forbidden";
  return (
    <div className="flex flex-wrap items-center gap-3">
      <FormErrorAlert>
        {t("luchikey.pelican.loadFailed", {
          error: relayErrorMessage(t, error),
        })}
      </FormErrorAlert>
      {!forbidden && (
        <PillButton
          variant="outline"
          icon={RotateCw}
          loading={retrying}
          onClick={onRetry}
        >
          {t("luchikey.pelican.retry")}
        </PillButton>
      )}
    </div>
  );
}

/** 列表加载中：2 行 × 4 张 4:3 灰卡 */
export function PelicanSkeleton() {
  const { t } = useTranslation();
  return (
    <>
      <p role="status" className="sr-only">
        {t("luchikey.pelican.stage.loading")}
      </p>
      <ul
        aria-hidden="true"
        data-testid="lk-pelican-skeleton"
        className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 p-0"
      >
        {Array.from({ length: 8 }, (_, index) => (
          <li
            key={index}
            className="aspect-[4/3] rounded-[var(--lk-radius-card)] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        ))}
      </ul>
    </>
  );
}
