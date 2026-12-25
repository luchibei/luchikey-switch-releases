import { createPayloadIntent } from "../pageIntent";

export type AccountSectionId =
  | "profile"
  | "security"
  | "mcp"
  | "notify"
  | "qqbot"
  | "records"
  | "sessions";

export const ACCOUNT_SECTION_HEADING_IDS: Record<AccountSectionId, string> = {
  profile: "lk-account-profile",
  security: "lk-account-security",
  mcp: "lk-account-mcp",
  notify: "lk-account-notify",
  qqbot: "lk-account-qq-bot",
  records: "lk-account-security-records",
  sessions: "lk-account-sessions",
};

/** 滚动到账号页对应分区的标题并把焦点移过去，找不到标题时返回 false */
export function scrollToAccountSection(id: AccountSectionId): boolean {
  const el = document.getElementById(ACCOUNT_SECTION_HEADING_IDS[id]);
  if (!el) return false;
  el.scrollIntoView?.({ block: "start" });
  el.focus({ preventScroll: true });
  return true;
}

const sectionIntent = createPayloadIntent<AccountSectionId>(() => Date.now());

export const requestAccountSection = (id: AccountSectionId): void =>
  sectionIntent.request(id);

export const takeAccountSectionIntent = (): AccountSectionId | null =>
  sectionIntent.take() ?? null;

export const clearAccountSectionIntent = (): void => sectionIntent.clear();

export const subscribeAccountSectionIntent = (
  listener: () => void,
): (() => void) => sectionIntent.subscribe(listener);
