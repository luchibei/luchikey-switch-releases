import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import {
  BookOpen,
  Compass,
  Download,
  Github,
  Globe,
  Info,
  KeyRound,
  LogOut,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { settingsApi } from "@/lib/api";
import { EDITION } from "@/config/edition";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { toast } from "@/lib/toast";
import { clearRelayConsoleLogin } from "@/lib/luchikey/console";
import { extractErrorMessage } from "@/utils/errorUtils";
import { useGatewaySettings } from "./account/queries";
import { useOpenRelayConsole } from "./useOpenRelayConsole";

interface EditionAboutSectionProps {
  isPortable: boolean;
}

// 版本号本地读取、不走网络；缓存一份只是为了重新进入页面时不闪一下加载态
let appVersionCache: string | null = null;

/** 仅接受公开设置中合法的 https:// 文档链接，其它协议或格式回退内置默认地址。 */
export function safeDocUrl(raw?: string | null): string {
  const trimmed = raw?.trim();
  if (!trimmed) return EDITION.docsUrl;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : EDITION.docsUrl;
  } catch {
    return EDITION.docsUrl;
  }
}

/**
 * 设置 → 关于（LuchiKey 版）：版本、获取新版本的入口、中转站的常用链接、开源致谢。
 *
 * 取代上游的 AboutSection：那里的检查更新、更新说明和邀 Star 都指向上游的发布通道，
 * 本版本不走那条通道（见 `EDITION.selfUpdateEnabled`）。
 */
export function EditionAboutSection({ isPortable }: EditionAboutSectionProps) {
  const { t } = useTranslation();
  const [version, setVersion] = useState<string | null>(appVersionCache);
  const publicSettings = useGatewaySettings(true);
  const docsUrl = safeDocUrl(publicSettings.data?.docUrl);

  useEffect(() => {
    let active = true;
    getVersion()
      .then((appVersion) => {
        appVersionCache = appVersion;
        if (active) setVersion(appVersion);
      })
      .catch((error: unknown) => {
        console.error(
          "[EditionAboutSection] Failed to load app version",
          error,
        );
      });
    return () => {
      active = false;
    };
  }, []);

  const open = (url: string) =>
    void settingsApi.openExternal(url).catch((error: unknown) => {
      console.error("[EditionAboutSection] Failed to open external URL", error);
      toast.error(extractErrorMessage(error) || String(error));
    });
  // 控制台在应用自己的窗口里打开；下载页、文档、开源项目仍用浏览器
  const openConsole = useOpenRelayConsole();
  // 控制台窗口里的网页登录是单独的一份：公用电脑上用完、或想换账号时清掉
  const clearConsoleLogin = async () => {
    try {
      await clearRelayConsoleLogin(t("luchikey.account.windowTitle"));
      toast.success(t("luchikey.account.signedOut"));
    } catch (error) {
      toast.error(
        t("luchikey.account.signOutFailed", {
          error: extractErrorMessage(error) || String(error),
        }),
      );
    }
  };

  return (
    <div className="divide-y divide-border overflow-hidden rounded-panel border border-border bg-surface">
      <div className="flex flex-wrap items-center gap-4 px-5 py-4">
        <img
          src={luchikeyLogo}
          alt=""
          draggable={false}
          className="h-10 w-10 shrink-0 rounded-lg"
        />
        <div className="min-w-0 flex-1">
          <div className="text-title text-fg-1">{EDITION.appName}</div>
          <div className="flex flex-wrap items-center gap-2 text-caption text-fg-2">
            <span className="tabular-nums">
              {`${t("common.version")} v${version ?? t("common.unknown")}`}
            </span>
            {isPortable && (
              <Badge
                variant="secondary"
                className="gap-1 px-1.5 py-0 text-badge"
              >
                <Info className="h-3 w-3" />
                {t("settings.portableMode")}
              </Badge>
            )}
          </div>
        </div>
        <Button
          type="button"
          variant="neutral"
          size="regular"
          onClick={() => open(EDITION.downloadUrl)}
        >
          <Download className="h-3.5 w-3.5" />
          {t("luchikey.about.getNewVersion")}
        </Button>
      </div>

      <p className="px-5 py-3 text-caption text-fg-2">
        {t("luchikey.about.noSelfUpdate")}
      </p>

      <div className="flex flex-wrap items-center gap-2 px-5 py-4">
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => void openConsole("dashboard")}
        >
          <Globe className="h-3.5 w-3.5" />
          {t("luchikey.bar.console")}
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => void openConsole("keys")}
        >
          <KeyRound className="h-3.5 w-3.5" />
          {t("luchikey.setup.getKey")}
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => open(docsUrl)}
        >
          <BookOpen className="h-3.5 w-3.5" />
          {t("luchikey.about.docs")}
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => void openConsole("tutorial")}
        >
          <Compass className="h-3.5 w-3.5" />
          {t("luchikey.aboutExtra.tutorial")}
        </Button>
        <Button
          type="button"
          variant="quiet"
          size="compact"
          title={t("luchikey.account.signOutHint")}
          onClick={() => void clearConsoleLogin()}
        >
          <LogOut className="h-3.5 w-3.5" />
          {t("luchikey.account.signOutTitle")}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
        <p className="min-w-0 flex-1 text-caption text-fg-2">
          {t("luchikey.about.openSource", { upstream: EDITION.upstreamName })}
        </p>
        <Button
          type="button"
          variant="quiet"
          size="compact"
          onClick={() => open(EDITION.upstreamUrl)}
        >
          <Github className="h-3.5 w-3.5" />
          {t("luchikey.about.viewUpstream")}
        </Button>
      </div>
    </div>
  );
}
