//! LuchiKey 版：用户实际会走的一遍——装好之后把三个工具切到中转站，再切回官方账号，
//! 再切回中转站。锁住这个应用对用户的两个承诺：
//!
//! 1. 一键切到中转站就能用：配置文件里的地址、Key、鉴权方式都对，用户自己的其他设置不动。
//! 2. 切来切去本地会话都还能接着聊：Claude Code、Gemini CLI 的会话不按供应商分组；Codex 的
//!    新会话在两边都记在同一组（`custom`），以前的官方会话和中转站控制台配置时期的会话也
//!    并进这一组；切回官方后官方登录还在。
//!
//! 中转站卡片的内容和前端 `src/config/edition.ts` 建的一致（那边有单元测试锁住同样的形状）。

use serde_json::{json, Value};

use cc_switch_lib::{
    get_claude_settings_path, get_codex_auth_path, get_codex_config_path, get_gemini_env_path,
    get_gemini_settings_path, maybe_migrate_codex_official_history_to_unified_bucket,
    maybe_migrate_codex_relay_history_to_custom_bucket, settle_claude_tombstones, update_settings,
    AppSettings, AppState, AppType, Provider, ProviderService,
};

use crate::support::{create_test_state, ensure_test_home, reset_test_fs, test_mutex};

const RELAY_KEY: &str = "sk-luchikey-test-0123456789";
const RELAY: &str = "https://sub2api.luchikey.com";
const RELAY_V1: &str = "https://sub2api.luchikey.com/v1";

/// 用户原来在 Codex 里登录的 ChatGPT 账号。
const OFFICIAL_LOGIN: &str = r#"{"auth_mode":"chatgpt","OPENAI_API_KEY":null,"tokens":{"id_token":"id-token","access_token":"access-token","refresh_token":"refresh-token","account_id":"account-1"},"last_refresh":"2026-11-01T00:00:00Z"}"#;

/// 和 `buildRelayCodexConfig()` 生成的一致。
const RELAY_CODEX_CONFIG: &str = r#"model_provider = "custom"
model = "gpt-6.1-sol"
model_reasoning_effort = "high"
model_context_window = 272000

[model_providers.custom]
name = "LuchiKey"
base_url = "https://sub2api.luchikey.com/v1"
wire_api = "responses"
requires_openai_auth = true
http_headers = { "x-openai-actor-authorization" = "local-image-extension" }"#;

fn write_home(rel: &str, content: &str) {
    let path = ensure_test_home().join(rel);
    std::fs::create_dir_all(path.parent().expect("parent")).expect("create parent");
    std::fs::write(path, content).expect("write home file");
}

fn read(path: std::path::PathBuf) -> String {
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn claude_live() -> Value {
    settle_claude_tombstones().expect("settle tombstones");
    serde_json::from_str(&read(get_claude_settings_path())).expect("parse settings.json")
}

fn codex_live() -> toml::Table {
    toml::from_str(&read(get_codex_config_path())).expect("parse config.toml")
}

fn gemini_env() -> String {
    read(get_gemini_env_path())
}

fn gemini_auth_type() -> Option<String> {
    let settings: Value =
        serde_json::from_str(&read(get_gemini_settings_path())).expect("parse gemini settings");
    settings
        .pointer("/security/auth/selectedType")
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn relay_card(app: &AppType) -> Provider {
    let (id, settings) = match app {
        AppType::Claude => (
            "luchikey-claude",
            json!({ "env": { "ANTHROPIC_BASE_URL": RELAY, "ANTHROPIC_AUTH_TOKEN": RELAY_KEY } }),
        ),
        AppType::Codex => (
            "luchikey-codex",
            json!({ "auth": { "OPENAI_API_KEY": RELAY_KEY }, "config": RELAY_CODEX_CONFIG }),
        ),
        AppType::Gemini => (
            "luchikey-gemini",
            json!({ "env": {
                "GOOGLE_GEMINI_BASE_URL": RELAY,
                "GEMINI_API_KEY": RELAY_KEY,
                "GEMINI_MODEL": "gemini-3.8-flash"
            } }),
        ),
        other => panic!("no relay card for {other:?}"),
    };
    let mut provider = Provider::with_id(
        id.to_string(),
        "LuchiKey".to_string(),
        settings,
        Some(RELAY.to_string()),
    );
    provider.category = Some("third_party".to_string());
    provider.sort_index = Some(0);
    provider.icon = Some("luchikey".to_string());
    provider
}

fn official_id(app: &AppType) -> &'static str {
    match app {
        AppType::Claude => "claude-official",
        AppType::Codex => "codex-official",
        AppType::Gemini => "gemini-official",
        other => panic!("no official card for {other:?}"),
    }
}

fn session_meta(provider: &str) -> String {
    format!(
        r#"{{"timestamp":"2026-11-20T08:00:00.000Z","type":"session_meta","payload":{{"id":"s","model_provider":"{provider}"}}}}"#
    )
}

fn user_message(text: &str) -> String {
    format!(
        r#"{{"timestamp":"2026-11-20T08:00:01.000Z","type":"response_item","payload":{{"type":"message","role":"user","content":[{{"type":"input_text","text":"{text}"}}]}}}}"#
    )
}

fn reasoning(ciphertext: &str) -> String {
    format!(
        r#"{{"timestamp":"2026-11-20T08:00:02.000Z","type":"response_item","payload":{{"type":"reasoning","summary":[],"encrypted_content":"{ciphertext}"}}}}"#
    )
}

fn rollout(lines: &[String]) -> String {
    lines.iter().map(|line| format!("{line}\n")).collect()
}

fn bucket_of(rel: &str) -> String {
    let text = read(ensure_test_home().join(rel));
    let meta: Value = serde_json::from_str(text.lines().next().expect("meta line")).expect("meta");
    meta["payload"]["model_provider"]
        .as_str()
        .expect("provider")
        .to_string()
}

/// 刚装好：三个工具都在用官方账号，用户有自己的设置和以前的会话。
fn first_launch() -> AppState {
    reset_test_fs();
    // 测试里读设置不会自动套用本版本的默认值（见 settings.rs），这里照真实首次启动设上
    update_settings(AppSettings {
        unify_codex_session_history: true,
        unify_codex_migrate_existing: Some(true),
        ..Default::default()
    })
    .expect("edition defaults");

    write_home(
        ".claude/settings.json",
        r#"{"permissions":{"allow":["Bash(ls:*)"]},"env":{"MY_TOOL_TOKEN":"keep-me"}}"#,
    );
    write_home(
        ".codex/config.toml",
        "model = \"gpt-6.1-sol\"\n\n[mcp_servers.echo]\ncommand = \"echo\"\n\n[projects.\"/work\"]\ntrust_level = \"trusted\"\n",
    );
    write_home(".codex/auth.json", OFFICIAL_LOGIN);
    write_home(
        ".gemini/settings.json",
        r#"{"security":{"auth":{"selectedType":"oauth-personal"}},"ui":{"theme":"Dracula"}}"#,
    );
    write_home(".gemini/.env", "");

    // 以前的会话：官方账号的，和照中转站控制台一键脚本配置时期的（分组名 `OpenAI`）
    write_home(
        ".codex/sessions/2026/11/20/rollout-official.jsonl",
        &rollout(&[
            session_meta("openai"),
            user_message("official question"),
            reasoning("gAAAAA-official"),
        ]),
    );
    write_home(
        ".codex/sessions/2026/11/20/rollout-console.jsonl",
        &rollout(&[
            session_meta("OpenAI"),
            user_message("relay question"),
            reasoning("gAAAAA-relay"),
        ]),
    );

    let state = create_test_state().expect("create test state");
    state
        .db
        .init_default_official_providers()
        .expect("seed official providers");
    for app in [AppType::Claude, AppType::Codex, AppType::Gemini] {
        state
            .db
            .set_current_provider(&app, official_id(&app))
            .expect("official is current");
    }
    state
}

fn switch(state: &AppState, app: AppType, id: &str) {
    ProviderService::switch(state, app.clone(), id)
        .unwrap_or_else(|e| panic!("switch {app:?} to {id}: {e}"));
    assert_eq!(
        ProviderService::current(state, app.clone()).expect("current provider"),
        id
    );
}

#[test]
fn relay_and_official_accounts_switch_back_and_forth_with_sessions_kept() {
    let _guard = test_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let state = first_launch();

    // ---- 粘贴 Key，三个工具切到中转站 ----
    for app in [AppType::Claude, AppType::Codex, AppType::Gemini] {
        ProviderService::add(&state, app.clone(), relay_card(&app), true)
            .unwrap_or_else(|e| panic!("add relay card for {app:?}: {e}"));
        switch(&state, app.clone(), relay_card(&app).id.as_str());
    }

    let claude = claude_live();
    assert_eq!(claude["env"]["ANTHROPIC_BASE_URL"], RELAY);
    assert_eq!(claude["env"]["ANTHROPIC_AUTH_TOKEN"], RELAY_KEY);
    assert_eq!(claude["env"]["MY_TOOL_TOKEN"], "keep-me", "{claude:#}");
    assert_eq!(claude["permissions"]["allow"][0], "Bash(ls:*)");

    let codex = codex_live();
    assert_eq!(codex["model_provider"].as_str(), Some("custom"));
    let route = codex["model_providers"]["custom"]
        .as_table()
        .expect("relay route table");
    assert_eq!(route["base_url"].as_str(), Some(RELAY_V1));
    assert_eq!(route["experimental_bearer_token"].as_str(), Some(RELAY_KEY));
    assert_eq!(route["wire_api"].as_str(), Some("responses"));
    assert_eq!(route["name"].as_str(), Some("LuchiKey"));
    // 没有官方登录可借：Codex 只用中转站的 Key，不会因为官方额度锁住发送键
    assert_eq!(route["requires_openai_auth"].as_bool(), Some(false));
    assert_eq!(
        route["http_headers"]["x-openai-actor-authorization"].as_str(),
        Some("local-image-extension")
    );
    assert_eq!(
        codex
            .get("features")
            .and_then(|f| f.get("image_generation"))
            .and_then(toml::Value::as_bool),
        Some(true),
        "live [features].image_generation enabled for image-capable relay card"
    );
    assert!(codex.contains_key("mcp_servers"), "user MCP kept");
    assert!(codex.contains_key("projects"), "user projects kept");
    assert!(
        !get_codex_auth_path().exists(),
        "the ChatGPT login is put aside, not sent to the relay"
    );

    let env = gemini_env();
    assert!(
        env.contains(&format!("GEMINI_API_KEY={RELAY_KEY}")),
        "{env}"
    );
    assert!(
        env.contains(&format!("GOOGLE_GEMINI_BASE_URL={RELAY}")),
        "{env}"
    );
    assert_eq!(gemini_auth_type().as_deref(), Some("gemini-api-key"));

    // 切换后的后台迁移：以前的会话都进了新会话所在的组
    let sessions = [
        ".codex/sessions/2026/11/20/rollout-console.jsonl",
        ".codex/sessions/2026/11/20/rollout-official.jsonl",
    ];
    let lengths_before: Vec<usize> = sessions
        .iter()
        .map(|rel| read(ensure_test_home().join(rel)).len())
        .collect();
    maybe_migrate_codex_relay_history_to_custom_bucket().expect("relay history migration");
    maybe_migrate_codex_official_history_to_unified_bucket().expect("official unify migration");
    for (rel, before) in sessions.iter().zip(lengths_before) {
        assert_eq!(bucket_of(rel), "custom", "{rel}");
        // Codex 按字节偏移引用会话文件的前缀，长度不能变
        assert_eq!(read(ensure_test_home().join(rel)).len(), before, "{rel}");
    }

    // ---- 一键切回官方账号 ----
    for app in [AppType::Claude, AppType::Codex, AppType::Gemini] {
        switch(&state, app.clone(), official_id(&app));
    }

    let claude = claude_live();
    let env_after = claude["env"].as_object().cloned().unwrap_or_default();
    assert!(
        !env_after.contains_key("ANTHROPIC_BASE_URL")
            && !env_after.contains_key("ANTHROPIC_AUTH_TOKEN"),
        "the relay is gone from Claude Code: {claude:#}"
    );
    assert_eq!(claude["env"]["MY_TOOL_TOKEN"], "keep-me");

    let codex = codex_live();
    // 新会话仍记在同一组，切过来以后中转站上聊过的会话可以接着聊
    assert_eq!(codex["model_provider"].as_str(), Some("custom"));
    let route = codex["model_providers"]["custom"]
        .as_table()
        .expect("official mirror table");
    assert_eq!(route["name"].as_str(), Some("OpenAI"));
    assert_eq!(route["requires_openai_auth"].as_bool(), Some(true));
    assert!(route.get("base_url").is_none(), "{route:#?}");
    assert!(route.get("experimental_bearer_token").is_none());
    // 官方也用本地压缩：压缩结果是明文，切到中转站也能接着用
    assert_eq!(
        route["capabilities"]["remote_compaction"].as_str(),
        Some("unsupported")
    );
    assert!(route.get("http_headers").is_none(), "{route:#?}");
    assert!(
        codex
            .get("features")
            .and_then(|f| f.get("image_generation"))
            .is_none(),
        "switching back to official clears [features].image_generation: {codex:#?}"
    );
    let login: Value = serde_json::from_str(&read(get_codex_auth_path())).expect("auth.json");
    assert_eq!(
        login,
        serde_json::from_str::<Value>(OFFICIAL_LOGIN).expect("login"),
        "the ChatGPT login is back"
    );

    let env = gemini_env();
    assert!(!env.contains("GEMINI_API_KEY"), "{env}");
    assert!(!env.contains("GOOGLE_GEMINI_BASE_URL"), "{env}");
    assert_eq!(gemini_auth_type().as_deref(), Some("oauth-personal"));
    let gemini_settings: Value =
        serde_json::from_str(&read(get_gemini_settings_path())).expect("gemini settings");
    assert_eq!(
        gemini_settings["ui"]["theme"], "Dracula",
        "user setting kept"
    );

    // 会话内容原样保留：迁移只改了第一行的分组标记（长度不变），推理内容不动
    for (file, question) in [
        ("rollout-console.jsonl", "relay question"),
        ("rollout-official.jsonl", "official question"),
    ] {
        let text = read(
            ensure_test_home()
                .join(".codex/sessions/2026/11/20")
                .join(file),
        );
        assert!(text.contains(question), "{file}: {text}");
        assert!(text.contains("encrypted_content"), "{file}: {text}");
    }

    // ---- 再切回中转站：Key 还在，会话仍在同一组 ----
    for app in [AppType::Claude, AppType::Codex, AppType::Gemini] {
        switch(&state, app.clone(), relay_card(&app).id.as_str());
    }
    assert_eq!(claude_live()["env"]["ANTHROPIC_AUTH_TOKEN"], RELAY_KEY);
    let codex = codex_live();
    assert_eq!(codex["model_provider"].as_str(), Some("custom"));
    assert_eq!(
        codex["model_providers"]["custom"]["experimental_bearer_token"].as_str(),
        Some(RELAY_KEY)
    );
    assert!(
        codex["model_providers"]["custom"]
            .get("capabilities")
            .is_none(),
        "the relay table carries no official-only override"
    );
    assert_eq!(
        codex
            .get("features")
            .and_then(|f| f.get("image_generation"))
            .and_then(toml::Value::as_bool),
        Some(true),
        "switching back to image-capable relay restores [features].image_generation"
    );
    assert!(gemini_env().contains(&format!("GEMINI_API_KEY={RELAY_KEY}")));
}

#[test]
fn text_only_codex_relay_card_omits_and_clears_image_generation() {
    let _guard = test_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let state = first_launch();
    write_home(
        ".codex/config.toml",
        "model = \"gpt-6.2-sol\"\n\n[features]\ngoals = true\n",
    );

    let img_card = relay_card(&AppType::Codex);
    ProviderService::add(&state, AppType::Codex, img_card.clone(), true).expect("add img card");
    switch(&state, AppType::Codex, img_card.id.as_str());

    let codex_img = codex_live();
    assert_eq!(
        codex_img["features"]["image_generation"].as_bool(),
        Some(true)
    );
    assert_eq!(codex_img["features"]["goals"].as_bool(), Some(true));

    let text_only_config = r#"model_provider = "custom"
model = "gpt-6.2-sol"
model_reasoning_effort = "high"
model_context_window = 272000

[model_providers.custom]
name = "LuchiKey"
base_url = "https://sub2api.luchikey.com/v1"
wire_api = "responses"
requires_openai_auth = true"#;
    let mut text_card = relay_card(&AppType::Codex);
    text_card.settings_config = json!({
        "auth": { "OPENAI_API_KEY": RELAY_KEY },
        "config": text_only_config,
    });
    ProviderService::update(&state, AppType::Codex, None, text_card).expect("update to text-only");

    let codex_text = codex_live();
    let route = codex_text["model_providers"]["custom"]
        .as_table()
        .expect("relay route table");
    assert!(route.get("http_headers").is_none(), "{route:#?}");
    assert_eq!(codex_text["features"]["goals"].as_bool(), Some(true));
    assert!(
        codex_text["features"].get("image_generation").is_none(),
        "text-only card clears [features].image_generation while keeping user goals: {codex_text:#?}"
    );
}
