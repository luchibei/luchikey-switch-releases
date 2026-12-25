import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { SubscriptionListSchema } from "@/lib/api/relaySubscriptions";
import { normalizeTrayRelaySubscriptions } from "@/tray-panel/api";

const ROOT = path.resolve(__dirname, "../..");
const TRAY_DIR = path.join(ROOT, "src/tray-panel");

/** 托盘面板允许调用的最小命令集（10 项基础只读/面板命令 + 3 项只读中转站命令） */
const EXPECTED_TRAY_ALLOWED_COMMANDS = new Set([
  "tray_panel_state",
  "tray_panel_placement",
  "tray_panel_layout",
  "tray_panel_hide",
  "tray_panel_action",
  "tray_panel_retry_quota",
  "get_usage_first_date",
  "get_usage_summary",
  "get_usage_trends",
  "get_settings",
  "relay_account_status",
  "relay_dashboard",
  "relay_tray_subscriptions_summary",
]);

const RELAY_TRAY_COMMANDS = new Set([
  "relay_account_status",
  "relay_dashboard",
  "relay_tray_subscriptions_summary",
]);

/** 托盘面板通过薄封装间接调用的 Tauri 命令映射 */
const KNOWN_WRAPPER_COMMANDS: Record<string, string> = {
  "relayAccountApi.status": "relay_account_status",
  "relayAccountApi.dashboard": "relay_dashboard",
  "usageApi.getUsageFirstDate": "get_usage_first_date",
  "usageApi.getUsageSummary": "get_usage_summary",
  "usageApi.getUsageTrends": "get_usage_trends",
};

function traySourceFiles(dir: string): ts.SourceFile[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return traySourceFiles(full);
    if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) {
      return [];
    }
    return [
      ts.createSourceFile(
        full,
        readFileSync(full, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        entry.name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      ),
    ];
  });
}

function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

function parseIpcGuardAllowedCommands(): Set<string> {
  const src = readFileSync(
    path.join(ROOT, "src-tauri/src/ipc_guard.rs"),
    "utf8",
  );
  const block = src.match(
    /pub const TRAY_PANEL_ALLOWED_COMMANDS:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\];/,
  );
  if (!block) {
    throw new Error("TRAY_PANEL_ALLOWED_COMMANDS not found in ipc_guard.rs");
  }
  return new Set(
    [...block[1].matchAll(/"([a-z0-9_]+)"/g)].map((match) => match[1]),
  );
}

describe("TrayPanel IPC least-privilege contract (C3-BLD-01 / C3-BLD-05)", () => {
  it("forbids relayCall / subscriptionsApi / generic relay_call / export_diagnostic_bundle in src/tray-panel/**", () => {
    const files = traySourceFiles(TRAY_DIR);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      const rel = path.relative(ROOT, file.fileName).replace(/\\/g, "/");
      walk(file, (node) => {
        if (ts.isImportDeclaration(node)) {
          if (node.importClause?.isTypeOnly) return;
          const spec = ts.isStringLiteral(node.moduleSpecifier)
            ? node.moduleSpecifier.text
            : "";
          if (
            spec.includes("relayGateway") ||
            spec.includes("relaySubscriptions")
          ) {
            violations.push(`${rel}: runtime import from "${spec}"`);
          }
          const named = node.importClause?.namedBindings;
          if (named && ts.isNamedImports(named)) {
            for (const el of named.elements) {
              if (el.isTypeOnly) continue;
              const imported = (el.propertyName ?? el.name).text;
              if (imported === "relayCall" || imported === "subscriptionsApi") {
                violations.push(`${rel}: runtime import of "${imported}"`);
              }
            }
          }
        }

        if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword
        ) {
          const arg = node.arguments[0];
          if (
            arg &&
            ts.isStringLiteral(arg) &&
            (arg.text.includes("relayGateway") ||
              arg.text.includes("relaySubscriptions"))
          ) {
            violations.push(`${rel}: dynamic import("${arg.text}")`);
          }
        }

        if (
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)
        ) {
          if (
            node.text === "relay_call" ||
            node.text === "export_diagnostic_bundle"
          ) {
            violations.push(`${rel}: forbidden command string "${node.text}"`);
          }
        }
      });
    }

    expect(violations).toEqual([]);
  });

  it("ensures every direct and wrapped IPC command in src/tray-panel/** is strictly allowlisted", () => {
    const files = traySourceFiles(TRAY_DIR);
    const directCommands = new Set<string>();
    const wrappedCommands = new Set<string>();
    const dynamicInvokes: string[] = [];
    const unexpectedWrapperMethods: string[] = [];

    for (const file of files) {
      const rel = path.relative(ROOT, file.fileName).replace(/\\/g, "/");
      walk(file, (node) => {
        if (!ts.isCallExpression(node)) return;

        // 1. 直接 invoke(...) 调用
        if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === "invoke"
        ) {
          const firstArg = node.arguments[0];
          if (
            firstArg &&
            (ts.isStringLiteral(firstArg) ||
              ts.isNoSubstitutionTemplateLiteral(firstArg))
          ) {
            directCommands.add(firstArg.text);
          } else {
            dynamicInvokes.push(`${rel}: ${node.getText()}`);
          }
          return;
        }

        // 2. relayAccountApi.* / usageApi.* 间接调用
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression)
        ) {
          const obj = node.expression.expression.text;
          const method = node.expression.name.text;
          if (obj === "relayAccountApi" || obj === "usageApi") {
            const key = `${obj}.${method}`;
            const mapped = KNOWN_WRAPPER_COMMANDS[key];
            if (mapped) {
              wrappedCommands.add(mapped);
            } else {
              unexpectedWrapperMethods.push(`${rel}: ${key}`);
            }
          }
        }
      });
    }

    expect(dynamicInvokes).toEqual([]);
    expect(unexpectedWrapperMethods).toEqual([]);

    // 确认托盘确实使用新专用只读命令，且保留 relay_account_status / relay_dashboard
    expect(directCommands.has("relay_tray_subscriptions_summary")).toBe(true);
    expect(wrappedCommands.has("relay_account_status")).toBe(true);
    expect(wrappedCommands.has("relay_dashboard")).toBe(true);

    const allTrayCommands = new Set([...directCommands, ...wrappedCommands]);
    for (const cmd of allTrayCommands) {
      expect(
        EXPECTED_TRAY_ALLOWED_COMMANDS.has(cmd),
        `Unexpected tray command "${cmd}"`,
      ).toBe(true);
    }

    // 与 Rust ipc_guard.rs 交叉校验
    const ipcGuardAllowed = parseIpcGuardAllowedCommands();
    expect(ipcGuardAllowed.has("relay_call")).toBe(false);
    expect(ipcGuardAllowed.has("export_diagnostic_bundle")).toBe(false);

    // 所有非中转站基础命令必须已在 ipc_guard.rs 白名单中
    for (const cmd of allTrayCommands) {
      if (!RELAY_TRAY_COMMANDS.has(cmd)) {
        expect(
          ipcGuardAllowed.has(cmd),
          `Base tray command "${cmd}" missing from ipc_guard::TRAY_PANEL_ALLOWED_COMMANDS`,
        ).toBe(true);
      }
    }

    // 合入 Rust 侧 ipc_guard 更新后，自动验证全部托盘命令（含 3 个只读中转站命令）的实时一致性
    if (ipcGuardAllowed.has("relay_tray_subscriptions_summary")) {
      for (const cmd of allTrayCommands) {
        expect(
          ipcGuardAllowed.has(cmd),
          `Tray command "${cmd}" missing from ipc_guard::TRAY_PANEL_ALLOWED_COMMANDS`,
        ).toBe(true);
      }
    }
  });

  it('mounts FrontendErrorBoundary with surface="tray" in src/tray-panel/main.tsx (C3-BLD-05)', () => {
    const mainSrc = readFileSync(path.join(TRAY_DIR, "main.tsx"), "utf8");
    expect(mainSrc).toMatch(/<FrontendErrorBoundary\s+surface="tray"/);
  });

  it("normalizes raw gateway subscription payloads identically to SubscriptionListSchema", () => {
    const rawGatewayPayload = [
      {
        id: "11",
        group_id: 22,
        status: "active",
        expires_at: "2027-01-01T00:00:00Z",
        starts_at: "",
        daily_usage_usd: "4.25",
        weekly_usage_usd: 12.5,
        monthly_usage_usd: null,
        daily_window_start: "2026-12-21T00:00:00Z",
        weekly_window_start: null,
        monthly_window_start: undefined,
        group: {
          id: 22,
          name: "Claude Max",
          platform: "anthropic",
          daily_limit_usd: "10",
          weekly_limit_usd: null,
          monthly_limit_usd: 200,
          rate_multiplier: "0.35",
        },
      },
      {
        id: 12,
        group_id: 33,
        group: null,
      },
    ];

    expect(normalizeTrayRelaySubscriptions(rawGatewayPayload)).toEqual(
      SubscriptionListSchema.parse(rawGatewayPayload),
    );
    expect(normalizeTrayRelaySubscriptions(null)).toEqual([]);
    expect(normalizeTrayRelaySubscriptions(undefined)).toEqual([]);
    expect(normalizeTrayRelaySubscriptions([])).toEqual([]);
    expect(() => normalizeTrayRelaySubscriptions("not-an-array")).toThrow(
      /relay_tray_subscriptions_summary/,
    );
    expect(() => normalizeTrayRelaySubscriptions([{ id: {} }])).toThrow(
      /relay_tray_subscriptions_summary/,
    );
  });
});
