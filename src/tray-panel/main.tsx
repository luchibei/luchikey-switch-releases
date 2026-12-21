import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18n from "i18next";
import { getI18n, initReactI18next } from "react-i18next";
import "../index.css";
import "./tray-panel.css";
import { FrontendErrorBoundary } from "@/components/FrontendErrorBoundary";
import { isLanguage, languageFromLocale } from "@/i18n/languages";
import { installGlobalErrorHandlers } from "@/lib/frontendLogger";
import { disableContextMenu } from "@/lib/disableContextMenu";
import { initializeInputModality } from "@/lib/inputModality";
import { TrayPanel } from "./TrayPanel";

function initTrayI18nPlaceholder(): void {
  if (getI18n()) return;
  let initialLanguage = "zh";
  try {
    const stored = window.localStorage.getItem("language");
    initialLanguage = isLanguage(stored)
      ? stored
      : languageFromLocale(navigator.language ?? "");
  } catch {
    initialLanguage = languageFromLocale(
      typeof navigator !== "undefined" ? (navigator.language ?? "") : "",
    );
  }
  // 注册独立轻量占位实例，避免首帧未加载完整词包前任何 useTranslation() 触发早返回导致 Hooks 顺序崩溃；
  // 真实词包通过 ensureTrayI18n() 初始化默认 i18n 单例时会自动替换 react-i18next 的全局实例。
  const placeholder = i18n.createInstance();
  void placeholder.use(initReactI18next).init({
    lng: initialLanguage,
    fallbackLng: "en",
    resources: { [initialLanguage]: { translation: {} } },
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  });
}

initTrayI18nPlaceholder();
installGlobalErrorHandlers();
disableContextMenu();
initializeInputModality();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <FrontendErrorBoundary surface="tray">
      <QueryClientProvider client={queryClient}>
        <TrayPanel />
      </QueryClientProvider>
    </FrontendErrorBoundary>
  </React.StrictMode>,
);
