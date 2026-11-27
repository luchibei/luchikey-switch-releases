import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Mail, MailPlus } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { MAX_NOTIFY_EMAILS, type Profile } from "@/lib/api/relayProfile";
import { AccountRow, RowNote } from "../parts";
import { AddNotifyEmail } from "./AddNotifyEmail";
import { WarnNote } from "./NoteParts";
import { NotifyEmailItem } from "./NotifyEmailItem";

/**
 * 「收提醒的邮箱」：一直说清提醒实际发到哪里。和网关一致：列表空着时发到登录邮箱（第三方登录
 * 注册、还没有登录邮箱的账号就收不到）；列表里有邮箱时只发给已验证、开着的，登录邮箱不再收。
 * 最多 3 个，满了不再给「添加邮箱」。
 */
export function NotifyEmailsRow({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const lastProfileIdRef = useRef(profile.id);
  const emails = profile.balanceNotify.extraEmails;
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (lastProfileIdRef.current !== profile.id) {
      lastProfileIdRef.current = profile.id;
      setAdding(false);
    }
  }, [profile.id]);
  const addButton = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const wasAdding = useRef(false);

  // 表单关掉后把焦点还给「添加邮箱」；加满第 3 个没有按钮时焦点回列表容器，不掉到页面最上面
  useEffect(() => {
    if (wasAdding.current && !adding) {
      (addButton.current ?? listRef.current ?? containerRef.current)?.focus();
    }
    wasAdding.current = adding;
  }, [adding]);

  const active = emails.filter((entry) => entry.verified && !entry.disabled);
  const hint =
    emails.length > 0
      ? t("luchikey.notify.emails.listed")
      : profile.emailBound
        ? t("luchikey.notify.emails.fallback", { email: profile.email })
        : null;
  const warning =
    emails.length > 0
      ? active.length === 0
        ? t("luchikey.notify.emails.noActive")
        : null
      : profile.emailBound
        ? null
        : t("luchikey.notify.emails.noLoginEmail");
  const counter = { n: emails.length, max: MAX_NOTIFY_EMAILS };

  return (
    <AccountRow
      icon={Mail}
      tone="blue"
      title={t("luchikey.notify.emails.title")}
      hint={hint}
      trailing={
        <span className="lk-num text-[12.5px] font-bold text-[var(--lk-ink-2)]">
          <span aria-hidden="true">
            {t("luchikey.notify.emails.counter", counter)}
          </span>
          <span className="sr-only">
            {t("luchikey.notify.emails.counterLabel", counter)}
          </span>
        </span>
      }
    >
      <div
        ref={containerRef}
        tabIndex={-1}
        className="flex flex-col gap-2.5 outline-none"
      >
        {warning && <WarnNote>{warning}</WarnNote>}
        {emails.length > 0 && (
          <ul
            ref={listRef}
            tabIndex={-1}
            aria-label={t("luchikey.notify.emails.title")}
            className="m-0 flex list-none flex-col gap-2 p-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
          >
            {emails.map((entry) => (
              <NotifyEmailItem
                key={entry.email}
                entry={entry}
                onRemovedFocus={() =>
                  (
                    listRef.current ??
                    addButton.current ??
                    containerRef.current
                  )?.focus()
                }
              />
            ))}
          </ul>
        )}
        {adding ? (
          <AddNotifyEmail
            existing={emails}
            firstEmail={emails.length === 0 && profile.emailBound}
            onClose={() => setAdding(false)}
          />
        ) : emails.length >= MAX_NOTIFY_EMAILS ? (
          <RowNote>
            {t("luchikey.notify.emails.maxReached", { max: MAX_NOTIFY_EMAILS })}
          </RowNote>
        ) : (
          <div>
            <PillButton
              ref={addButton}
              variant="soft"
              size="sm"
              icon={MailPlus}
              onClick={() => setAdding(true)}
            >
              {t("luchikey.notify.emails.add")}
            </PillButton>
          </div>
        )}
      </div>
    </AccountRow>
  );
}
