//! 新建 Key 时自定义 Key 值；按 ID 测一把 Key（Key 不出 Rust）。

use super::*;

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

    // 不合规的在本机拦下：试错次数网关是要计数限流的
    let before = h.seen().len();
    for bad in ["short", "has space 0123456789", "sk.dots.0123456789abc"] {
        let error = h
            .account
            .create_key(&key_input("bad", Some(bad)))
            .await
            .unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{error}");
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
            403,
            "API_KEY_EXPIRED",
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
        let sent = serde_json::to_value(&result).unwrap();
        assert_eq!(sent["errorKind"], json!(wire), "{code}");
        assert!(sent.get("modelCount").is_none(), "{code}");
    }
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
