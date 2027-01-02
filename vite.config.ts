import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { codeInspectorPlugin } from "code-inspector-plugin";
import { luchikeyBrandLocalePlugin } from "./luchikey/vite/brandLocalePlugin.mjs";

export default defineConfig(({ command }) => ({
  root: "src",
  plugins: [
    command === "serve" &&
      codeInspectorPlugin({
        bundler: "vite",
      }),
    luchikeyBrandLocalePlugin(__dirname),
    react(),
  ].filter(Boolean),
  base: "./",
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rollupOptions: {
      // 托盘面板是单独的入口，不加载主界面
      input: {
        main: path.resolve(__dirname, "src/index.html"),
        "tray-panel": path.resolve(__dirname, "src/tray-panel.html"),
      },
      output: {
        manualChunks(id) {
          if (id.endsWith("commonjsHelpers.js") || id.includes("\0commonjs")) {
            return "vendor-commonjs";
          }
          if (!id.includes("node_modules")) return;
          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("\\react\\") ||
            id.includes("\\react-dom\\") ||
            id.includes("scheduler")
          ) {
            return "vendor-react";
          }
          if (
            id.includes("/clsx/") ||
            id.includes("\\clsx\\") ||
            id.includes("tailwind-merge")
          ) {
            return "vendor-ui-utils";
          }
          if (id.includes("/zod/") || id.includes("\\zod\\")) {
            return "vendor-zod";
          }
          if (
            id.includes("@codemirror/lang-markdown") ||
            id.includes("@lezer/markdown") ||
            id.includes("@codemirror/lang-html") ||
            id.includes("@lezer/html")
          ) {
            return "vendor-markdown";
          }
          if (
            id.includes("@codemirror/") ||
            id.includes("/codemirror/") ||
            id.includes("\\codemirror\\") ||
            id.includes("@lezer/")
          ) {
            return "vendor-codemirror";
          }
          if (
            id.includes("recharts") ||
            id.includes("d3-") ||
            id.includes("victory-vendor") ||
            id.includes("@reduxjs/toolkit") ||
            id.includes("react-redux") ||
            id.includes("immer") ||
            id.includes("reselect") ||
            id.includes("es-toolkit") ||
            id.includes("decimal.js-light") ||
            id.includes("eventemitter3")
          ) {
            return "vendor-charts";
          }
          if (id.includes("framer-motion") || id.includes("motion-")) {
            return "vendor-motion";
          }
          if (id.includes("@radix-ui/")) {
            return "vendor-radix";
          }
          if (id.includes("lucide-react")) {
            return "vendor-icons";
          }
          if (id.includes("i18next") || id.includes("react-i18next")) {
            return "vendor-i18n";
          }
          if (id.includes("@tanstack/react-virtual")) {
            return "vendor-virtual";
          }
          if (id.includes("@tanstack/")) {
            return "vendor-tanstack";
          }
        },
      },
    },
  },
  server: {
    port: 3000,
    strictPort: true,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  clearScreen: false,
  envPrefix: ["VITE_", "TAURI_"],
}));
