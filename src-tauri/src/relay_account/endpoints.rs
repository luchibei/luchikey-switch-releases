//! 网页控制台里普通用户能做的事，在软件里原生做（签到、充值、订单、改 Key……）。
//!
//! 除了 `api.rs` 里有类型的那几个接口，其余的用户接口都走这张白名单：前端只能按名字调用这里
//! 列出的接口；路径参数、查询参数、请求体都在这里检查，不合规的请求不发出去；访问令牌照旧
//! 只在 Rust 里。回应是网关信封里的 `data`（原样的 JSON），由前端按各接口的格式校验。
//! 新接口加在 [`ENDPOINTS`] 里，并在 `tests.rs` 的模拟网关上测一遍。

use std::collections::{BTreeMap, HashMap};

use reqwest::Method;
use serde::Deserialize;
use serde_json::Value;

use super::client::ApiRequest;
use super::error::RelayError;
use super::RelayAccount;

/// 查询参数值最长多少字
const MAX_QUERY_VALUE_CHARS: usize = 200;
/// 请求体最大多少字节（网页控制台最大的请求是改 Key，带 IP 名单也远小于这个）
const MAX_BODY_BYTES: usize = 32 * 1024;
/// 订单号这类路径参数最长多少字
const MAX_TOKEN_CHARS: usize = 64;

/// 要不要登录
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Access {
    /// 不带令牌（公开的设置）
    Public,
    /// 带访问令牌；401 时刷新一次再试
    User,
}

/// 带不带请求体
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Body {
    None,
    /// 一个 JSON 对象
    Json,
}

/// 白名单里的一个接口。`path` 里可以有 `{id}`（正整数）和 `{trade}`（订单号：字母、数字、`_`、`-`）。
#[derive(Debug)]
struct Endpoint {
    name: &'static str,
    method: Method,
    path: &'static str,
    query: &'static [&'static str],
    body: Body,
    access: Access,
}

const fn endpoint(
    name: &'static str,
    method: Method,
    path: &'static str,
    query: &'static [&'static str],
    body: Body,
    access: Access,
) -> Endpoint {
    Endpoint {
        name,
        method,
        path,
        query,
        body,
        access,
    }
}

const NO_QUERY: &[&str] = &[];
const ORDER_LIST_QUERY: &[&str] = &["page", "page_size", "status", "order_type", "payment_type"];

/// 白名单。名字是前端用的；路径是 `/api/v1` 之后的部分，照线上网关（7fc980909）的路由。
static ENDPOINTS: &[Endpoint] = &[
    // 账号
    endpoint(
        "account.me",
        Method::GET,
        "/auth/me",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "settings.public",
        Method::GET,
        "/settings/public",
        NO_QUERY,
        Body::None,
        Access::Public,
    ),
    // 每日签到（转盘）
    endpoint(
        "checkin.status",
        Method::GET,
        "/user/check-in",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "checkin.do",
        Method::POST,
        "/user/check-in",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 充值与订单
    endpoint(
        "payment.checkoutInfo",
        Method::GET,
        "/payment/checkout-info",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.config",
        Method::GET,
        "/payment/config",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.createOrder",
        Method::POST,
        "/payment/orders",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "payment.order",
        Method::GET,
        "/payment/orders/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.verify",
        Method::POST,
        "/payment/orders/verify",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "payment.cancel",
        Method::POST,
        "/payment/orders/{id}/cancel",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.verifyTransaction",
        Method::POST,
        "/payment/orders/{id}/verify-transaction",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "payment.crypto",
        Method::GET,
        "/payment/crypto/{trade}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.myOrders",
        Method::GET,
        "/payment/orders/my",
        ORDER_LIST_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.refundProviders",
        Method::GET,
        "/payment/orders/refund-eligible-providers",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.requestRefund",
        Method::POST,
        "/payment/orders/{id}/refund-request",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // API Key
    endpoint(
        "keys.get",
        Method::GET,
        "/keys/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "keys.update",
        Method::PUT,
        "/keys/{id}",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
];

/// 前端给的参数：路径参数、查询参数、请求体。
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CallArgs {
    #[serde(default)]
    pub path: HashMap<String, String>,
    #[serde(default)]
    pub query: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<Value>,
}

fn find(name: &str) -> Result<&'static Endpoint, RelayError> {
    ENDPOINTS
        .iter()
        .find(|endpoint| endpoint.name == name)
        .ok_or_else(|| RelayError::invalid_input("unknown endpoint"))
}

/// 路径参数：`{id}` 是不以 0 开头的正整数，`{trade}` 是订单号
fn path_value(placeholder: &str, value: &str) -> Result<String, RelayError> {
    let bad = || RelayError::invalid_input(format!("invalid path parameter {placeholder}"));
    match placeholder {
        "id" => {
            let digits = !value.is_empty()
                && value.len() <= 19
                && !value.starts_with('0')
                && value.bytes().all(|b| b.is_ascii_digit());
            if digits && value.parse::<u64>().is_ok() {
                Ok(value.to_string())
            } else {
                Err(bad())
            }
        }
        "trade" => {
            let token = !value.is_empty()
                && value.chars().count() <= MAX_TOKEN_CHARS
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
            if token {
                Ok(value.to_string())
            } else {
                Err(bad())
            }
        }
        _ => Err(bad()),
    }
}

/// 把模板里的 `{名字}` 换成检查过的值；参数要一个不多一个不少
fn fill_path(template: &str, params: &HashMap<String, String>) -> Result<String, RelayError> {
    let mut path = String::with_capacity(template.len());
    let mut used = 0usize;
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        let close = rest[open..]
            .find('}')
            .map(|offset| open + offset)
            .ok_or_else(|| RelayError::invalid_input("bad endpoint template"))?;
        let placeholder = &rest[open + 1..close];
        let value = params.get(placeholder).ok_or_else(|| {
            RelayError::invalid_input(format!("missing path parameter {placeholder}"))
        })?;
        path.push_str(&rest[..open]);
        path.push_str(&path_value(placeholder, value)?);
        used += 1;
        rest = &rest[close + 1..];
    }
    path.push_str(rest);
    if used != params.len() {
        return Err(RelayError::invalid_input("unexpected path parameter"));
    }
    Ok(path)
}

fn check_query(
    allowed: &[&str],
    query: &BTreeMap<String, String>,
) -> Result<Vec<(String, String)>, RelayError> {
    query
        .iter()
        .map(|(key, value)| {
            if !allowed.contains(&key.as_str()) {
                return Err(RelayError::invalid_input(format!(
                    "unexpected query parameter {key}"
                )));
            }
            let clean = value.chars().count() <= MAX_QUERY_VALUE_CHARS
                && !value.chars().any(char::is_control);
            if clean {
                Ok((key.clone(), value.clone()))
            } else {
                Err(RelayError::invalid_input(format!(
                    "invalid query parameter {key}"
                )))
            }
        })
        .collect()
}

fn check_body(rule: Body, body: Option<Value>) -> Result<Option<Value>, RelayError> {
    match (rule, body) {
        (Body::None, None) => Ok(None),
        (Body::None, Some(_)) => Err(RelayError::invalid_input("this endpoint takes no body")),
        (Body::Json, None) => Ok(Some(Value::Object(serde_json::Map::new()))),
        (Body::Json, Some(body @ Value::Object(_))) => {
            let size = serde_json::to_vec(&body)
                .map(|bytes| bytes.len())
                .unwrap_or(usize::MAX);
            if size <= MAX_BODY_BYTES {
                Ok(Some(body))
            } else {
                Err(RelayError::invalid_input("request body is too large"))
            }
        }
        (Body::Json, Some(_)) => Err(RelayError::invalid_input("request body must be an object")),
    }
}

/// 白名单里的接口加上检查过的参数，组成一次请求；不合规时不发请求，直接报 `InvalidRequest`。
fn build_request(endpoint: &Endpoint, args: CallArgs) -> Result<ApiRequest, RelayError> {
    let path = fill_path(endpoint.path, &args.path)?;
    let query = check_query(endpoint.query, &args.query)?;
    let body = check_body(endpoint.body, args.body)?;
    let request = ApiRequest::new(endpoint.method.clone(), path, body);
    Ok(query.into_iter().fold(request, |request, (key, value)| {
        request.with_query(&key, value)
    }))
}

impl RelayAccount {
    /// 按名字调用白名单里的一个用户接口，回网关信封里的 `data`。
    pub async fn call(&self, name: &str, args: CallArgs) -> Result<Value, RelayError> {
        let endpoint = find(name)?;
        let request = build_request(endpoint, args)?;
        match endpoint.access {
            Access::Public => self.client.send(&request, None).await,
            Access::User => self.authed(request).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::relay_account::error::RelayErrorKind;
    use serde_json::json;

    fn args(path: &[(&str, &str)], query: &[(&str, &str)], body: Option<Value>) -> CallArgs {
        CallArgs {
            path: path
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            query: query
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            body,
        }
    }

    fn build(name: &str, call: CallArgs) -> Result<ApiRequest, RelayError> {
        build_request(find(name)?, call)
    }

    fn refused(result: Result<ApiRequest, RelayError>) {
        let error = result.unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{error}");
    }

    #[test]
    fn every_endpoint_is_unique_and_well_formed() {
        let mut names: Vec<&str> = ENDPOINTS.iter().map(|e| e.name).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), ENDPOINTS.len(), "duplicate endpoint names");
        for endpoint in ENDPOINTS {
            assert!(endpoint.path.starts_with('/'), "{}", endpoint.name);
            assert!(!endpoint.path.contains("/admin"), "{}", endpoint.name);
            // GET 不带请求体
            if endpoint.method == Method::GET {
                assert_eq!(endpoint.body, Body::None, "{}", endpoint.name);
            }
        }
    }

    #[test]
    fn fills_checked_path_parameters() {
        let request = build("payment.order", args(&[("id", "42")], &[], None)).unwrap();
        assert_eq!(request.method, Method::GET);
        assert_eq!(request.path, "/payment/orders/42");
        let request = build(
            "payment.crypto",
            args(&[("trade", "LK_2026-11-24_abc")], &[], None),
        )
        .unwrap();
        assert_eq!(request.path, "/payment/crypto/LK_2026-11-24_abc");
    }

    #[test]
    fn refuses_bad_path_parameters() {
        for id in [
            "",
            "0",
            "042",
            "-1",
            "1.5",
            "abc",
            "12/../admin",
            "99999999999999999999",
        ] {
            refused(build("payment.order", args(&[("id", id)], &[], None)));
        }
        let too_long = "x".repeat(MAX_TOKEN_CHARS + 1);
        for trade in ["", "a/b", "a b", "a?b", too_long.as_str()] {
            refused(build(
                "payment.crypto",
                args(&[("trade", trade)], &[], None),
            ));
        }
        // 少给、多给、给错名字
        refused(build("payment.order", args(&[], &[], None)));
        refused(build(
            "payment.order",
            args(&[("id", "1"), ("extra", "2")], &[], None),
        ));
        refused(build("payment.order", args(&[("trade", "1")], &[], None)));
        refused(build("account.me", args(&[("id", "1")], &[], None)));
    }

    #[test]
    fn passes_only_listed_query_parameters() {
        let request = build(
            "payment.myOrders",
            args(&[], &[("page", "2"), ("status", "PENDING")], None),
        )
        .unwrap();
        assert_eq!(
            request.query,
            vec![
                ("page".to_string(), "2".to_string()),
                ("status".to_string(), "PENDING".to_string()),
            ]
        );
        refused(build(
            "payment.myOrders",
            args(&[], &[("user_id", "1")], None),
        ));
        refused(build("account.me", args(&[], &[("page", "1")], None)));
        refused(build(
            "payment.myOrders",
            args(&[], &[("status", "a\nb")], None),
        ));
        let long = "x".repeat(MAX_QUERY_VALUE_CHARS + 1);
        refused(build(
            "payment.myOrders",
            args(&[], &[("status", &long)], None),
        ));
    }

    #[test]
    fn checks_the_body() {
        let body = json!({"amount": 100, "payment_type": "alipay"});
        let request = build("payment.createOrder", args(&[], &[], Some(body.clone()))).unwrap();
        assert_eq!(request.method, Method::POST);
        assert_eq!(request.body, Some(body));
        // 要请求体的接口没给就发一个空对象
        let request = build("payment.verify", CallArgs::default()).unwrap();
        assert_eq!(request.body, Some(json!({})));
        // 不要请求体的接口给了、请求体不是对象、太大
        refused(build("checkin.do", args(&[], &[], Some(json!({})))));
        refused(build(
            "payment.createOrder",
            args(&[], &[], Some(json!([1, 2]))),
        ));
        let huge = json!({"note": "x".repeat(MAX_BODY_BYTES)});
        refused(build("payment.createOrder", args(&[], &[], Some(huge))));
        // PUT 改 Key
        let request = build(
            "keys.update",
            args(&[("id", "7")], &[], Some(json!({"status": "inactive"}))),
        )
        .unwrap();
        assert_eq!(
            (request.method, request.path.as_str()),
            (Method::PUT, "/keys/7")
        );
    }

    #[test]
    fn refuses_unknown_endpoints() {
        refused(build("admin.users", CallArgs::default()));
        refused(build("", CallArgs::default()));
    }
}
