import { useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Bell } from "lucide-react";
import { IconCircleButton } from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import { isMac } from "@/lib/platform";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useAnnouncements } from "../account/supportQueries";
import { NoticeCenterDialog } from "./NoticeCenterDialog";
import { badgeText, unreadIds } from "./noticeModel";

/**
 * 标题条上的按钮要标 no-drag 才点得动（只有 macOS 用原生拖拽 CSS，同 TitleStrip.tsx；
 * Windows 上不写任何 -webkit-app-region）
 */
const NO_DRAG_STYLE: CSSProperties = isMac()
  ? ({ WebkitAppRegion: "no-drag" } as CSSProperties)
  : {};

/**
 * 标题条的铃铛（放在设置钮前面）：有未读公告时右上角一个红色数字（最多 99+），点开是公告列表。
 * 没登录时不显示。
 */
export function NoticeBell() {
  const { signedIn } = useRelayAccount();
  return signedIn ? <SignedInBell /> : null;
}

function SignedInBell() {
  const { t } = useTranslation();
  const announcements = useAnnouncements();
  const [open, setOpen] = useState(false);
  // 关掉公告后焦点回到铃铛上（键盘用户接着从这里往下走）
  const bellRef = useRef<HTMLButtonElement>(null);
  const unread = unreadIds(announcements.data).length;
  const label =
    unread > 0
      ? t("luchikey.notices.bellUnread", { n: unread })
      : t("luchikey.notices.bell");

  return (
    <span className="relative ms-1 inline-flex" style={NO_DRAG_STYLE}>
      <HoverTip content={label} disableHoverableContent>
        <IconCircleButton
          ref={bellRef}
          aria-label={label}
          title=""
          aria-haspopup="dialog"
          icon={Bell}
          variant="white"
          onClick={() => setOpen(true)}
        />
      </HoverTip>
      {unread > 0 && (
        <span
          aria-hidden="true"
          data-testid="lk-notice-badge"
          className="lk-num pointer-events-none absolute -end-1.5 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full border-2 border-[color:var(--lk-window)] bg-[var(--lk-danger)] px-1 text-[10.5px] font-extrabold leading-none text-[var(--lk-page)]"
        >
          {badgeText(unread)}
        </span>
      )}
      <NoticeCenterDialog
        open={open}
        onOpenChange={setOpen}
        returnFocusRef={bellRef}
      />
    </span>
  );
}
