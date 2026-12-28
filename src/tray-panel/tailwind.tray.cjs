/** @type {import('tailwindcss').Config} */
const path = require("node:path");
const baseConfig = require(path.resolve(__dirname, "../../tailwind.config.cjs"));

module.exports = {
  ...baseConfig,
  content: [
    "./src/tray-panel/**/*.{ts,tsx,html}",
    "./src/components/quota/QuotaMeter.tsx",
    "./src/components/shell/AppGlyph.tsx",
    "./src/components/ProviderIcon.tsx",
    "./src/components/FrontendErrorBoundary.tsx",
  ],
  theme: {
    ...baseConfig.theme,
    extend: {
      ...(baseConfig.theme && baseConfig.theme.extend
        ? baseConfig.theme.extend
        : {}),
      fontFamily: {
        sans: [
          '"Plus Jakarta Sans"',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          "-apple-system",
          "BlinkMacSystemFont",
          '"SF Pro Text"',
          '"Microsoft YaHei UI"',
          '"Microsoft YaHei"',
          '"Segoe UI Variable Text"',
          '"Segoe UI"',
          "Roboto",
          '"Helvetica Neue"',
          "Arial",
          "system-ui",
          "sans-serif",
        ],
        mono: [
          '"JetBrains Mono"',
          '"Cascadia Mono"',
          "Consolas",
          "ui-monospace",
          "SFMono-Regular",
          '"SF Mono"',
          "Menlo",
          '"Liberation Mono"',
          "monospace",
        ],
      },
    },
  },
  // 托盘面板无 Radix 浮层动画（仅使用 Tailwind 内置 animate-spin），不拉入 tailwindcss-animate
  plugins: [],
};
