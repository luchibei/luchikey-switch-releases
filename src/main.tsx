import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { UpdateProvider } from "./contexts/UpdateContext";
import "./index.css";
// LuchiKey 版：主题覆盖层（风格 A），必须在 index.css 之后
import "./components/luchikey/theme.css";
import { RelayAccountProvider } from "./components/luchikey/account/RelayAccountProvider";
import { PaymentCenterProvider } from "@/components/luchikey/wallet/payment/PaymentCenter";
import { SupportCenterProvider } from "@/components/luchikey/support/SupportCenter";
import { ContactCenterProvider } from "@/components/luchikey/support/contact/ContactCenter";
// 导入国际化配置
import i18n, { i18nReady, syncLanguageFromSettings } from "./i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { queryClient } from "@/lib/query/queryClient";
import { usageKeys } from "@/lib/query/usage";
import { settingsApi } from "@/lib/api/settings";
import { Toaster } from "@/components/ui/sonner";
import { invoke } from "@tauri-apps/api/core";
import { message } from "@tauri-apps/plugin-dialog";
import { exit } from "@tauri-apps/plugin-process";
import { FrontendErrorBoundary } from "./components/FrontendErrorBoundary";
import {
  installGlobalErrorHandlers,
  reportFrontendError,
} from "./lib/frontendLogger";
import { initializeWindowActivity } from "@/lib/windowActivity";
import { initializeInputModality } from "@/lib/inputModality";
import { initializeInterfacePrefs } from "@/lib/interfacePrefs";
import { disableContextMenu } from "@/lib/disableContextMenu";

installGlobalErrorHandlers();
disableContextMenu();

// 根据平台添加 body class，便于平台特定样式
try {
  const ua = navigator.userAgent || "";
  const plat = (navigator.platform || "").toLowerCase();
  const isMac = /mac/i.test(ua) || plat.includes("mac");
  if (isMac) {
    document.body.classList.add("is-mac");
  }
} catch {
  // 忽略平台检测失败
}

// 配置加载错误payload类型
interface ConfigLoadErrorPayload {
  path?: string;
  error?: string;
  /** "db_version_too_new" 表示数据库版本过新，渲染应用内升级恢复界面 */
  kind?: string;
}

/**
 * 处理配置加载失败：显示错误消息并强制退出应用
 * 不给用户"取消"选项，因为配置损坏时应用无法正常运行
 */
async function handleConfigLoadError(
  payload: ConfigLoadErrorPayload | null,
): Promise<void> {
  const path = payload?.path ?? "~/.luchikey-switch/cc-switch.db";
  const detail = payload?.error ?? "Unknown error";

  await message(
    i18n.t("errors.configLoadFailedMessage", {
      path,
      detail,
      defaultValue:
        "无法读取配置文件：\n{{path}}\n\n错误详情：\n{{detail}}\n\n请检查文件或权限，或从同目录的 backups 备份文件夹中恢复。\n\n应用将退出以便您进行修复。",
    }),
    {
      title: i18n.t("errors.configLoadFailedTitle", {
        defaultValue: "配置加载失败",
      }),
      kind: "error",
    },
  );

  await exit(1);
}

async function bootstrap() {
  // 界面密度、缩放和键鼠模态要在任何界面渲染之前用上（含下面的数据库升级界面）
  initializeInterfacePrefs();
  initializeInputModality();

  // 等待当前语言的按需语言包加载完成（与下方初始化错误查询并行），首帧即显示正确文案
  const initErrorPromise = invoke("get_init_error").catch((e) => {
    reportFrontendError("get_init_error", e);
    return null;
  });
  await i18nReady.catch((e) => reportFrontendError("i18n_init", e));

  // 启动早期主动查询后端初始化错误，避免事件竞态
  try {
    const initError = (await initErrorPromise) as ConfigLoadErrorPayload | null;
    if (initError && initError.kind === "db_version_too_new") {
      // 数据库版本过新：按需加载应用内「升级应用」恢复界面，不进入正常 App
      const { DatabaseUpgrade } = await import("./components/DatabaseUpgrade");
      ReactDOM.createRoot(document.getElementById("root")!).render(
        <React.StrictMode>
          <FrontendErrorBoundary>
            <ThemeProvider defaultTheme="system" storageKey="cc-switch-theme">
              <DatabaseUpgrade payload={initError} />
              <Toaster />
            </ThemeProvider>
          </FrontendErrorBoundary>
        </React.StrictMode>,
      );
      return;
    }
    if (initError && (initError.path || initError.error)) {
      await handleConfigLoadError(initError);
      // 注意：不会执行到这里，因为 exit(1) 会终止进程
      return;
    }
  } catch (e) {
    // 忽略拉取错误，继续渲染
    reportFrontendError("get_init_error", e);
  }

  initializeWindowActivity();

  // 首屏语言来自 localStorage 缓存；拿到后端保存的语言后再校正一次。
  // 与 useSettingsQuery 共用 ["settings"] 缓存，进设置页不会重复拉取。
  void queryClient
    .fetchQuery({ queryKey: ["settings"], queryFn: () => settingsApi.get() })
    .then((settings) => syncLanguageFromSettings(settings.language))
    .catch((error) => reportFrontendError("startup_language_sync", error));

  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <FrontendErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider defaultTheme="system" storageKey="cc-switch-theme">
            <UpdateProvider>
              {/* 全局悬停提示：移上去立即出现（HoverTip） */}
              <TooltipProvider delayDuration={0} skipDelayDuration={0}>
                {/* LuchiKey 版：中转站账号（登录状态、登录页） */}
                <RelayAccountProvider>
                  {/* LuchiKey 版：工单对话框（钱包、账号菜单、失败请求、订单都开它；
                      包在充值外面，订单对话框里也能开工单） */}
                  <SupportCenterProvider>
                    {/* LuchiKey 版：联系客服对话框（账号菜单、登录失败、充值失败……都开它；
                        在工单里面：对话框里能直接提交工单；在充值外面：付款失败处也能开） */}
                    <ContactCenterProvider>
                      {/* LuchiKey 版：充值、订单对话框（应用里原生付款） */}
                      <PaymentCenterProvider>
                        <App />
                      </PaymentCenterProvider>
                    </ContactCenterProvider>
                  </SupportCenterProvider>
                </RelayAccountProvider>
              </TooltipProvider>
              <Toaster />
            </UpdateProvider>
          </ThemeProvider>
        </QueryClientProvider>
      </FrontendErrorBoundary>
    </React.StrictMode>,
  );

  const scheduleModelsDevStartupSync = () => {
    const run = () => {
      void import("./lib/modelsDevAutoSync")
        .then(
          ({
            getLastPricingSyncSource,
            MODELS_DEV_SYNC_CONFIG_QUERY_KEY,
            syncModelsDevPricingOnStartup,
          }) =>
            syncModelsDevPricingOnStartup()
              .then((result) => {
                if (!result.skipped) {
                  return Promise.all([
                    queryClient.invalidateQueries({ queryKey: usageKeys.all }),
                    queryClient.invalidateQueries({
                      queryKey: MODELS_DEV_SYNC_CONFIG_QUERY_KEY,
                    }),
                  ]);
                }
              })
              .catch((error) => {
                // 离线或数据源暂时不可用不应阻塞应用启动，但要说清楚是哪个请求失败了。
                reportFrontendError("models_dev_startup_sync", error);
                void import("@/lib/backgroundTaskNotice")
                  .then(({ notifyBackgroundTaskFailed }) => {
                    notifyBackgroundTaskFailed("modelsDevSync", error, {
                      source: getLastPricingSyncSource(),
                    });
                  })
                  .catch((noticeError) => {
                    reportFrontendError(
                      "models_dev_startup_sync_notice",
                      noticeError,
                    );
                  });
                void queryClient.invalidateQueries({
                  queryKey: MODELS_DEV_SYNC_CONFIG_QUERY_KEY,
                });
              }),
        )
        .catch((error) => {
          reportFrontendError("models_dev_startup_sync_load", error);
        });
    };
    const win = window as Window & {
      requestIdleCallback?: (
        cb: () => void,
        options?: { timeout?: number },
      ) => number;
    };
    if (typeof win.requestIdleCallback === "function") {
      win.requestIdleCallback(run, { timeout: 2000 });
    } else {
      window.setTimeout(run, 0);
    }
  };
  scheduleModelsDevStartupSync();
}

void bootstrap();
