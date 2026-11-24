import { useTranslation } from "react-i18next";
import { KeyRound, LogIn, Plus, RotateCw, TriangleAlert } from "lucide-react";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";

/** 加载时先画两行 Key 的轮廓（和真的行差不多高，加载完页面不跳） */
const SKELETON_ROWS = [0, 1] as const;

/** 没登录：一句话 + 登录 */
export function KeysSignedOut({ onSignIn }: { onSignIn: () => void }) {
  const { t } = useTranslation();
  return (
    <section className="lk-row flex flex-wrap items-center gap-4 p-5">
      <RoundBadge tone="blue" size={44} icon={KeyRound} />
      <p className="m-0 min-w-0 flex-[1_1_200px] text-[15px] font-bold leading-[22px] text-[var(--lk-ink-1)]">
        {t("luchikey.home.signedOutTitle")}
      </p>
      <PillButton icon={LogIn} onClick={onSignIn}>
        {t("luchikey.home.signIn")}
      </PillButton>
    </section>
  );
}

/** 加载中：卡面和明细的轮廓（不想动的系统上不闪） */
export function KeysLoading() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <span role="status" className="sr-only">
        {t("common.loading")}
      </span>
      {SKELETON_ROWS.map((row) => (
        <div
          key={row}
          aria-hidden="true"
          className="lk-row flex items-center gap-[22px] p-4 motion-safe:animate-pulse"
        >
          <span className="h-[106px] w-[168px] shrink-0 rounded-2xl bg-[var(--lk-fill-hover)]" />
          <span className="flex min-w-0 flex-1 flex-col gap-3">
            <span className="h-5 w-2/5 rounded-full bg-[var(--lk-fill-hover)]" />
            <span className="h-4 w-4/5 rounded-full bg-[var(--lk-fill)]" />
            <span className="h-3 w-full rounded-full bg-[var(--lk-fill)]" />
          </span>
        </div>
      ))}
    </div>
  );
}

/** 列表没加载出来（也没有旧数据可显示）：原因 + 重试 */
export function KeysLoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="lk-row flex flex-wrap items-center gap-4 p-5">
      <RoundBadge tone="amber" size={40} icon={TriangleAlert} />
      <p className="m-0 min-w-0 flex-[1_1_220px] text-[13.5px] leading-5 text-[var(--lk-ink-2)]">
        {message}
      </p>
      <PillButton variant="outline" icon={RotateCw} onClick={onRetry}>
        {t("luchikey.home.retry")}
      </PillButton>
    </section>
  );
}

/** 还没有 Key：一个虚线的空卡位 + 说明 + 新建 */
export function KeysEmpty({
  canCreate,
  onCreate,
}: {
  canCreate: boolean;
  onCreate: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="lk-panel flex flex-col items-center px-6 py-10 text-center">
      <span
        aria-hidden="true"
        className="flex h-[106px] w-[168px] items-center justify-center rounded-2xl border-[1.5px] border-dashed border-[var(--lk-dash)]"
      >
        <RoundBadge tone="blue" size={40} icon={KeyRound} />
      </span>
      <h2 className="m-0 mt-5 text-[17px] font-extrabold leading-6 text-[var(--lk-ink-1)]">
        {t("luchikey.keys.empty")}
      </h2>
      <p className="m-0 mt-1 max-w-[360px] text-[13px] leading-5 text-[var(--lk-ink-3)]">
        {t("luchikey.keys.emptyHint")}
      </p>
      <PillButton
        className="mt-5"
        icon={Plus}
        disabled={!canCreate}
        onClick={onCreate}
      >
        {t("luchikey.keys.create")}
      </PillButton>
    </section>
  );
}
