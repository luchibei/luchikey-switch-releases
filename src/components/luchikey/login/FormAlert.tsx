import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { ContactSupportLink } from "../support/contact/ContactSupportLink";
import type { ContactContext } from "../support/contact/contactTypes";

/**
 * 登录表单里的出错提示：浅红底、图标加文字（不只靠颜色）。role="alert"：读屏软件马上念出来，
 * 测试也按它找。同一时间只放一条。给 id 时输入框可以用 aria-describedby 指向它：
 * 焦点回到输入框时还能再读到原因。
 * 给了 `contact`（网关返回的失败，不是没填好这种）时，原因下面放「联系客服」：
 * 打开联系客服对话框，带着遇到的问题和这句原因。链接不在 role="alert" 里，读屏只念原因。
 */
export function FormAlert({
  id,
  contact,
  children,
}: {
  id?: string;
  contact?: ContactContext;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-danger-bg)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-danger-fg)]">
      <CircleAlert
        aria-hidden="true"
        className="lk-icon mt-px h-4 w-4 shrink-0"
      />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <p id={id} role="alert" className="m-0 min-w-0">
          {children}
        </p>
        {contact && (
          <ContactSupportLink topic={contact.topic} detail={contact.detail} />
        )}
      </div>
    </div>
  );
}
