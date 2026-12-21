//! 第 6 批的白名单接口：怎样到网关、哪些不发、幂等键、网关的拒绝怎么报。

use super::*;

type Pairs = &'static [(&'static str, &'static str)];

/// 一个新接口应该怎样到网关
struct Expected {
    name: &'static str,
    path: Pairs,
    query: Pairs,
    body: Option<Value>,
    idempotency_key: Option<&'static str>,
    method: &'static str,
    url_path: &'static str,
}

fn get(name: &'static str, path: Pairs, query: Pairs, url_path: &'static str) -> Expected {
    Expected {
        name,
        path,
        query,
        body: None,
        idempotency_key: None,
        method: "GET",
        url_path,
    }
}

const MONITOR_FILTERS: Pairs = &[
    ("range", "24h"),
    ("platform", "anthropic,openai"),
    ("group_id", "3,5"),
    ("model", "claude-sonnet-4-5,gpt-5"),
];

fn expected_calls() -> Vec<Expected> {
    let filters = MONITOR_FILTERS;
    vec![
        get("lottery.pools", &[], &[], "/api/v1/lottery/pools"),
        Expected {
            name: "lottery.draw",
            path: &[("id", "7")],
            query: &[],
            body: None,
            idempotency_key: Some(KEY),
            method: "POST",
            url_path: "/api/v1/lottery/pools/7/draw",
        },
        get(
            "lottery.records",
            &[],
            &[("page", "2"), ("page_size", "10"), ("pool_id", "7")],
            "/api/v1/lottery/records",
        ),
        get(
            "lottery.invite",
            &[("id", "7")],
            &[],
            "/api/v1/lottery/pools/7/invite",
        ),
        Expected {
            name: "lottery.claimInvitation",
            path: &[],
            query: &[],
            body: None,
            idempotency_key: None,
            method: "POST",
            url_path: "/api/v1/lottery/invitations/claim",
        },
        get(
            "payment.coupons",
            &[],
            &[("page", "1"), ("page_size", "20"), ("status", "available")],
            "/api/v1/payment/coupons",
        ),
        Expected {
            name: "payment.couponQuote",
            path: &[("id", "12")],
            query: &[],
            body: Some(json!({"amount": 100, "payment_type": "alipay"})),
            idempotency_key: None,
            method: "POST",
            url_path: "/api/v1/payment/coupons/12/quote",
        },
        get(
            "payment.couponUsage",
            &[],
            &[("page", "1"), ("search", "1024"), ("status", "used")],
            "/api/v1/payment/coupons/usage",
        ),
        get(
            "monitor.v2Dimensions",
            &[],
            filters,
            "/api/v1/channel-monitor-v2/dimensions",
        ),
        get(
            "monitor.v2Models",
            &[],
            filters,
            "/api/v1/channel-monitor-v2/models",
        ),
        get(
            "monitor.v2Errors",
            &[],
            filters,
            "/api/v1/channel-monitor-v2/errors",
        ),
        get(
            "monitor.v2Users",
            &[],
            filters,
            "/api/v1/channel-monitor-v2/users",
        ),
        get(
            "pelican.item",
            &[("id", "42")],
            &[],
            "/api/v1/pelican-showcase/items/42",
        ),
        get(
            "usage.traffic",
            &[],
            &[
                ("period", "week"),
                ("date", "2026-12-01"),
                ("view", "details"),
                ("api_key_id", "5"),
                ("cursor", "MjAyNi0xMi0wMVQwMDowMDowMFp8OTk"),
            ],
            "/api/v1/usage/traffic",
        ),
        get(
            "usage.trafficKeys",
            &[],
            &[("q", "我的 Key")],
            "/api/v1/usage/traffic/keys",
        ),
    ]
}

#[tokio::test]
async fn parity_calls_reach_the_gateway_as_checked() {
    let h = Harness::signed_in().await;
    for expected in expected_calls() {
        let args = call_args(expected.path, expected.query, expected.body.clone());
        let args = match expected.idempotency_key {
            Some(key) => keyed(args, key),
            None => args,
        };
        let route = format!("{} {}", expected.method, expected.url_path);
        h.script(&route, success(json!({"route": route})));
        let data = h.call(expected.name, args).await.unwrap();
        assert_eq!(data, json!({"route": route}), "{}", expected.name);

        let seen = h.last();
        assert_eq!(seen.method, expected.method, "{}", expected.name);
        assert_eq!(seen.path, expected.url_path, "{}", expected.name);
        let mut query = seen.query.clone();
        query.sort();
        assert_eq!(query, pairs(expected.query), "{}", expected.name);
        assert_eq!(
            seen.body,
            expected.body.clone().unwrap_or(Value::Null),
            "{}",
            expected.name
        );
        assert_eq!(
            seen.idempotency_key.as_deref(),
            expected.idempotency_key,
            "{}",
            expected.name
        );
        assert_eq!(seen.bearer, h.access(), "{}", expected.name);
        assert_eq!(seen.user_agent.as_deref(), Some(USER_AGENT));
    }
}

#[tokio::test]
async fn parity_refused_calls_never_reach_the_gateway() {
    let h = Harness::signed_in().await;
    let before = h.seen().len();
    let pool = || call_args(&[("id", "7")], &[], None);
    let refused: Vec<(&str, CallArgs)> = vec![
        // 路径参数不对
        (
            "lottery.draw",
            keyed(call_args(&[("id", "0")], &[], None), KEY),
        ),
        ("lottery.invite", call_args(&[("id", "7/draw")], &[], None)),
        (
            "payment.couponQuote",
            call_args(&[("id", "abc")], &[], Some(json!({}))),
        ),
        ("pelican.item", call_args(&[], &[], None)),
        // 没列出的查询参数
        ("lottery.records", call_args(&[], &[("user_id", "1")], None)),
        ("payment.coupons", call_args(&[], &[("search", "x")], None)),
        (
            "monitor.v2Models",
            call_args(&[], &[("group_by", "group")], None),
        ),
        ("usage.traffic", call_args(&[], &[("user_id", "1")], None)),
        ("usage.trafficKeys", call_args(&[], &[("page", "1")], None)),
        // 幂等键用错
        ("lottery.draw", pool()),
        ("lottery.draw", keyed(pool(), "draw-1")),
        ("lottery.pools", keyed(CallArgs::default(), KEY)),
        ("lottery.claimInvitation", keyed(CallArgs::default(), KEY)),
        (
            "payment.couponQuote",
            keyed(call_args(&[("id", "12")], &[], Some(json!({}))), KEY),
        ),
        (
            "payment.createOrder",
            keyed(call_args(&[], &[], Some(json!({}))), "ord-1"),
        ),
        ("checkin.do", keyed(CallArgs::default(), KEY)),
        // 不要请求体的给了请求体
        (
            "lottery.draw",
            keyed(call_args(&[("id", "7")], &[], Some(json!({}))), KEY),
        ),
    ];
    for (name, args) in refused {
        let error = h.call(name, args).await.unwrap_err();
        assert_eq!(
            error.kind,
            RelayErrorKind::InvalidRequest,
            "{name}: {error}"
        );
        assert_eq!(error.status, None, "{name}: {error}");
    }
    assert_eq!(h.seen().len(), before, "nothing was sent");

    // 三种幂等键的问题各有各的原因码
    let reason = |error: RelayError| error.reason.unwrap_or_default();
    let missing = h.call("lottery.draw", pool()).await.unwrap_err();
    assert_eq!(reason(missing), "IDEMPOTENCY_KEY_REQUIRED");
    let invalid = h
        .call("lottery.draw", keyed(pool(), "x"))
        .await
        .unwrap_err();
    assert_eq!(reason(invalid), "IDEMPOTENCY_KEY_INVALID");
    let unwanted = h
        .call("lottery.pools", keyed(CallArgs::default(), KEY))
        .await
        .unwrap_err();
    assert_eq!(reason(unwanted), "IDEMPOTENCY_KEY_NOT_ALLOWED");
}

#[tokio::test]
async fn parity_a_retried_draw_or_order_carries_the_same_key() {
    let h = Harness::signed_in().await;
    let draw = json!({"id": 9, "pool_id": 7, "user_id": 42, "prize": {"id": 1, "name": "$1"}});
    let route = "POST /api/v1/lottery/pools/7/draw";
    h.script(route, success(draw.clone()));
    h.script(route, success(draw.clone()));
    let pool = || call_args(&[("id", "7")], &[], None);
    // 前端给的大写 UUID 统一成小写；重试给同一个键，网关回的是同一次抽奖
    let first = h
        .call("lottery.draw", keyed(pool(), &KEY.to_ascii_uppercase()))
        .await
        .unwrap();
    let second = h.call("lottery.draw", keyed(pool(), KEY)).await.unwrap();
    assert_eq!(first, draw);
    assert_eq!(second, draw);
    let keys: Vec<Option<String>> = h
        .seen()
        .into_iter()
        .filter(|seen| seen.path.ends_with("/draw"))
        .map(|seen| seen.idempotency_key)
        .collect();
    assert_eq!(keys, vec![Some(KEY.to_string()), Some(KEY.to_string())]);

    // 下单：带了就发，不带就不发（不会替前端编一个）
    let order = json!({"amount": 100, "payment_type": "alipay", "coupon_id": 12});
    h.call(
        "payment.createOrder",
        keyed(call_args(&[], &[], Some(order.clone())), KEY),
    )
    .await
    .unwrap();
    let with_key = h.last();
    assert_eq!(with_key.path, "/api/v1/payment/orders");
    assert_eq!(with_key.idempotency_key.as_deref(), Some(KEY));
    assert_eq!(with_key.body, order);
    h.call(
        "payment.createOrder",
        call_args(&[], &[], Some(order.clone())),
    )
    .await
    .unwrap();
    assert_eq!(h.last().idempotency_key, None);
    assert_eq!(h.last().body["coupon_id"], json!(12));
}

#[tokio::test]
async fn parity_a_401_retry_resends_the_same_idempotency_key() {
    let h = Harness::signed_in().await;
    let route = "POST /api/v1/lottery/pools/7/draw";
    // 网关说访问令牌过期了：刷新一次，原样再发（同一个幂等键）
    h.script(route, middleware_error(401, "TOKEN_EXPIRED"));
    h.script(route, success(json!({"id": 9})));
    let first_token = h.access();
    let data = h
        .call(
            "lottery.draw",
            keyed(call_args(&[("id", "7")], &[], None), KEY),
        )
        .await
        .unwrap();
    assert_eq!(data, json!({"id": 9}));
    let draws: Vec<Seen> = h
        .seen()
        .into_iter()
        .filter(|seen| seen.path.ends_with("/draw"))
        .collect();
    assert_eq!(draws.len(), 2);
    assert_eq!(draws[0].idempotency_key.as_deref(), Some(KEY));
    assert_eq!(draws[1].idempotency_key.as_deref(), Some(KEY));
    assert_eq!(draws[0].bearer, first_token);
    assert_eq!(draws[1].bearer, h.access());
    assert_ne!(draws[0].bearer, draws[1].bearer);
    assert_eq!(h.mock.lock().unwrap().refresh_calls, 1);
}

const DRAW_ROUTE: &str = "POST /api/v1/lottery/pools/7/draw";
const ORDER_ROUTE: &str = "POST /api/v1/payment/orders";
const QUOTE_ROUTE: &str = "POST /api/v1/payment/coupons/12/quote";

/// 网关回一个拒绝，看报出来的类别、原因码、状态码、要等的秒数
async fn refusal(h: &Harness, name: &str, route: &str, reply: Reply) -> RelayError {
    let status = reply.status.as_u16();
    let reason = reply.body["reason"].as_str().unwrap().to_string();
    h.script(route, reply);
    let args = match name {
        "lottery.draw" => keyed(call_args(&[("id", "7")], &[], None), KEY),
        "payment.createOrder" => keyed(call_args(&[], &[], Some(json!({"amount": 1}))), KEY),
        _ => call_args(&[("id", "12")], &[], Some(json!({"amount": 1}))),
    };
    let error = h.call(name, args).await.unwrap_err();
    assert_eq!(error.reason.as_deref(), Some(reason.as_str()), "{error}");
    assert_eq!(error.status, Some(status), "{reason}");
    error
}

#[tokio::test]
async fn parity_draw_refusals_keep_their_kind_and_reason() {
    use RelayErrorKind::{Conflict, Forbidden, InvalidRequest, NotFound};
    let h = Harness::signed_in().await;
    for (status, reason, kind) in [
        (400, "LOTTERY_REQUEST_KEY", InvalidRequest),
        (403, "LOTTERY_DISABLED", Forbidden),
        (403, "LOTTERY_USER_INACTIVE", Forbidden),
        (404, "LOTTERY_POOL_NOT_FOUND", NotFound),
        // 同一个键已经用在别的奖池上
        (409, "LOTTERY_KEY_REUSED", Conflict),
        (409, "LOTTERY_NO_TICKETS", Conflict),
        (409, "LOTTERY_PAUSED", Conflict),
        (409, "LOTTERY_EMPTY", Conflict),
    ] {
        let error = refusal(&h, "lottery.draw", DRAW_ROUTE, failure(status, reason)).await;
        assert_eq!(error.kind, kind, "{reason}: {error}");
        assert_eq!(error.retry_after, None, "{reason}");
    }
}

#[tokio::test]
async fn parity_order_idempotency_refusals_keep_their_kind_and_reason() {
    use RelayErrorKind::{Conflict, InvalidRequest, Server};
    let h = Harness::signed_in().await;
    for (status, reason, kind) in [
        (400, "IDEMPOTENCY_KEY_INVALID", InvalidRequest),
        // 同一个键、不同的请求体
        (409, "IDEMPOTENCY_KEY_CONFLICT", Conflict),
        (503, "IDEMPOTENCY_STORE_UNAVAILABLE", Server),
        // 优惠券的报价变了：重新报价再下单
        (409, "COUPON_QUOTE_CHANGED", Conflict),
    ] {
        let reply = failure(status, reason);
        let error = refusal(&h, "payment.createOrder", ORDER_ROUTE, reply).await;
        assert_eq!(error.kind, kind, "{reason}: {error}");
        assert_eq!(error.retry_after, None, "{reason}");
    }
    // 上一次还在处理、或者刚失败还在退避：网关说了等几秒
    for (reason, wait, seconds) in [
        ("IDEMPOTENCY_IN_PROGRESS", "3", 3),
        ("IDEMPOTENCY_RETRY_BACKOFF", "7", 7),
    ] {
        let reply = Reply {
            retry_after: Some(wait),
            ..failure(409, reason)
        };
        let error = refusal(&h, "payment.createOrder", ORDER_ROUTE, reply).await;
        assert_eq!(error.kind, Conflict, "{reason}: {error}");
        assert_eq!(error.retry_after, Some(seconds), "{reason}");
    }
}

#[tokio::test]
async fn parity_coupon_quote_refusals_keep_their_kind_and_reason() {
    use RelayErrorKind::{Forbidden, InvalidRequest};
    let h = Harness::signed_in().await;
    for (status, reason, kind) in [
        (400, "COUPON_UNAVAILABLE", InvalidRequest),
        (400, "COUPON_MIN_AMOUNT", InvalidRequest),
        (400, "COUPON_CURRENCY_MISMATCH", InvalidRequest),
        (400, "COUPON_NO_BENEFIT", InvalidRequest),
        (403, "PAYMENT_DISABLED", Forbidden),
    ] {
        let reply = failure(status, reason);
        let error = refusal(&h, "payment.couponQuote", QUOTE_ROUTE, reply).await;
        assert_eq!(error.kind, kind, "{reason}: {error}");
    }
}

#[tokio::test]
async fn parity_v2305_agent_binance_announcements_and_optional_auth_calls() {
    let h = Harness::signed_in().await;

    // 1. 代理商分销 4 接口
    h.script(
        "GET /api/v1/user/aff/agent/groups",
        success(json!([{"group_id": 18, "purchase_multiplier": 0.8, "sell_multiplier": 1.2}])),
    );
    let groups = h
        .call("affiliate.agentGroups", CallArgs::default())
        .await
        .unwrap();
    assert_eq!(groups[0]["group_id"], json!(18));

    h.script(
        "PUT /api/v1/user/aff/agent/groups/18/rate",
        success(json!({"group_id": 18, "sell_multiplier": 1.35})),
    );
    let updated = h
        .call(
            "affiliate.agentUpdateRate",
            call_args(&[("id", "18")], &[], Some(json!({"sell_multiplier": 1.35}))),
        )
        .await
        .unwrap();
    assert_eq!(updated["sell_multiplier"], json!(1.35));

    h.script(
        "GET /api/v1/user/aff/agent/settlements",
        success(json!({"items": [{"id": 500, "amount": "0.12345678"}]})),
    );
    let settlements = h
        .call(
            "affiliate.agentSettlements",
            call_args(
                &[],
                &[("limit", "50"), ("before_id", "600"), ("group_id", "18")],
                None,
            ),
        )
        .await
        .unwrap();
    assert_eq!(settlements["items"][0]["id"], json!(500));

    h.script(
        "GET /api/v1/user/aff/agent/totals",
        success(json!({"total_commission": "12.34567890"})),
    );
    let totals = h
        .call("affiliate.agentTotals", CallArgs::default())
        .await
        .unwrap();
    assert_eq!(totals["total_commission"], json!("12.34567890"));

    // 2. Binance Pay 回执认领
    h.script(
        "POST /api/v1/payment/orders/901/binance-claim",
        success(json!({"id": 901, "status": "PAID"})),
    );
    let claimed = h
        .call(
            "payment.binanceClaim",
            call_args(
                &[("id", "901")],
                &[],
                Some(json!({"binance_order_id": "BP20261221000123"})),
            ),
        )
        .await
        .unwrap();
    assert_eq!(claimed["status"], json!("PAID"));

    // 3. 公告保留 show_in_header 字段透传
    h.script(
        "GET /api/v1/announcements",
        success(json!([{"id": 9, "title": "维护通知", "notify_mode": "banner", "show_in_header": true}])),
    );
    let notices = h
        .call("announcements.list", CallArgs::default())
        .await
        .unwrap();
    assert_eq!(notices[0]["show_in_header"], json!(true));

    // 4. pricing.plaza 与 pricing.performance 已登录时携带 Bearer
    h.script(
        "GET /api/v1/model-plaza",
        success(json!({"description": "signed-in plaza"})),
    );
    let plaza = h.call("pricing.plaza", CallArgs::default()).await.unwrap();
    assert_eq!(plaza["description"], json!("signed-in plaza"));
    assert_eq!(h.last().bearer, h.access());

    h.script(
        "GET /api/v1/model-plaza/performance",
        success(json!({"buckets": []})),
    );
    let perf = h
        .call(
            "pricing.performance",
            call_args(&[], &[("group_id", "18")], None),
        )
        .await
        .unwrap();
    assert_eq!(perf["buckets"], json!([]));
    assert_eq!(h.last().bearer, h.access());

    // 5. pricing.plaza 与 pricing.performance 未登录时匿名访问（不带 Bearer）
    let guest = Harness::signed_out().await;
    guest.script(
        "GET /api/v1/model-plaza",
        success(json!({"description": "public plaza"})),
    );
    let public_plaza = guest
        .call("pricing.plaza", CallArgs::default())
        .await
        .unwrap();
    assert_eq!(public_plaza["description"], json!("public plaza"));
    assert_eq!(guest.last().bearer, None);

    guest.script(
        "GET /api/v1/model-plaza/performance",
        success(json!({"buckets": [{"ts": 1}]})),
    );
    let public_perf = guest
        .call(
            "pricing.performance",
            call_args(&[], &[("group_id", "18")], None),
        )
        .await
        .unwrap();
    assert_eq!(public_perf["buckets"][0]["ts"], json!(1));
    assert_eq!(guest.last().bearer, None);
}

#[tokio::test]
async fn parity_tray_soft_auth_never_revokes_stored_session_on_401() {
    let h = Harness::signed_in().await;
    assert!(h.account.status().await.signed_in);
    let initial_session_id = h.account.session_id_for_test().await.unwrap();

    // 1. 使 refresh 永远失败（模拟瞬时/陈旧 401 + 刷新被拒），验证软鉴权不清除主应用会话
    {
        let mut mock = h.mock.lock().unwrap();
        mock.access = Some("rotated-elsewhere".to_string());
        mock.refresh = Some("rt_server_rotated".to_string());
    }

    let dash_err = h.account.dashboard_read_only_no_logout().await.unwrap_err();
    assert_eq!(dash_err.kind, RelayErrorKind::SessionExpired);
    assert_eq!(dash_err.status, Some(401));
    assert!(
        h.account.status().await.signed_in,
        "tray dashboard soft-auth 401 must NEVER silently log out the main app session"
    );
    assert_eq!(
        h.account.session_id_for_test().await,
        Some(initial_session_id)
    );

    let subs_err = h
        .account
        .call_read_only_soft_auth("subscriptions.list", CallArgs::default())
        .await
        .unwrap_err();
    assert_eq!(subs_err.kind, RelayErrorKind::SessionExpired);
    assert_eq!(subs_err.status, Some(401));
    assert!(
        h.account.status().await.signed_in,
        "tray subscriptions soft-auth 401 must NEVER silently log out the main app session"
    );
    assert_eq!(
        h.account.session_id_for_test().await,
        Some(initial_session_id)
    );

    // 2. 即使刷新成功换出新令牌，下游只读接口依然返回 401，软鉴权也绝不清除主应用会话
    h.script(
        "GET /api/v1/subscriptions",
        middleware_error(401, "INVALID_TOKEN"),
    );
    h.script(
        "GET /api/v1/subscriptions",
        middleware_error(401, "INVALID_TOKEN"),
    );
    {
        // Restore refresh token on mock server so refresh itself succeeds
        let mut mock = h.mock.lock().unwrap();
        mock.refresh = Some("rt_0001".to_string());
    }
    let second_err = h
        .account
        .call_read_only_soft_auth("subscriptions.list", CallArgs::default())
        .await
        .unwrap_err();
    assert_eq!(second_err.kind, RelayErrorKind::SessionExpired);
    assert_eq!(second_err.status, Some(401));
    assert_eq!(second_err.reason.as_deref(), Some("INVALID_TOKEN"));
    assert!(
        h.account.status().await.signed_in,
        "post-refresh 401 in tray soft-auth must still preserve stored session"
    );

    // 3. 软鉴权拒绝非 GET 接口（最小只读权限边界）
    let mut_err = h
        .account
        .call_read_only_soft_auth("checkin.do", CallArgs::default())
        .await
        .unwrap_err();
    assert_eq!(mut_err.kind, RelayErrorKind::InvalidRequest);
}
