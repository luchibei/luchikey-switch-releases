import {
  EDITION,
  RELAY_DEFAULT_MODELS,
  codexContextWindow,
} from "@/config/edition";
import { CODEX_IMAGE_EXTENSION_HEADERS_LINE } from "@/utils/codexConfigUtils";
import {
  cleanCmdValue,
  cleanEnvValue,
  envLines,
  type KeyEndpoints,
  type SnippetShell,
} from "./keySnippets";
import type { ElsewhereClientId } from "./keySnippetClients";

export interface SnippetBlockLabels {
  envVars: string;
  codexAuthLegacy: string;
  tempUseOnly: string;
  geminiModelComment: string;
  curlListModels: string;
  curlChat: string;
  pythonSdk: string;
  nodeSdk: string;
}

const DEFAULT_SNIPPET_BLOCK_LABELS: SnippetBlockLabels = {
  envVars: "环境变量",
  codexAuthLegacy: "auth.json（旧版兼容）",
  tempUseOnly: "只是临时用",
  geminiModelComment: "可换成其他 Gemini 模型",
  curlListModels: "curl 测试（列出模型）",
  curlChat: "curl 对话",
  pythonSdk: "Python（openai SDK）",
  nodeSdk: "Node.js（openai SDK）",
};

export interface SnippetBlock {
  id: string;
  title: string;
  filePath?: string;
  code: string;
  copyCode: string;
  usesShell?: boolean;
}

const RECOMMENDED_MODELS: Record<string, string> = {
  openai: RELAY_DEFAULT_MODELS.codex,
  anthropic: "claude-sonnet-5-5, claude-opus-5-5",
  gemini: "gemini-3.8-flash, gemini-4-hydrogen",
  antigravity: "claude-sonnet-4-6, gemini-3.8-flash",
  grok: "grok-4.5",
};

const PRIMARY_MODEL: Record<string, string> = {
  openai: RELAY_DEFAULT_MODELS.codex,
  anthropic: "claude-sonnet-5-5",
  gemini: "gemini-3.8-flash",
  antigravity: "claude-sonnet-4-6",
  grok: "grok-4.5",
};

function claudePath(shell: SnippetShell): string {
  return shell === "bash"
    ? "~/.claude/settings.json"
    : "%USERPROFILE%\\.claude\\settings.json";
}

function codexPath(shell: SnippetShell, file: string): string {
  return shell === "bash"
    ? `~/.codex/${file}`
    : `%USERPROFILE%\\.codex\\${file}`;
}

function openCodeConfig(
  platform: string,
  endpoints: KeyEndpoints,
  key: string,
): string {
  const norm = platform.trim().toLowerCase() || "openai";
  const model = PRIMARY_MODEL[norm] ?? RELAY_DEFAULT_MODELS.codex;
  const npmByPlatform: Record<string, string> = {
    anthropic: "@ai-sdk/anthropic",
    antigravity: "@ai-sdk/anthropic",
    gemini: "@ai-sdk/google",
    grok: "@ai-sdk/openai-compatible",
  };
  const baseURL =
    norm === "gemini"
      ? endpoints.gemini
      : norm === "anthropic" || norm === "antigravity"
        ? endpoints.anthropic
        : endpoints.openai;

  const providerEntry: Record<string, unknown> = {
    ...(npmByPlatform[norm] ? { npm: npmByPlatform[norm] } : {}),
    options: {
      baseURL,
      apiKey: cleanEnvValue(key),
    },
    models: {
      [model]: { name: model },
    },
  };

  const doc: Record<string, unknown> = {
    $schema: "https://opencode.ai/config.json",
    provider: {
      [norm]: providerEntry,
    },
    ...(norm === "openai" && {
      agent: {
        build: { options: { store: false } },
        plan: { options: { store: false } },
      },
    }),
  };
  return JSON.stringify(doc, null, 2);
}

function curlChatCode(
  shell: SnippetShell,
  endpoints: KeyEndpoints,
  key: string,
  model: string,
): string {
  const url = `${endpoints.openai}/chat/completions`;
  if (shell === "cmd") {
    const cleanUrl = cleanCmdValue(url);
    const cleanKey = cleanCmdValue(key);
    return [
      `curl "${cleanUrl}" ^`,
      `  -H "Content-Type: application/json" ^`,
      `  -H "Authorization: Bearer ${cleanKey}" ^`,
      `  -d "{\\"model\\":\\"${model}\\",\\"messages\\":[{\\"role\\":\\"user\\",\\"content\\":\\"Hi\\"}]}"`,
    ].join("\n");
  }
  const bin = shell === "powershell" ? "curl.exe" : "curl";
  const cont = shell === "powershell" ? "`" : "\\";
  const body = JSON.stringify({
    model,
    messages: [{ role: "user", content: "Hi" }],
  });
  return [
    `${bin} "${cleanEnvValue(url)}" ${cont}`,
    `  -H "Content-Type: application/json" ${cont}`,
    `  -H "Authorization: Bearer ${cleanEnvValue(key)}" ${cont}`,
    `  -d '${body}'`,
  ].join("\n");
}

export function buildClientBlocks(
  client: ElsewhereClientId,
  platform: string,
  endpoints: KeyEndpoints,
  shownKey: string,
  fullKey: string,
  shell: SnippetShell,
  options: {
    allowImageGeneration?: boolean;
    labels?: Partial<SnippetBlockLabels>;
  } = {},
): SnippetBlock[] {
  const norm = platform.trim().toLowerCase() || "openai";
  const model = PRIMARY_MODEL[norm] ?? RELAY_DEFAULT_MODELS.codex;
  const recModels = RECOMMENDED_MODELS[norm] ?? RELAY_DEFAULT_MODELS.codex;
  const labels: SnippetBlockLabels = {
    ...DEFAULT_SNIPPET_BLOCK_LABELS,
    ...options.labels,
  };

  switch (client) {
    case "claudeCode": {
      const envFor = (k: string) =>
        envLines(shell, [
          ["ANTHROPIC_BASE_URL", endpoints.anthropic],
          ["ANTHROPIC_AUTH_TOKEN", k],
          ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"],
        ]);
      const settingsFor = (k: string) =>
        JSON.stringify(
          {
            $schema: "https://json.schemastore.org/claude-code-settings.json",
            env: {
              ANTHROPIC_BASE_URL: endpoints.anthropic,
              ANTHROPIC_AUTH_TOKEN: cleanEnvValue(k),
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            },
          },
          null,
          2,
        );
      return [
        {
          id: "claude-env",
          title: labels.envVars,
          code: envFor(shownKey),
          copyCode: envFor(fullKey),
          usesShell: true,
        },
        {
          id: "claude-settings",
          title: "settings.json",
          filePath: claudePath(shell),
          code: settingsFor(shownKey),
          copyCode: settingsFor(fullKey),
        },
      ];
    }

    case "codex": {
      const model = RELAY_DEFAULT_MODELS.codex;
      const contextWindow = codexContextWindow(model);
      const baseUrl = endpoints.openai.replace(/\/+$/, "");
      const allowImage = options.allowImageGeneration !== false;
      const tomlFor = (k: string) =>
        [
          `model_provider = "OpenAI"`,
          `model = ${JSON.stringify(model)}`,
          `review_model = ${JSON.stringify(model)}`,
          `web_search = "live"`,
          ...(contextWindow ? [`model_context_window = ${contextWindow}`] : []),
          ``,
          `[model_providers.OpenAI]`,
          `name = ${JSON.stringify(EDITION.relayName)}`,
          `base_url = ${JSON.stringify(baseUrl)}`,
          `model_catalog_url = ${JSON.stringify(`${baseUrl}/models`)}`,
          `wire_api = "responses"`,
          `requires_openai_auth = false`,
          `experimental_bearer_token = ${JSON.stringify(cleanEnvValue(k))}`,
          ...(allowImage ? [CODEX_IMAGE_EXTENSION_HEADERS_LINE] : []),
          ``,
          `[features]`,
          `api_key_model_discovery = true`,
          ...(allowImage ? [`image_generation = true`] : []),
          `goals = true`,
        ].join("\n");
      const authFor = (k: string) =>
        JSON.stringify({ OPENAI_API_KEY: cleanEnvValue(k) }, null, 2);
      const tempEnvFor = (k: string) =>
        envLines(shell, [
          ["OPENAI_BASE_URL", endpoints.openai],
          ["OPENAI_API_KEY", k],
        ]);
      return [
        {
          id: "codex-toml",
          title: "config.toml",
          filePath: codexPath(shell, "config.toml"),
          code: tomlFor(shownKey),
          copyCode: tomlFor(fullKey),
        },
        {
          id: "codex-auth",
          title: labels.codexAuthLegacy,
          filePath: codexPath(shell, "auth.json"),
          code: authFor(shownKey),
          copyCode: authFor(fullKey),
        },
        {
          id: "codex-env",
          title: labels.tempUseOnly,
          code: tempEnvFor(shownKey),
          copyCode: tempEnvFor(fullKey),
          usesShell: true,
        },
      ];
    }

    case "geminiCli": {
      const comments: Readonly<Record<string, string>> =
        shell === "cmd" ? {} : { GEMINI_MODEL: labels.geminiModelComment };
      const envFor = (k: string) =>
        envLines(
          shell,
          [
            ["GOOGLE_GEMINI_BASE_URL", endpoints.anthropic],
            ["GEMINI_API_KEY", k],
            ["GEMINI_MODEL", "gemini-3.8-flash"],
          ],
          comments,
        );
      return [
        {
          id: "gemini-env",
          title: labels.envVars,
          code: envFor(shownKey),
          copyCode: envFor(fullKey),
          usesShell: true,
        },
      ];
    }

    case "grokCli": {
      const envFor = (k: string) =>
        envLines(shell, [
          ["GROK_MODELS_BASE_URL", endpoints.openai],
          ["XAI_API_KEY", k],
        ]);
      const toml = [
        `[endpoints]`,
        `models_base_url = "${cleanEnvValue(endpoints.openai)}"`,
        ``,
        `[auth]`,
        `preferred_method = "api_key"`,
        ``,
        `[model."grok-4.5"]`,
        `env_key = "XAI_API_KEY"`,
        `api_backend = "responses"`,
        `context_window = 500000`,
        ``,
        `[models]`,
        `default = "grok-4.5"`,
      ].join("\n");
      return [
        {
          id: "grok-env",
          title: labels.envVars,
          code: envFor(shownKey),
          copyCode: envFor(fullKey),
          usesShell: true,
        },
        {
          id: "grok-toml",
          title: "config.toml",
          filePath: "~/.grok/config.toml",
          code: toml,
          copyCode: toml,
        },
      ];
    }

    case "cursor": {
      const block = (k: string) =>
        [
          `Override OpenAI Base URL: ${endpoints.openai}`,
          `OpenAI API Key: ${cleanEnvValue(k)}`,
          `Recommended Models: ${recModels}`,
        ].join("\n");
      return [
        {
          id: "cursor-settings",
          title: "Cursor → Settings → Models",
          code: block(shownKey),
          copyCode: block(fullKey),
        },
      ];
    }

    case "windsurf": {
      const block = (k: string) =>
        [
          `Base URL: ${endpoints.openai}`,
          `API Key: ${cleanEnvValue(k)}`,
          `Model IDs: ${recModels}`,
        ].join("\n");
      return [
        {
          id: "windsurf-settings",
          title: "Windsurf → Settings → Custom Provider",
          code: block(shownKey),
          copyCode: block(fullKey),
        },
      ];
    }

    case "cline": {
      const blocks: SnippetBlock[] = [];
      if (norm === "gemini") {
        const g = (k: string) =>
          [
            `API Provider: Google Gemini`,
            `Custom Base URL: ${endpoints.anthropic}`,
            `Gemini API Key: ${cleanEnvValue(k)}`,
            `Model ID: gemini-3.8-flash`,
          ].join("\n");
        blocks.push({
          id: "cline-gemini",
          title: "Google Gemini",
          code: g(shownKey),
          copyCode: g(fullKey),
        });
      } else if (norm === "anthropic" || norm === "antigravity") {
        const a = (k: string) =>
          [
            `API Provider: Anthropic`,
            `Custom Base URL: ${endpoints.anthropic}`,
            `Anthropic API Key: ${cleanEnvValue(k)}`,
            `Model ID: ${PRIMARY_MODEL[norm]}`,
          ].join("\n");
        blocks.push({
          id: "cline-anthropic",
          title: "Anthropic",
          code: a(shownKey),
          copyCode: a(fullKey),
        });
      }
      const oai = (k: string) =>
        [
          `API Provider: OpenAI Compatible`,
          `Base URL: ${endpoints.openai}`,
          `API Key: ${cleanEnvValue(k)}`,
          `Model ID: ${model}`,
        ].join("\n");
      blocks.push({
        id: "cline-openai",
        title: "OpenAI Compatible",
        code: oai(shownKey),
        copyCode: oai(fullKey),
      });
      return blocks;
    }

    case "cherryStudio": {
      const providerType =
        norm === "gemini"
          ? "gemini"
          : norm === "anthropic"
            ? "anthropic"
            : "openai";
      const apiHost =
        norm === "gemini" || norm === "anthropic"
          ? endpoints.anthropic
          : endpoints.openai;
      const cherry = (k: string) =>
        [
          `Provider Type: ${providerType}`,
          `API Host: ${apiHost}`,
          `API Key: ${cleanEnvValue(k)}`,
          `Model IDs: ${recModels}`,
        ].join("\n");
      return [
        {
          id: "cherry-fields",
          title: "Cherry Studio",
          code: cherry(shownKey),
          copyCode: cherry(fullKey),
        },
      ];
    }

    case "openCode":
      return [
        {
          id: "opencode-json",
          title: "opencode.json",
          filePath: "opencode.json",
          code: openCodeConfig(norm, endpoints, shownKey),
          copyCode: openCodeConfig(norm, endpoints, fullKey),
        },
      ];

    case "code": {
      const bin = shell === "powershell" ? "curl.exe" : "curl";
      const modelsCurl = (k: string) =>
        shell === "cmd"
          ? `curl "${cleanCmdValue(`${endpoints.openai}/models`)}" -H "Authorization: Bearer ${cleanCmdValue(k)}"`
          : `${bin} "${cleanEnvValue(`${endpoints.openai}/models`)}" -H "Authorization: Bearer ${cleanEnvValue(k)}"`;
      const py = (k: string) =>
        [
          "from openai import OpenAI",
          "",
          "client = OpenAI(",
          `    base_url="${cleanEnvValue(endpoints.openai)}",`,
          `    api_key="${cleanEnvValue(k)}",`,
          ")",
          "res = client.chat.completions.create(",
          `    model="${model}",`,
          '    messages=[{"role": "user", "content": "Hi"}],',
          ")",
          "print(res.choices[0].message.content)",
        ].join("\n");
      const node = (k: string) =>
        [
          'import OpenAI from "openai";',
          "",
          "const client = new OpenAI({",
          `  baseURL: "${cleanEnvValue(endpoints.openai)}",`,
          `  apiKey: "${cleanEnvValue(k)}",`,
          "});",
          "const res = await client.chat.completions.create({",
          `  model: "${model}",`,
          '  messages: [{ role: "user", content: "Hi" }],',
          "});",
          "console.log(res.choices[0].message.content);",
        ].join("\n");
      return [
        {
          id: "code-curl-models",
          title: labels.curlListModels,
          code: modelsCurl(shownKey),
          copyCode: modelsCurl(fullKey),
          usesShell: true,
        },
        {
          id: "code-curl-chat",
          title: labels.curlChat,
          code: curlChatCode(shell, endpoints, shownKey, model),
          copyCode: curlChatCode(shell, endpoints, fullKey, model),
          usesShell: true,
        },
        {
          id: "code-python",
          title: labels.pythonSdk,
          code: py(shownKey),
          copyCode: py(fullKey),
        },
        {
          id: "code-node",
          title: labels.nodeSdk,
          code: node(shownKey),
          copyCode: node(fullKey),
        },
      ];
    }
  }
}
