//! 新建 Key 时自定义 Key 值、并发与花费上限、IP 名单；按 ID 测一把 Key（Key 不出 Rust）。

use super::*;

fn ip_rules(items: &[&str]) -> Option<Vec<String>> {
    Some(items.iter().map(|item| item.to_string()).collect())
}

#[tokio::test]
async fn parity_create_key_sends_limits_and_ip_rules() {
    let h = Harness::signed_in().await;
    let route = "POST /api/v1/keys";
    let created = json!({
        "id": 99, "key": API_KEY, "name": "limited", "status": "active",
        "concurrency_limit": 4, "ip_whitelist": ["203.0.113.8", "10.0.0.0/24"],
        "ip_blacklist": null,
    });
    h.script(route, success(created));
    let input = CreateKeyInput {
        concurrency_limit: Some(4),
        rate_limit_5h: Some(1.5),
        rate_limit_1d: Some(10.0),
        rate_limit_7d: Some(0.0),
        ip_whitelist: ip_rules(&[" 203.0.113.8", "", "10.0.0.0/24", "203.0.113.8"]),
        ip_blacklist: Some(Vec::new()),
        ..key_input("limited", None)
    };
    let key = h.account.create_key(&input).await.unwrap();
    // 网关回的 Key 带着并发上限和名单（没设的名单是 null）
    assert_eq!(key.concurrency_limit, 4);
    assert_eq!(key.ip_whitelist, vec!["203.0.113.8", "10.0.0.0/24"]);
    assert!(key.ip_blacklist.is_empty());
    let seen = h.last();
    assert_eq!(seen.path, "/api/v1/keys");
    // 只发设了的：0 和空名单不发；名单去掉首尾空白、空行和重复
    assert_eq!(
        seen.body,
        json!({
            "name": "limited", "group_id": 3, "concurrency_limit": 4,
            "rate_limit_5h": 1.5, "rate_limit_1d": 10.0,
            "ip_whitelist": ["203.0.113.8", "10.0.0.0/24"],
        })
    );
    assert_eq!(seen.idempotency_key.as_deref(), Some(KEY));

    // 不合规的在本机拦下（不发请求），带原因码。IP 名单的码网关也会回；限额的两个码是应用
    // 自己用的（网关的接口对负数回不带原因码的 400）
    let before = h.seen().len();
    let refused = [
        (
            CreateKeyInput {
                ip_blacklist: ip_rules(&["10.0.0.1", "999.1.1.1"]),
                ..key_input("bad", None)
            },
            "INVALID_IP_PATTERN",
        ),
        (
            CreateKeyInput {
                concurrency_limit: Some(-2),
                ..key_input("bad", None)
            },
            "INVALID_CONCURRENCY_LIMIT",
        ),
        (
            CreateKeyInput {
                rate_limit_7d: Some(f64::NAN),
                ..key_input("bad", None)
            },
            "API_KEY_LIMIT_INVALID",
        ),
    ];
    for (bad, reason) in refused {
        let error = h.account.create_key(&bad).await.unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{reason}");
        assert_eq!(error.reason.as_deref(), Some(reason));
        assert!(!error.message.contains("999.1.1.1"), "{error}");
    }
    assert_eq!(h.seen().len(), before);

    // 网关的拒绝照原因码报（比如站点关了一把 Key 用多个分组）
    for reason in ["INVALID_IP_PATTERN", "API_KEY_MULTI_GROUP_DISABLED"] {
        h.script(route, failure(400, reason));
        let error = h.account.create_key(&input).await.unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{reason}");
        assert_eq!(error.reason.as_deref(), Some(reason));
    }
}

#[tokio::test]
async fn parity_create_key_sends_a_valid_custom_key_only() {
    let h = Harness::signed_in().await;
    let route = "POST /api/v1/keys";
    let created = json!({"id": 99, "key": API_KEY, "name": "mine", "status": "active"});
    h.script(route, success(created.clone()));
    let key = h
        .account
        .create_key(&key_input(" mine ", Some(API_KEY)))
        .await
        .unwrap();
    assert_eq!((key.id, key.key.as_str()), (99, API_KEY));
    let seen = h.last();
    assert_eq!(seen.path, "/api/v1/keys");
    assert_eq!(
        seen.body,
        json!({"name": "mine", "group_id": 3, "custom_key": API_KEY})
    );
    assert_eq!(seen.idempotency_key.as_deref(), Some(KEY));

    // 不给、给空串：不发 custom_key，让网关生成
    for none in [None, Some("")] {
        h.script(route, success(created.clone()));
        h.account
            .create_key(&key_input("auto", none))
            .await
            .unwrap();
        assert_eq!(h.last().body, json!({"name": "auto", "group_id": 3}));
    }

    // 不合规的在本机拦下，原因码和网关的 `ValidateCustomKey` 一样（界面照原因码提示）
    let before = h.seen().len();
    for (bad, reason) in [
        ("short", "API_KEY_TOO_SHORT"),
        ("has space 0123456789", "API_KEY_INVALID_CHARS"),
        ("sk.dots.0123456789abc", "API_KEY_INVALID_CHARS"),
    ] {
        let error = h
            .account
            .create_key(&key_input("bad", Some(bad)))
            .await
            .unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{error}");
        assert_eq!(error.reason.as_deref(), Some(reason), "{error}");
        assert!(!error.message.contains(bad), "{error}");
    }
    assert_eq!(h.seen().len(), before);

    // 网关的拒绝照原因码报
    for (status, reason, kind) in [
        (400, "API_KEY_TOO_SHORT", RelayErrorKind::InvalidRequest),
        (400, "API_KEY_INVALID_CHARS", RelayErrorKind::InvalidRequest),
        (409, "API_KEY_EXISTS", RelayErrorKind::Conflict),
        (429, "API_KEY_RATE_LIMITED", RelayErrorKind::RateLimited),
    ] {
        h.script(route, failure(status, reason));
        let error = h
            .account
            .create_key(&key_input("dup", Some(API_KEY)))
            .await
            .unwrap_err();
        assert_eq!(error.kind, kind, "{reason}");
        assert_eq!(error.reason.as_deref(), Some(reason));
    }
}

#[tokio::test]
async fn parity_key_test_probes_the_gateway_without_exposing_the_key() {
    let h = Harness::signed_in().await;
    let lookup = "GET /api/v1/keys/5";
    let models = "GET /v1/models";
    let key = json!({"id": 5, "key": API_KEY, "name": "mine", "status": "active"});
    let listing = Reply {
        status: StatusCode::OK,
        retry_after: None,
        body: json!({"object": "list", "data": [{"id": "a"}, {"id": "b"}, {"id": "c"}]}),
    };
    h.script(lookup, success(key.clone()));
    h.script(models, listing);
    let result = h.account.test_key(5).await.unwrap();
    assert!(result.ok);
    assert_eq!((result.status, result.model_count), (Some(200), Some(3)));
    assert_eq!((result.error_kind, result.reason.clone()), (None, None));
    // 探测用的是这把 Key，不是账号的访问令牌
    let probe = h.last();
    assert_eq!(
        (probe.method.as_str(), probe.path.as_str()),
        ("GET", "/v1/models")
    );
    assert_eq!(probe.bearer.as_deref(), Some(API_KEY));
    assert_eq!(probe.user_agent.as_deref(), Some(USER_AGENT));
    assert!(probe.query.is_empty());
    // 给前端的结果里没有 Key
    let sent = serde_json::to_value(&result).unwrap();
    assert!(!sent.to_string().contains(API_KEY));
    assert!(!format!("{result:?}").contains(API_KEY));
    assert_eq!(sent["ok"], json!(true));
    assert_eq!(sent["modelCount"], json!(3));
    assert_eq!(sent["models"], json!(["a", "b", "c"]));
    assert!(sent["latencyMs"].is_u64());
    assert!(sent.get("errorKind").is_none());

    // 网关不认这把 Key：是结果，不是错误
    let cases = [
        (
            401,
            "API_KEY_DISABLED",
            KeyTestErrorKind::Unauthorized,
            "unauthorized",
        ),
        (
            401,
            "USER_NOT_FOUND",
            KeyTestErrorKind::Unauthorized,
            "unauthorized",
        ),
        (
            402,
            "INSUFFICIENT_BALANCE",
            KeyTestErrorKind::PaymentRequired,
            "paymentRequired",
        ),
        (
            403,
            "API_KEY_EXPIRED",
            KeyTestErrorKind::Forbidden,
            "forbidden",
        ),
        (
            403,
            "GROUP_DISABLED",
            KeyTestErrorKind::Forbidden,
            "forbidden",
        ),
        (
            403,
            "GROUP_DELETED",
            KeyTestErrorKind::Forbidden,
            "forbidden",
        ),
        (
            403,
            "NO_ELIGIBLE_API_KEY_GROUP",
            KeyTestErrorKind::Forbidden,
            "forbidden",
        ),
        (
            429,
            "API_KEY_QUOTA_EXHAUSTED",
            KeyTestErrorKind::RateLimited,
            "rateLimited",
        ),
        (
            499,
            "CLIENT_CLOSED_REQUEST",
            KeyTestErrorKind::ClientCancelled,
            "clientCancelled",
        ),
        (
            503,
            "API_KEY_AUTH_OVERLOADED",
            KeyTestErrorKind::Server,
            "server",
        ),
    ];
    for (status, code, kind, wire) in cases {
        h.script(lookup, success(key.clone()));
        h.script(models, middleware_error(status, code));
        let result = h.account.test_key(5).await.unwrap();
        assert!(!result.ok, "{code}");
        assert_eq!(result.status, Some(status), "{code}");
        assert_eq!(result.error_kind, Some(kind), "{code}");
        assert_eq!(result.reason.as_deref(), Some(code));
        assert_eq!(result.model_count, None, "{code}");
        assert_eq!(result.models, None, "{code}");
        let sent = serde_json::to_value(&result).unwrap();
        assert_eq!(sent["errorKind"], json!(wire), "{code}");
        assert!(sent.get("modelCount").is_none(), "{code}");
        assert!(sent.get("models").is_none(), "{code}");
    }

    // Handler `response.ErrorFrom` 风格（数字 code + 字符串 reason）：MODEL_LISTING_UNAVAILABLE
    h.script(lookup, success(key));
    h.script(models, failure(503, "MODEL_LISTING_UNAVAILABLE"));
    let unavailable = h.account.test_key(5).await.unwrap();
    assert!(!unavailable.ok);
    assert_eq!(unavailable.status, Some(503));
    assert_eq!(unavailable.error_kind, Some(KeyTestErrorKind::Server));
    assert_eq!(
        unavailable.reason.as_deref(),
        Some("MODEL_LISTING_UNAVAILABLE")
    );
}

#[tokio::test]
async fn parity_key_test_fails_before_probing_when_the_key_is_unavailable() {
    let h = Harness::signed_in().await;
    let probes = |h: &Harness| {
        h.seen()
            .into_iter()
            .filter(|seen| seen.path == "/v1/models")
            .count()
    };
    // ID 不对：不发任何请求
    let before = h.seen().len();
    for id in [0, -3] {
        let error = h.account.test_key(id).await.unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest);
    }
    assert_eq!(h.seen().len(), before);
    // 这把 Key 不在了（或不是自己的）
    h.script("GET /api/v1/keys/5", failure(404, "API_KEY_NOT_FOUND"));
    let error = h.account.test_key(5).await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::NotFound);
    // 网关给的 Key 放不进请求头：不拿去探，也不把它写进错误里
    let broken = json!({"id": 6, "key": "sk broken\nkey", "name": "x"});
    h.script("GET /api/v1/keys/6", success(broken));
    let error = h.account.test_key(6).await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::UnexpectedResponse);
    assert!(!error.message.contains("broken"), "{error}");
    assert_eq!(probes(&h), 0);

    // 没登录
    let signed_out = Harness::signed_out().await;
    let error = signed_out.account.test_key(5).await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::NotSignedIn);
    assert!(signed_out.seen().is_empty());
}
