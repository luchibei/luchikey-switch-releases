import { useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { Passkey } from "@/lib/api/relayPasskeys";
import { PasskeyDeleteDialog } from "./PasskeyDeleteDialog";
import { PasskeyItem } from "./PasskeyItem";

/**
 * 通行密钥的列表。删除共用一个对话框：关的时候还记着刚才那一把（关闭动画里名字不变空）。
 */
export function PasskeyList({
  passkeys,
  canDelete,
  email,
  fallbackFocusRef,
}: {
  passkeys: readonly Passkey[];
  /** 账号有登录密码（绑定了登录邮箱）：删除要验证它 */
  canDelete: boolean;
  email?: string;
  fallbackFocusRef?: RefObject<HTMLElement>;
}) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLUListElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const [target, setTarget] = useState<{
    passkey: Passkey | null;
    open: boolean;
  }>({ passkey: null, open: false });

  const returnFocus = (event: Event) => {
    event.preventDefault();
    const trigger = triggerRef.current;
    if (trigger?.isConnected) {
      trigger.focus();
    } else if (listRef.current?.isConnected) {
      listRef.current.focus();
    } else {
      fallbackFocusRef?.current?.focus();
    }
  };

  return (
    <>
      {passkeys.length > 0 && (
        <ul
          ref={listRef}
          tabIndex={-1}
          aria-label={t("luchikey.passkeys.title")}
          className="m-0 flex list-none flex-col gap-2 p-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
        >
          {passkeys.map((passkey) => (
            <PasskeyItem
              key={passkey.id}
              passkey={passkey}
              canDelete={canDelete}
              onDelete={(trigger) => {
                triggerRef.current = trigger;
                setTarget({ passkey, open: true });
              }}
            />
          ))}
        </ul>
      )}
      <PasskeyDeleteDialog
        passkey={target.passkey}
        email={email}
        open={target.open}
        onOpenChange={(open) => setTarget((current) => ({ ...current, open }))}
        onCloseAutoFocus={returnFocus}
      />
    </>
  );
}
