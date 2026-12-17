use std::fs;
use std::sync::Arc;

use serde_json::json;
use serial_test::serial;

use super::*;
use crate::services::ProviderService;
use crate::test_support::TestHome;

const FLAG: &str = "supports_websockets = true\n";

fn relay_row(id: &str, host: &str, extra: &str) -> Provider {
    Provider::with_id(
        id.to_string(),
        id.to_uppercase(),
        json!({
            "auth": { "OPENAI_API_KEY": format!("sk-{id}") },
            "config": format!(
                "model_provider = \"custom\"\nmodel = \"gpt-5.4\"\n\n[model_providers.custom]\nname = \"LuchiKey\"\nbase_url = \"https://{host}/v1\"\nwire_api = \"responses\"\n{extra}"
            ),
        }),
        None,
    )
}

/// 直连着中转站的老用户：库里和 `config.toml` 里都没有 `supports_websockets`，文件里还有
/// 用户自己的内容。
async fn old_user(rows: &[Provider], current: &str) -> (AppState, String) {
    let db = Arc::new(Database::memory().expect("memory db"));
    for row in rows {
        db.save_provider(&AppType::Codex, row).expect("save row");
    }
    db.set_current_provider(&AppType::Codex, current).unwrap();
    crate::settings::set_current_provider(&AppType::Codex, Some(current)).unwrap();
    let mut proxy = db.get_global_proxy_config().await.unwrap();
    proxy.listen_port = 0;
    db.update_global_proxy_config(proxy).await.unwrap();
    let state = AppState::new(db);
    fs::create_dir_all(get_codex_config_path().parent().unwrap()).unwrap();
    fs::write(
        get_codex_config_path(),
        "# 我的注释\napproval_policy = \"on-request\"\n\n[mcp_servers.fs]\ncommand = \"fs-server\"\n",
    )
    .unwrap();
    ProviderService::switch(&state, AppType::Codex, current).expect("switch");
    let text = live().replace(FLAG, "");
    assert!(!text.contains(SUPPORTS_WEBSOCKETS), "{text}");
    assert!(text.contains("# 我的注释"), "{text}");
    fs::write(get_codex_config_path(), &text).unwrap();
    (state, text)
}

fn live() -> String {
    fs::read_to_string(get_codex_config_path()).unwrap()
}

/// 连上了、但网络拦着 WebSocket（`filtered`），或者别的原因失败。
fn failure(reason: &str, filtered: bool) -> HandshakeFailure {
    HandshakeFailure {
        reason: reason.to_string(),
        filtered,
    }
}

/// 同一个直连用户，配置里开着 WebSocket。
async fn websocket_user() -> (AppState, String) {
    let (state, without) =
        old_user(&[relay_row("relay", "sub2api.luchikey.com", "")], "relay").await;
    ProviderService::switch(&state, AppType::Codex, "relay").expect("switch");
    assert_eq!(state_of(&state).unwrap(), CodexWsState::On);
    assert_eq!(live().replace(FLAG, ""), without);
    (state, without)
}

#[tokio::test]
#[serial]
async fn a_working_handshake_adds_only_the_flag() {
    let _home = TestHome::new();
    let (state, before) =
        old_user(&[relay_row("relay", "sub2api.luchikey.com", "")], "relay").await;
    assert_eq!(state_of(&state).unwrap(), CodexWsState::Upgradable);

    let seen = Arc::new(std::sync::Mutex::new(None));
    let seen_by_probe = seen.clone();
    let result = upgrade_with(&state, |url, key| async move {
        *seen_by_probe.lock().unwrap() = Some((url, key));
        Ok(42)
    })
    .await
    .unwrap();

    assert_eq!(result, CodexWsUpgrade::Upgraded { latency_ms: 42 });
    assert_eq!(
        seen.lock().unwrap().clone().unwrap(),
        (
            "https://sub2api.luchikey.com/v1".to_string(),
            "sk-relay".to_string()
        ),
        "the probe uses the address and key Codex will use"
    );
    let after = live();
    assert_eq!(after.matches(FLAG).count(), 1, "{after}");
    assert_eq!(after.replace(FLAG, ""), before, "nothing else changed");
    assert_eq!(state_of(&state).unwrap(), CodexWsState::On);

    // 再点一次：不再试连，也不写。
    let again = upgrade_with(&state, |_, _| async { panic!("no second probe") })
        .await
        .unwrap();
    assert_eq!(again, CodexWsUpgrade::Unneeded);
    assert_eq!(live(), after);
}

#[tokio::test]
#[serial]
async fn a_failed_handshake_leaves_the_file_alone() {
    let _home = TestHome::new();
    let (state, before) =
        old_user(&[relay_row("relay", "sub2api.luchikey.com", "")], "relay").await;
    let result = upgrade_with(&state, |_, _| async { Err(failure("超时", true)) })
        .await
        .unwrap();
    assert_eq!(
        result,
        CodexWsUpgrade::Kept {
            reason: "超时".to_string()
        }
    );
    assert_eq!(live(), before);
    assert_eq!(state_of(&state).unwrap(), CodexWsState::Upgradable);
}

/// 试连期间配置变了：试连的结果对不上现在的配置，什么都不写。
#[tokio::test]
#[serial]
async fn a_change_during_the_handshake_cancels_the_write() {
    let _home = TestHome::new();
    type Edit = fn(&str) -> String;
    let edits: [(&str, Edit); 3] = [
        ("the user turned it off", |text| {
            text.replace(
                "wire_api = \"responses\"\n",
                "wire_api = \"responses\"\nsupports_websockets = false\n",
            )
        }),
        ("another mirror", |text| {
            text.replace("sub2api.luchikey.com", "sub2api.luchi.cc")
        }),
        ("another key", |text| text.replace("sk-relay", "sk-other")),
    ];
    for (what, edit) in edits {
        let (state, before) =
            old_user(&[relay_row("relay", "sub2api.luchikey.com", "")], "relay").await;
        let edited = edit(&before);
        assert_ne!(edited, before, "{what}");
        let during = edited.clone();
        let result = upgrade_with(&state, |_, _| async move {
            fs::write(get_codex_config_path(), during).unwrap();
            Ok(1)
        })
        .await
        .unwrap();
        assert_eq!(result, CodexWsUpgrade::Unneeded, "{what}");
        assert_eq!(live(), edited, "{what}");
    }

    // 试连期间切到了别家（没拿锁，切换不会被挡住）。
    let (state, _) = old_user(
        &[
            relay_row("relay", "sub2api.luchikey.com", ""),
            relay_row("other", "api.other.example", ""),
        ],
        "relay",
    )
    .await;
    let switching = state.clone();
    let result = upgrade_with(&state, |_, _| async move {
        ProviderService::switch(&switching, AppType::Codex, "other").expect("switch away");
        Ok(1)
    })
    .await
    .unwrap();
    assert_eq!(result, CodexWsUpgrade::Unneeded);
    assert!(!live().contains(SUPPORTS_WEBSOCKETS), "{}", live());
}

#[test]
fn only_a_direct_relay_config_without_the_flag_is_upgradable() {
    use CodexWsState::{NotApplicable, Off, On, Upgradable};
    let live = |selector: &str, url: &str, extra: &str| {
        format!(
            "model_provider = \"{selector}\"\n[model_providers.custom]\nbase_url = \"{url}\"\nexperimental_bearer_token = \"sk\"\n{extra}"
        )
    };
    let relay = relay_row("relay", "sub2api.luchikey.com", "");
    let gateway = "https://sub2api.luchikey.com/v1";
    let cases = [
        (live("custom", gateway, ""), Upgradable),
        (
            live("custom", gateway, "wire_api = \"responses\"\n"),
            Upgradable,
        ),
        (live("custom", "https://api.luchi.cc/v1", ""), Upgradable),
        (live("custom", gateway, FLAG), On),
        (
            live("custom", gateway, "supports_websockets = false\n"),
            Off,
        ),
        // 写坏的值不替用户改。
        (
            live("custom", gateway, "supports_websockets = \"yes\"\n"),
            Off,
        ),
        (
            live("custom", gateway, "wire_api = \"chat\"\n"),
            NotApplicable,
        ),
        (live("openai", gateway, ""), NotApplicable),
        (
            live("custom", "https://api.other.example/v1", ""),
            NotApplicable,
        ),
        (
            live("custom", "https://luchikey.com.evil.example/v1", ""),
            NotApplicable,
        ),
        // Key 不明文发出去。
        (
            live("custom", "http://sub2api.luchikey.com/v1", ""),
            NotApplicable,
        ),
        (
            live("custom", "http://127.0.0.1:15721/v1", ""),
            NotApplicable,
        ),
        ("model = [".to_string(), NotApplicable),
        (String::new(), NotApplicable),
    ];
    for (text, expected) in cases {
        let (state, target) = inspect(&relay, &text);
        assert_eq!(state, expected, "{text}");
        assert_eq!(
            target.is_some(),
            matches!(expected, Upgradable | On),
            "{text}"
        );
    }

    // 行里关掉了，或者这家要转换格式：live 里没写也不提示。
    let text = live("custom", gateway, "");
    let off = relay_row(
        "relay",
        "sub2api.luchikey.com",
        "supports_websockets = false\n",
    );
    assert_eq!(inspect(&off, &text).0, NotApplicable);
    let mut chat = relay.clone();
    chat.meta = Some(crate::provider::ProviderMeta {
        api_format: Some("openai_chat".into()),
        ..Default::default()
    });
    assert_eq!(inspect(&chat, &text).0, NotApplicable);

    // 没有 Key 就没法试连。
    let mut keyless = relay;
    keyless.settings_config["auth"] = json!({});
    let text = text.replace("experimental_bearer_token = \"sk\"\n", "");
    assert_eq!(inspect(&keyless, &text).0, NotApplicable);
}

/// 本地路由下客户端配置由路由那家决定，不会出现升级按钮，也不会被升级改动。
#[tokio::test]
#[serial]
async fn local_routing_reports_the_route_and_is_never_rewritten() {
    let _home = TestHome::new();
    let (state, _) = old_user(
        &[
            relay_row("relay", "sub2api.luchikey.com", ""),
            relay_row("other", "api.other.example", ""),
        ],
        "relay",
    )
    .await;
    crate::mode::controller::enter(&state, &AppType::Codex, false)
        .await
        .expect("enter");
    let before = live();
    assert_eq!(state_of(&state).unwrap(), CodexWsState::On);
    assert!(
        before.contains(FLAG),
        "an old row routes over WebSocket: {before}"
    );
    let result = upgrade_with(&state, |_, _| async { panic!("no probe") })
        .await
        .unwrap();
    assert_eq!(result, CodexWsUpgrade::Unneeded);
    assert_eq!(live(), before);

    crate::mode::controller::set_route(&state, &AppType::Codex, "other")
        .await
        .expect("route");
    assert_eq!(state_of(&state).unwrap(), CodexWsState::NotApplicable);
    crate::mode::controller::exit(&state, &AppType::Codex)
        .await
        .expect("exit");
}

/// 网络拦着 WebSocket：只去掉这一个键；放行后自己加回来，再往后不再动。
#[tokio::test]
#[serial]
async fn a_network_that_filters_websocket_gets_http_until_it_lets_go() {
    let _home = TestHome::new();
    let (state, without) = websocket_user().await;
    let probes = std::sync::atomic::AtomicUsize::new(0);
    let filtered = |_: String, _: String| {
        probes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        async { Err(failure("10 秒内没有回应", true)) }
    };

    assert!(settle_with(&state, filtered, |url| async move {
        url == "https://sub2api.luchikey.com/v1"
    })
    .await
    .unwrap());
    assert_eq!(probes.load(std::sync::atomic::Ordering::SeqCst), 2);
    assert_eq!(live(), without, "nothing else changed");
    // 首页据此不主动劝升级：这个网络上升级也连不通
    assert_eq!(state_of(&state).unwrap(), CodexWsState::Blocked);

    // 还拦着：不动。
    assert!(!settle_with(&state, filtered, |_| async { true })
        .await
        .unwrap());
    assert_eq!(live(), without);

    // 换了网络：自己加回来。
    assert!(
        settle_with(&state, |_, _| async { Ok(30) }, |_| async { true })
            .await
            .unwrap()
    );
    assert_eq!(state_of(&state).unwrap(), CodexWsState::On);
    assert!(!turned_off_by_us(&state).unwrap());
}

/// 没有确凿证据说明是网络在拦，就不动。
#[tokio::test]
#[serial]
async fn anything_short_of_filtering_leaves_websocket_on() {
    let _home = TestHome::new();
    let (state, _) = websocket_user().await;
    let before = live();
    type Answers = [Result<u64, HandshakeFailure>; 2];
    let cases: [(&str, Answers, bool); 5] = [
        ("it works", [Ok(20), Ok(20)], true),
        (
            "refused, offline or a bad key",
            [Err(failure("HTTP 401", false)), Err(failure("", true))],
            true,
        ),
        ("one lost packet", [Err(failure("", true)), Ok(20)], true),
        (
            "the second try fails for another reason",
            [Err(failure("", true)), Err(failure("断网", false))],
            true,
        ),
        (
            "the gateway does not answer plain requests either",
            [Err(failure("", true)), Err(failure("", true))],
            false,
        ),
    ];
    for (what, answers, http) in cases {
        let answers = std::sync::Mutex::new(answers.into_iter());
        let changed = settle_with(
            &state,
            |_, _| {
                let answer = answers.lock().unwrap().next().expect("at most two probes");
                async move { answer }
            },
            |_| async move { http },
        )
        .await
        .unwrap();
        assert!(!changed, "{what}");
        assert_eq!(live(), before, "{what}");
        assert!(!turned_off_by_us(&state).unwrap(), "{what}");
    }
}

/// 老用户从没升级过：后台不替他改，只有点了按钮才改。
#[tokio::test]
#[serial]
async fn the_background_check_never_upgrades_an_untouched_config() {
    let _home = TestHome::new();
    let (state, before) =
        old_user(&[relay_row("relay", "sub2api.luchikey.com", "")], "relay").await;
    let changed = settle_with(
        &state,
        |_, _| async { panic!("no probe") },
        |_| async { panic!("no probe") },
    )
    .await
    .unwrap();
    assert!(!changed);
    assert_eq!(live(), before);
}

/// 核对期间用户换了配置：核对的结果对不上，什么都不写，也不记「是我们关的」。
#[tokio::test]
#[serial]
async fn a_change_during_the_check_cancels_turning_it_off() {
    let _home = TestHome::new();
    let (state, _) = websocket_user().await;
    let edited = live().replace("sk-relay", "sk-other");
    let during = edited.clone();
    let changed = settle_with(
        &state,
        |_, _| async { Err(failure("", true)) },
        |_| async move {
            fs::write(get_codex_config_path(), during).unwrap();
            true
        },
    )
    .await
    .unwrap();
    assert!(!changed);
    assert_eq!(live(), edited);
    assert!(!turned_off_by_us(&state).unwrap());
}
