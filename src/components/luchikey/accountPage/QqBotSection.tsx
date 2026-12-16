import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MessagesSquare, RotateCw } from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import type { QqBindingState } from "@/lib/api/relayQqBot";
import { formatDate } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useQqBinding } from "../account/accountQueries";
import { AccountSection, AccountRow, RowNote } from "./parts";
import { QqBindFlow } from "./qq/QqBindFlow";

const SECTION_ID = "lk-account-qq-bot";

type QqBinding = NonNullable<QqBindingState["binding"]>;

/**
 * QQ 群账号绑定（和网页「个人设置」里的一样）：已绑定时显示绑定的 QQ；没绑定时用绑定码绑定。
 * 站长没开 QQ 机器人、也没绑定过时整块不显示（网页也是这样）；还没取到时先不占位置，免得闪一下
 * 又消失。网关没有这项功能（404）时也不显示；别的原因没取到时说一声、给「重试」。
 * 网页上用户自己也解不了绑，这里同样不给。
 */
export function QqBotSection() {
  const { t } = useTranslation();
  const binding = useQqBinding();
  const [refreshing, setRefreshing] = useState(false);
  const focusRef = useRef<HTMLDivElement>(null);
  const data = binding.data;

  // 只有手动刷新时按钮才转圈：自动查看时不转，免得每 5 秒闪一下
  const refresh = async () => {
    setRefreshing(true);
    try {
      await binding.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  if (!data) {
    if (!binding.isError || isNotFound(binding.error)) return null;
    return (
      <QqSection>
        <div className="flex flex-wrap items-center gap-3">
          <FormErrorAlert>
            {t("luchikey.qqBot.loadFailed", {
              error: relayErrorMessage(t, binding.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={binding.isFetching}
            onClick={() => void refresh()}
          >
            {t("luchikey.qqBot.retry")}
          </PillButton>
        </div>
      </QqSection>
    );
  }
  if (!data.enabled && !data.binding) return null;

  return (
    <QqSection>
      {/* 绑定成功后焦点放在这里：「确认」按钮跟着整块换掉了，焦点不能掉到页面最上面 */}
      <div
        ref={focusRef}
        tabIndex={-1}
        className="flex flex-col gap-2.5 rounded-[var(--lk-radius-card)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
      >
        {data.binding ? (
          <QqBoundRow binding={data.binding} botEnabled={data.enabled} />
        ) : (
          <QqBindFlow
            state={data}
            refreshing={refreshing}
            refreshError={binding.isError ? binding.error : null}
            onRefresh={() => void refresh()}
            onBound={() => focusRef.current?.focus()}
          />
        )}
      </div>
    </QqSection>
  );
}

function QqSection({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <AccountSection
      id={SECTION_ID}
      title={t("luchikey.qqBot.title")}
      description={t("luchikey.qqBot.hint")}
    >
      {children}
    </AccountSection>
  );
}

/** 网关没有这项功能 */
function isNotFound(error: unknown): boolean {
  return isRelayError(error) && error.kind === "notFound";
}

/** 已绑定：昵称（没有时写 OpenID）、等宽的 OpenID、绑定日期；机器人暂停时补一句绑定还在 */
function QqBoundRow({
  binding,
  botEnabled,
}: {
  binding: QqBinding;
  botEnabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const date = binding.boundAt
    ? formatDate(binding.boundAt, i18n.language)
    : null;
  const nickname = binding.nickname.trim();
  // 有昵称时 OpenID 放在下面一行；没有昵称时标题就是 OpenID
  const hint =
    nickname || date ? (
      <>
        {nickname && (
          <span className="break-all font-mono">{binding.memberId}</span>
        )}
        {nickname && date && <span aria-hidden="true"> · </span>}
        {date && t("luchikey.qqBot.boundOn", { date })}
      </>
    ) : undefined;
  return (
    <AccountRow
      icon={MessagesSquare}
      tone="green"
      title={
        <span className={cn("break-all", !nickname && "font-mono")}>
          {nickname || binding.memberId}
        </span>
      }
      hint={hint}
      trailing={
        <StatusPill tone="ok" size="sm">
          {t("luchikey.qqBot.bound")}
        </StatusPill>
      }
    >
      {!botEnabled && <RowNote>{t("luchikey.qqBot.botPaused")}</RowNote>}
    </AccountRow>
  );
}
