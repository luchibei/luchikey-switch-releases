//! 幂等键的单元测试：哪些接口收、写法怎么查、前端的参数叫什么名字。
//! 带幂等键的测试要用的两个帮手（[`keyed`]、[`refused_for`]）也在这里，各批的测试共用。

use serde_json::json;

use super::tests::{args, build};
use super::{all_endpoints, ApiRequest, CallArgs, Idempotency, RelayError, RelayErrorKind};

const KEY: &str = "0F8FAD5B-D9CB-469F-A165-70867728950E";
const KEY_LOWERCASE: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

/// 同一份参数，带上幂等键
pub(super) fn keyed(call: CallArgs, key: &str) -> CallArgs {
    CallArgs {
        idempotency_key: Some(key.to_string()),
        ..call
    }
}

/// 没发出去，并且说了是幂等键的哪一种问题
pub(super) fn refused_for(result: Result<ApiRequest, RelayError>, reason: &str) {
    let error = result.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{error}");
    assert_eq!(error.reason.as_deref(), Some(reason), "{error}");
    assert_eq!(error.status, None, "refused locally, not by the gateway");
}

fn order() -> CallArgs {
    args(
        &[],
        &[],
        Some(json!({"amount": 100, "payment_type": "alipay"})),
    )
}

/// 收幂等键的接口清单；白名单里多一个少一个都要改这里和前端的说明
#[test]
fn only_ordering_and_drawing_take_an_idempotency_key() {
    let mut takers: Vec<(&str, Idempotency)> = all_endpoints()
        .filter(|endpoint| endpoint.idempotency != Idempotency::None)
        .map(|endpoint| (endpoint.name, endpoint.idempotency))
        .collect();
    takers.sort_unstable_by_key(|(name, _)| *name);
    assert_eq!(
        takers,
        [
            ("invoices.create", Idempotency::Required),
            ("lottery.draw", Idempotency::Required),
            ("payment.createOrder", Idempotency::Optional),
            ("tickets.create", Idempotency::Optional),
            ("tickets.reply", Idempotency::Optional),
        ]
    );
}

#[test]
fn idempotency_keys_go_only_where_the_endpoint_takes_one() {
    // 下单：可带可不带；带了的统一成小写发出去
    let plain = build("payment.createOrder", order()).unwrap();
    assert_eq!(plain.idempotency_key, None);
    let keyed_order = build("payment.createOrder", keyed(order(), KEY)).unwrap();
    assert_eq!(keyed_order.idempotency_key.as_deref(), Some(KEY_LOWERCASE));
    assert_eq!(keyed_order.body, plain.body);
    // 写法不对的不发（不会悄悄换成别的键）
    for bad in ["", "abc", "ord-0f8fad5b-d9cb-469f-a165-70867728950e", " "] {
        refused_for(
            build("payment.createOrder", keyed(order(), bad)),
            "IDEMPOTENCY_KEY_INVALID",
        );
    }
    // 工单创建：可选幂等键（同一次重试不重复建单）
    let ticket_plain = build(
        "tickets.create",
        args(&[], &[], Some(json!({"subject": "help", "body": "detail"}))),
    )
    .unwrap();
    assert_eq!(ticket_plain.idempotency_key, None);
    let ticket_keyed = build(
        "tickets.create",
        keyed(
            args(&[], &[], Some(json!({"subject": "help", "body": "detail"}))),
            KEY,
        ),
    )
    .unwrap();
    assert_eq!(ticket_keyed.idempotency_key.as_deref(), Some(KEY_LOWERCASE));
    refused_for(
        build(
            "tickets.create",
            keyed(args(&[], &[], Some(json!({}))), "not-a-uuid"),
        ),
        "IDEMPOTENCY_KEY_INVALID",
    );
    // 工单回复：可选幂等键（同一次重试不重复回复）
    let reply_plain = build(
        "tickets.reply",
        args(&[("id", "7")], &[], Some(json!({"body": "follow up"}))),
    )
    .unwrap();
    assert_eq!(reply_plain.idempotency_key, None);
    let reply_keyed = build(
        "tickets.reply",
        keyed(
            args(&[("id", "7")], &[], Some(json!({"body": "follow up"}))),
            KEY,
        ),
    )
    .unwrap();
    assert_eq!(reply_keyed.idempotency_key.as_deref(), Some(KEY_LOWERCASE));
    refused_for(
        build(
            "tickets.reply",
            keyed(args(&[("id", "7")], &[], Some(json!({}))), "not-a-uuid"),
        ),
        "IDEMPOTENCY_KEY_INVALID",
    );
    // 不收幂等键的接口给了就拒绝（哪怕写法是对的）
    for name in ["checkin.do", "payment.verify", "account.me"] {
        refused_for(
            build(name, keyed(CallArgs::default(), KEY)),
            "IDEMPOTENCY_KEY_NOT_ALLOWED",
        );
    }
}

#[test]
fn call_args_take_the_idempotency_key_in_camel_case() {
    let call: CallArgs = serde_json::from_value(json!({
        "body": {"amount": 1},
        "idempotencyKey": KEY_LOWERCASE,
    }))
    .unwrap();
    assert_eq!(call.idempotency_key.as_deref(), Some(KEY_LOWERCASE));
    // 老前端不给这一项
    let old: CallArgs = serde_json::from_value(json!({"query": {"page": "1"}})).unwrap();
    assert_eq!(old.idempotency_key, None);
    // 别的名字照旧不认
    assert!(serde_json::from_value::<CallArgs>(json!({"idempotency_key": "x"})).is_err());
    assert!(serde_json::from_value::<CallArgs>(json!({"headers": {}})).is_err());
    // 打印出来只有「带没带」
    let printed = format!("{call:?}");
    assert!(!printed.contains("0f8fad5b"));
    assert!(printed.contains("has_idempotency_key: true"));
}
