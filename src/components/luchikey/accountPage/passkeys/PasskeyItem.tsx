import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Pencil, Trash2 } from "lucide-react";
import { IconCircleButton, StatusPill } from "@/components/luchikey/kit";
import type { Passkey } from "@/lib/api/relayPasskeys";
import { formatDate } from "@/lib/luchikey/format";
import { PasskeyNameEditor } from "./PasskeyNameEditor";

/**
 * 一把通行密钥：名字（铅笔就地改名）、同步到云端的标记、添加和上次使用的日期（按界面语言），
 * 右边删除。账号没有密码（没绑定登录邮箱）时不能删：网关要验证当前密码。
 */
export function PasskeyItem({
  passkey,
  canDelete,
  onDelete,
}: {
  passkey: Passkey;
  canDelete: boolean;
  onDelete: (trigger: HTMLButtonElement) => void;
}) {
  const { t, i18n } = useTranslation();
  const [editing, setEditing] = useState(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const name = passkey.name || t("luchikey.passkeys.unnamed");

  // 回车、Esc 改完把焦点还给铅笔按钮；点到别处（失焦保存）时焦点留在点到的地方
  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      pencil.current?.focus();
    }
  }, [editing]);

  const finishEditing = (returnFocus: boolean) => {
    refocus.current = returnFocus;
    setEditing(false);
  };

  return (
    <li className="lk-shadow-hairline flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[16px] bg-[var(--lk-page)] px-3 py-2.5">
      <div className="flex min-w-0 flex-1 basis-[200px] flex-col gap-1">
        {editing ? (
          <PasskeyNameEditor passkey={passkey} onDone={finishEditing} />
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 break-all text-[13.5px] font-bold leading-[18px] text-[var(--lk-ink-1)]">
              {name}
            </span>
            {passkey.synced && (
              <StatusPill
                tone="info"
                size="sm"
                title={t("luchikey.passkeys.syncedHint")}
              >
                {t("luchikey.passkeys.synced")}
              </StatusPill>
            )}
          </div>
        )}
        <span className="text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {passkeyDates(t, passkey, i18n.language)}
        </span>
      </div>
      {!editing && (
        <div className="flex shrink-0 items-center gap-1">
          <IconCircleButton
            ref={pencil}
            variant="ghost"
            size={32}
            icon={Pencil}
            aria-label={t("luchikey.passkeys.renameLabel", { name })}
            onClick={() => setEditing(true)}
          />
          <IconCircleButton
            variant="ghost"
            size={32}
            icon={Trash2}
            aria-label={t("luchikey.passkeys.deleteLabel", { name })}
            title={
              canDelete ? undefined : t("luchikey.passkeys.deleteNeedsEmail")
            }
            disabled={!canDelete}
            onClick={(event) => onDelete(event.currentTarget)}
          />
        </div>
      )}
    </li>
  );
}

/** 「2026/11/20 添加 · 上次使用 2026/11/24」；网关没给添加日期时只说用没用过 */
function passkeyDates(t: TFunction, passkey: Passkey, locale: string): string {
  const used = passkey.lastUsedAt
    ? t("luchikey.passkeys.lastUsed", {
        date: formatDate(passkey.lastUsedAt, locale),
      })
    : t("luchikey.passkeys.neverUsed");
  if (!passkey.createdAt) return used;
  const created = t("luchikey.passkeys.created", {
    date: formatDate(passkey.createdAt, locale),
  });
  return `${created} · ${used}`;
}
