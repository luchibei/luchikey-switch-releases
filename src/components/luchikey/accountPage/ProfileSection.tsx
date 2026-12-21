import { useTranslation } from "react-i18next";
import { StatusPill } from "@/components/luchikey/kit";
import type { Profile } from "@/lib/api/relayProfile";
import { AccountSection } from "./parts";
import { AvatarEditor } from "./profile/AvatarEditor";
import { ProfileStats } from "./profile/ProfileStats";
import { UsernameField } from "./profile/UsernameField";

type ThirdParty = keyof Profile["thirdParty"];

/** 第三方登录的徽标顺序（和网页控制台一样） */
const THIRD_PARTY_ORDER: readonly ThirdParty[] = [
  "google",
  "github",
  "linuxdo",
  "oidc",
  "wechat",
  "qq",
  "dingtalk",
];

/**
 * 个人资料：头像（换、移除）、用户名（直接改）、登录邮箱（只读）、注册时间、管理员标记、
 * 绑定了的第三方登录。
 */
export function ProfileSection({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  return (
    <AccountSection
      id="lk-account-profile"
      title={t("luchikey.profile.title")}
      description={t("luchikey.profile.hint")}
    >
      <div className="lk-row flex flex-col gap-4 p-4">
        <AvatarEditor profile={profile}>
          <IdentitySummary profile={profile} />
        </AvatarEditor>
        <UsernameField username={profile.username} />
        <ProfileStats profile={profile} />
      </div>
    </AccountSection>
  );
}

/** 头像旁边：登录邮箱、管理员/停用标记，第三方登录 */
function IdentitySummary({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const linked = THIRD_PARTY_ORDER.filter(
    (provider) => profile.thirdParty[provider],
  );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {/* 第三方登录注册的账号上记的是生成的占位邮箱：不显示它 */}
        <span className="min-w-0 break-all text-[15px] font-bold leading-5 text-[var(--lk-ink-1)]">
          {profile.emailBound ? profile.email : t("luchikey.profile.noEmail")}
        </span>
        {profile.role === "admin" && (
          <StatusPill tone="info" size="sm" dot={false}>
            {t("luchikey.profile.admin")}
          </StatusPill>
        )}
        {profile.status && profile.status !== "active" && (
          <StatusPill tone="exhausted" size="sm" dot={false}>
            {t("luchikey.profile.statusDisabled")}
          </StatusPill>
        )}
      </div>
      {linked.length > 0 && (
        <ul
          aria-label={t("luchikey.profile.thirdParty")}
          className="m-0 mt-0.5 flex list-none flex-wrap gap-1.5 p-0"
        >
          {linked.map((provider) => (
            <li key={provider}>
              <StatusPill tone="off" size="sm" dot={false}>
                {t(`luchikey.profile.providers.${provider}`)}
              </StatusPill>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
