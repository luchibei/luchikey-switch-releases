import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Fingerprint, Plus, RotateCw } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import type { Profile } from "@/lib/api/relayProfile";
import { settingsApi } from "@/lib/api/settings";
import { relayConsoleUrl } from "@/lib/luchikey/console";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { usePasskeys } from "../account/accountQueries";
import { useOptionalRelayAccount } from "../account/RelayAccountProvider";
import { useGatewaySettings } from "../account/queries";
import { WarnNote } from "./notify/NoteParts";
import { PasskeyList } from "./passkeys/PasskeyList";
import { AccountRow, RowNote } from "./parts";

/**
 * 「登录与安全」里的通行密钥：列表、改名、删除（要当前密码）。添加通行密钥、用通行密钥登录要走
 * 浏览器的 WebAuthn（绑在网关的域名上），应用的窗口做不了：「在网页上添加」在系统浏览器里打开
 * 控制台的个人资料页。站点没开通行密钥时整行不显示。
 */
export function PasskeysRow({ profile }: { profile: Profile }) {
  const passkeyEnabled = useGatewaySettings().data?.passkeyEnabled;
  if (passkeyEnabled !== true) return null;
  return <PasskeysContent emailBound={profile.emailBound} />;
}

function PasskeysContent({ emailBound }: { emailBound: boolean }) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLDivElement>(null);
  const passkeys = usePasskeys();
  // 开关开着、网关却没配好通行密钥（PASSKEY_DISABLED）：和没开一样不显示（控制台也是这样）
  if (
    !passkeys.data &&
    isRelayError(passkeys.error) &&
    passkeys.error.reason === "PASSKEY_DISABLED"
  ) {
    return null;
  }
  const list = passkeys.data ?? [];
  const hint = passkeys.data
    ? list.length > 0
      ? t("luchikey.passkeys.count", { n: list.length })
      : t("luchikey.passkeys.none")
    : passkeys.isError
      ? t("luchikey.passkeys.loadFailed", {
          reason: relayErrorMessage(t, passkeys.error),
        })
      : t("luchikey.passkeys.loading");

  return (
    <div
      ref={rowRef}
      tabIndex={-1}
      className="rounded-[var(--lk-radius-card)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
    >
      <AccountRow
        icon={Fingerprint}
        tone="purple"
        title={t("luchikey.passkeys.title")}
        hint={hint}
        trailing={
          <>
            {passkeys.isError && (
              <PillButton
                variant="outline"
                size="sm"
                icon={RotateCw}
                loading={passkeys.isFetching}
                onClick={() => void passkeys.refetch()}
              >
                {t("luchikey.passkeys.retry")}
              </PillButton>
            )}
            <AddOnWebButton />
          </>
        }
      >
        <div className="flex flex-col gap-2.5">
          <PasskeyList
            passkeys={list}
            canDelete={emailBound}
            fallbackFocusRef={rowRef}
          />
          {!emailBound && (
            <WarnNote>{t("luchikey.passkeys.noPasswordNote")}</WarnNote>
          )}
          <RowNote>{t("luchikey.passkeys.webOnlyNote")}</RowNote>
        </div>
      </AccountRow>
    </div>
  );
}

/**
 * 在系统浏览器里打开控制台的个人资料页（和会员代充的商店一样走 openExternal）：添加要浏览器的
 * WebAuthn，应用的窗口做不了。打不开时把地址告诉用户。
 */
function AddOnWebButton() {
  const { t } = useTranslation();
  const relay = useOptionalRelayAccount();
  const origin = relay?.status?.effectiveOrigin ?? relay?.status?.host;
  const open = () => {
    const url = relayConsoleUrl("profile", origin);
    void settingsApi.openExternal(url).catch(() => {
      toast.error(t("luchikey.passkeys.openFailed", { url }));
    });
  };
  return (
    <PillButton
      variant="outline"
      size="sm"
      icon={Plus}
      trailingIcon={ArrowUpRight}
      title={t("luchikey.passkeys.addOnWebHint")}
      onClick={open}
    >
      {t("luchikey.passkeys.addOnWeb")}
    </PillButton>
  );
}
