import type { Language } from "./languages";

type LocaleLoader = (language: Language) => Promise<void>;

let registeredLocaleLoader: LocaleLoader | null = null;

/**
 * 由 `src/i18n/index.ts` 在初始化时登记按需加载器，避免 `useSettingsForm` 等钩子静态引入
 * `@/i18n` 导致在未初始化完整 i18n 后端的单元测试里触发副作用。
 */
export function registerLocaleLoader(loader: LocaleLoader | null): void {
  registeredLocaleLoader = loader;
}

export function getRegisteredLocaleLoader(): LocaleLoader | null {
  return registeredLocaleLoader;
}
