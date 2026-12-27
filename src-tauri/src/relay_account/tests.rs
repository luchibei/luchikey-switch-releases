//! 对着本机的模拟网关走完整流程：登录、两步验证、刷新（单飞、轮换、被拒）、重启恢复、退出、
//! Key 与兑换。模拟网关的回应格式照线上网关（v2.24.2）的处理函数和中间件。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use serde_json::{json, Value};
use tempfile::TempDir;

use super::client::{GatewayClient, USER_AGENT};
use super::error::RelayErrorKind;
use super::secrets::memory::MemoryStore;
use super::session::SessionStore;
use super::types::CreateKeyInput;
use super::{
    BindEmailInput, CallArgs, ChangePasswordInput, LoginInput, LoginOutcome, RegisterInput,
    RelayAccount, ResetPasswordInput,
};

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum RefreshMode {
    #[default]
    Rotate,
    /// 网关说刷新令牌被重放（已用过）
    Reused,
    /// 网关暂时不可用
    Unavailable,
    /// 登录不给刷新令牌（网关 Redis 出问题时的回退）
    NoRefreshToken,
    /// 边缘（nginx、防火墙）回的 403，没有网关的原因码
    EdgeForbidden,
}

#[derive(Debug, Default)]
struct Mock {
    generation: u32,
    access: Option<String>,
    refresh: Option<String>,
    refresh_mode: RefreshMode,
    refresh_delay_ms: u64,
    refresh_calls: u32,
    two_factor_expired: bool,
    logout_fails: bool,
    logout_tokens: Vec<String>,
    user_agents: Vec<String>,
    checkin_device_ids: Vec<Option<String>>,
    idempotency_keys: Vec<String>,
    created: Vec<Value>,
    deleted: Vec<i64>,
    key_count: usize,
    trend_queries: Vec<HashMap<String, String>>,
    /// 白名单接口收到的请求：`方法 路径`、查询参数、请求体
    console_calls: Vec<(String, HashMap<String, String>, Value)>,
    origin: String,
    studio_handoff_responses: Vec<(StatusCode, Value)>,
    studio_targets: Vec<String>,
    mcp_grants: Vec<Value>,
    mcp_revoked_grants: Vec<String>,
    mcp_authorize_bodies: Vec<Value>,
    mcp_authorize_decide_responses: Vec<(StatusCode, Value)>,
    unbind_entered: Option<tokio::sync::oneshot::Sender<()>>,
    unbind_release: Option<tokio::sync::oneshot::Receiver<()>>,
}

type Shared = Arc<Mutex<Mock>>;

fn ok(data: Value) -> Response {
    Json(json!({"code": 0, "message": "success", "data": data})).into_response()
}

fn handler_error(status: StatusCode, reason: &str, message: &str) -> Response {
    let body = json!({"code": status.as_u16(), "message": message, "reason": reason});
    (status, Json(body)).into_response()
}

fn plain_error(status: StatusCode, message: &str) -> Response {
    (
        status,
        Json(json!({"code": status.as_u16(), "message": message})),
    )
        .into_response()
}

fn middleware_unauthorized(code: &str, message: &str) -> Response {
    let body = json!({
        "code": code,
        "message": message,
        "error": {"type": code.to_ascii_lowercase(), "message": message, "code": code},
    });
    (StatusCode::UNAUTHORIZED, Json(body)).into_response()
}

fn record_agent(mock: &mut Mock, headers: &HeaderMap) {
    let agent = headers
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    mock.user_agents.push(agent);
}

fn issue_tokens(mock: &mut Mock, with_refresh: bool) -> Value {
    mock.generation += 1;
    let access = format!("at-{}", mock.generation);
    let refresh = format!("rt_{:04}", mock.generation);
    mock.access = Some(access.clone());
    mock.refresh = with_refresh.then(|| refresh.clone());
    let mut tokens = json!({
        "access_token": access,
        "expires_in": 3600,
        "token_type": "Bearer",
        "user": {"id": 42, "email": "user@example.com", "username": "lk", "role": "user"},
    });
    if with_refresh {
        tokens["refresh_token"] = json!(refresh);
    }
    tokens
}

/// 认证中间件：访问令牌必须是当前有效的那一把
fn check_auth(mock: &mut Mock, headers: &HeaderMap) -> Option<Response> {
    record_agent(mock, headers);
    let presented = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    if presented.is_some() && presented == mock.access.as_deref() {
        None
    } else {
        Some(middleware_unauthorized(
            "TOKEN_EXPIRED",
            "Token has expired",
        ))
    }
}

async fn public_settings() -> Response {
    ok(json!({
        "site_name": "luchikey",
        "login_agreement_enabled": true,
        "login_agreement_mode": "checkbox",
        "login_agreement_revision": "b7cd0958ac6ee4a7",
        "login_agreement_updated_at": "2026-03-31",
        "login_agreement_documents": [
            {"id": "terms", "title": "服务条款", "content_md": "欢迎使用 luchikey。"},
            {"id": "privacy", "title": "隐私政策", "content_md": "我们只收集必要的信息。"},
        ],
    }))
}

async fn captcha(State(mock): State<Shared>, headers: HeaderMap) -> Response {
    record_agent(&mut mock.lock().unwrap(), &headers);
    ok(json!({
        "captcha_id": "cap_1",
        "image_data_url": "data:image/png;base64,iVBORw0KGgo=",
        "expires_in": 300,
    }))
}

async fn login(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    record_agent(&mut mock, &headers);
    if body["captcha_id"] != "cap_1" || body["captcha_answer"] != "GOOD" {
        return plain_error(StatusCode::BAD_REQUEST, "Invalid or expired captcha");
    }
    match body["email"].as_str().unwrap_or_default() {
        "limited@example.com" => (
            StatusCode::TOO_MANY_REQUESTS,
            [("Retry-After", "120")],
            Json(json!({"error": "rate limit exceeded", "message": "Too many requests, please try again later"})),
        )
            .into_response(),
        "totp@example.com" => ok(json!({
            "requires_2fa": true,
            "temp_token": "tmp-1",
            "user_email_masked": "t***@example.com",
        })),
        _ if body["password"] != "pw" => handler_error(
            StatusCode::UNAUTHORIZED,
            "INVALID_CREDENTIALS",
            "invalid email or password",
        ),
        _ => {
            let with_refresh = mock.refresh_mode != RefreshMode::NoRefreshToken;
            ok(issue_tokens(&mut mock, with_refresh))
        }
    }
}

async fn login_2fa(State(mock): State<Shared>, Json(body): Json<Value>) -> Response {
    let mut mock = mock.lock().unwrap();
    if mock.two_factor_expired || body["temp_token"] != "tmp-1" {
        return plain_error(StatusCode::BAD_REQUEST, "Invalid or expired 2FA session");
    }
    if body["totp_code"] != "123456" {
        return handler_error(
            StatusCode::BAD_REQUEST,
            "TOTP_INVALID_CODE",
            "invalid totp code",
        );
    }
    ok(issue_tokens(&mut mock, true))
}

async fn refresh(State(shared): State<Shared>, Json(body): Json<Value>) -> Response {
    let delay = {
        let mut mock = shared.lock().unwrap();
        mock.refresh_calls += 1;
        mock.refresh_delay_ms
    };
    if delay > 0 {
        tokio::time::sleep(Duration::from_millis(delay)).await;
    }
    let mut mock = shared.lock().unwrap();
    match mock.refresh_mode {
        RefreshMode::Unavailable => {
            return plain_error(StatusCode::SERVICE_UNAVAILABLE, "service unavailable")
        }
        RefreshMode::Reused => {
            return handler_error(
                StatusCode::UNAUTHORIZED,
                "REFRESH_TOKEN_REUSED",
                "refresh token reused",
            )
        }
        RefreshMode::EdgeForbidden => {
            return (StatusCode::FORBIDDEN, "<html>403 Forbidden</html>").into_response()
        }
        RefreshMode::Rotate | RefreshMode::NoRefreshToken => {}
    }
    if body["refresh_token"].as_str() != mock.refresh.as_deref() {
        return handler_error(
            StatusCode::UNAUTHORIZED,
            "REFRESH_TOKEN_REUSED",
            "refresh token reused",
        );
    }
    let tokens = issue_tokens(&mut mock, true);
    ok(json!({
        "access_token": tokens["access_token"],
        "refresh_token": tokens["refresh_token"],
        "expires_in": 3600,
        "token_type": "Bearer",
    }))
}

async fn logout(State(mock): State<Shared>, Json(body): Json<Value>) -> Response {
    let mut mock = mock.lock().unwrap();
    if mock.logout_fails {
        return plain_error(StatusCode::BAD_GATEWAY, "bad gateway");
    }
    let token = body["refresh_token"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    if mock.refresh.as_deref() == Some(token.as_str()) {
        mock.refresh = None;
    }
    mock.logout_tokens.push(token);
    ok(json!({"message": "Logged out successfully"}))
}

async fn stats(State(mock): State<Shared>, headers: HeaderMap) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    ok(json!({
        "balance": 12.5,
        "available_balance": 10.25,
        "active_temporary_balance": 1.0,
        "temporary_balance_expires_at": "2026-12-01T00:00:00Z",
        "total_api_keys": 3,
        "active_api_keys": 2,
        "today_requests": 17,
        "today_actual_cost": 0.42,
        "total_actual_cost": 9.9,
        "field_added_by_a_later_gateway": {"x": 1},
    }))
}

/// 按天的花费：和网关一样，没有用量的日子不给；有一行缺字段、多一个以后才有的字段
async fn trend(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    mock.trend_queries.push(query);
    ok(json!({
        "trend": [
            {"date": "2026-11-18", "requests": 5, "input_tokens": 10, "cost": 0.5, "actual_cost": 0.4},
            {"date": "2026-11-21", "requests": 2, "actual_cost": 1.25, "field_added_by_a_later_gateway": 1},
            {"date": "2026-11-24"},
        ],
        "start_date": "2026-11-17",
        "end_date": "2026-11-24",
        "granularity": "day",
    }))
}

/// 白名单接口（签到、订单、改 Key）共用：记下请求，回一份照线上格式的 `data`
fn console_call(
    mock: &Shared,
    headers: &HeaderMap,
    route: String,
    query: HashMap<String, String>,
    body: Value,
    data: Value,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, headers) {
        return denied;
    }
    mock.console_calls.push((route, query, body));
    ok(data)
}

fn checkin_data() -> Value {
    json!({
        "current_date": "2026-11-24",
        "wheel": [{"reward": 0.1, "weight": 50}, {"reward": 1.0, "weight": 5}],
        "today": null,
        "total_days": 3,
        "next_milestone_days": 7,
        "week_records": [],
        "temporary_expires_at": "2026-11-30T16:00:00Z",
    })
}

async fn checkin_status(State(mock): State<Shared>, headers: HeaderMap) -> Response {
    mock.lock().unwrap().checkin_device_ids.push(
        headers
            .get("x-checkin-device-id")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string),
    );
    console_call(
        &mock,
        &headers,
        "GET /user/check-in".into(),
        HashMap::new(),
        Value::Null,
        checkin_data(),
    )
}

/// 签到是不带请求体的 POST（网关只在 POST 上转轮盘）
async fn checkin_do(State(mock): State<Shared>, headers: HeaderMap) -> Response {
    mock.lock().unwrap().checkin_device_ids.push(
        headers
            .get("x-checkin-device-id")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string),
    );
    console_call(
        &mock,
        &headers,
        "POST /user/check-in".into(),
        HashMap::new(),
        Value::Null,
        checkin_data(),
    )
}

async fn create_order(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let data = json!({
        "order_id": 1001,
        "out_trade_no": "LK20261124ABC",
        "amount": 7.0,
        "pay_amount": 50.0,
        "status": "PENDING",
        "payment_type": body["payment_type"],
        "qr_code": "https://qr.alipay.com/bax00000",
        "expires_at": "2026-11-24T12:30:00Z",
    });
    console_call(
        &mock,
        &headers,
        "POST /payment/orders".into(),
        HashMap::new(),
        body,
        data,
    )
}

async fn get_order(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Response {
    let data = json!({"id": id, "out_trade_no": "LK20261124ABC", "status": "COMPLETED"});
    console_call(
        &mock,
        &headers,
        format!("GET /payment/orders/{id}"),
        HashMap::new(),
        Value::Null,
        data,
    )
}

async fn my_orders(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let data = json!({"items": [], "total": 0, "page": 2, "page_size": 20, "pages": 0});
    console_call(
        &mock,
        &headers,
        "GET /payment/orders/my".into(),
        query,
        Value::Null,
        data,
    )
}

/// 用量这一组（明细、统计、分布、错误请求、单把 Key 的按天用量）：记下请求，回一份照线上格式的 `data`
async fn usage_call(
    State(mock): State<Shared>,
    headers: HeaderMap,
    uri: axum::http::Uri,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let path = uri.path().trim_start_matches("/api/v1").to_string();
    let data = if path == "/usage" || path == "/usage/errors" {
        json!({"items": [], "total": 0, "page": 1, "page_size": 50, "pages": 1})
    } else {
        json!({"path": path})
    };
    console_call(
        &mock,
        &headers,
        format!("GET {path}"),
        query,
        Value::Null,
        data,
    )
}

/// 第 3 批的接口（公告、工单、Key 风险、邀请返利、兑换记录）：记下方法、路径、查询和请求体
async fn support_call(
    State(mock): State<Shared>,
    headers: HeaderMap,
    method: axum::http::Method,
    uri: axum::http::Uri,
    Query(query): Query<HashMap<String, String>>,
    body: axum::body::Bytes,
) -> Response {
    let path = uri.path().trim_start_matches("/api/v1").to_string();
    let body = if body.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&body).unwrap_or(Value::Null)
    };
    let listing = method == axum::http::Method::GET
        && (path == "/support-tickets" || path == "/redeem/history");
    let data = if listing {
        json!({"items": [], "total": 0, "page": 1, "page_size": 20, "pages": 1})
    } else {
        json!({"path": path})
    };
    console_call(
        &mock,
        &headers,
        format!("{method} {path}"),
        query,
        body,
        data,
    )
}

/// 不用登录的接口（注册的验证码、忘记密码、检查邀请码 / 优惠码）：记下来，回成功
async fn public_call(
    State(mock): State<Shared>,
    method: axum::http::Method,
    uri: axum::http::Uri,
    body: axum::body::Bytes,
) -> Response {
    let path = uri.path().trim_start_matches("/api/v1").to_string();
    let body = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let mut mock = mock.lock().unwrap();
    mock.console_calls
        .push((format!("{method} {path}"), HashMap::new(), body));
    ok(json!({"message": "ok"}))
}

/// 第 4 批里有类型的命令：改密码（当前密码要是 "pw"）、退出所有设备、换邮箱、删通行密钥、
/// 注册（taken@ 已被占用）、重设密码（令牌要是 64 个 a）
async fn security_call(
    State(mock): State<Shared>,
    headers: HeaderMap,
    method: axum::http::Method,
    uri: axum::http::Uri,
    body: axum::body::Bytes,
) -> Response {
    let path = uri.path().trim_start_matches("/api/v1").to_string();
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let route = format!("{method} {path}");
    if route == "POST /auth/reset-password" {
        let mut mock = mock.lock().unwrap();
        mock.console_calls
            .push((route, HashMap::new(), body.clone()));
        return if body["token"] == json!("a".repeat(64)) {
            ok(json!({"message": "Password reset successfully"}))
        } else {
            handler_error(
                StatusCode::BAD_REQUEST,
                "INVALID_RESET_TOKEN",
                "invalid or expired reset token",
            )
        };
    }
    if route == "POST /auth/register" {
        let mut mock = mock.lock().unwrap();
        mock.console_calls
            .push((route, HashMap::new(), body.clone()));
        if body["email"] == "taken@example.com" {
            return handler_error(StatusCode::CONFLICT, "EMAIL_EXISTS", "email already exists");
        }
        let mut tokens = issue_tokens(&mut mock, true);
        if let Some(email) = body["email"]
            .as_str()
            .map(str::trim)
            .filter(|e| !e.is_empty())
        {
            tokens["user"]["email"] = json!(email);
        }
        return ok(tokens);
    }
    if route == "PUT /user/password" && body["old_password"] != "pw" {
        let mut mock = mock.lock().unwrap();
        if let Some(denied) = check_auth(&mut mock, &headers) {
            return denied;
        }
        return handler_error(
            StatusCode::BAD_REQUEST,
            "PASSWORD_INCORRECT",
            "current password is incorrect",
        );
    }
    if route == "DELETE /user/account-bindings/last_only" {
        let mut mock = mock.lock().unwrap();
        if let Some(denied) = check_auth(&mut mock, &headers) {
            return denied;
        }
        return handler_error(
            StatusCode::BAD_REQUEST,
            "IDENTITY_UNBIND_LAST_METHOD",
            "cannot unbind the only sign-in method",
        );
    }
    if route.starts_with("DELETE /user/account-bindings/") {
        let (entered, release) = {
            let mut mock = mock.lock().unwrap();
            if let Some(denied) = check_auth(&mut mock, &headers) {
                return denied;
            }
            mock.console_calls.push((route, HashMap::new(), body));
            (mock.unbind_entered.take(), mock.unbind_release.take())
        };
        if let Some(tx) = entered {
            let _ = tx.send(());
        }
        if let Some(rx) = release {
            let _ = rx.await;
        }
        return ok(json!({"message": "ok"}));
    }
    console_call(
        &mock,
        &headers,
        route,
        HashMap::new(),
        body,
        json!({"message": "ok"}),
    )
}

async fn keys_update(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(body): Json<Value>,
) -> Response {
    let data = json!({"id": id, "name": "key", "status": body["status"]});
    console_call(
        &mock,
        &headers,
        format!("PUT /keys/{id}"),
        HashMap::new(),
        body,
        data,
    )
}

async fn keys_list(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    let page: usize = query["page"].parse().unwrap();
    let size: usize = query["page_size"].parse().unwrap();
    let total = mock.key_count;
    let start = ((page - 1) * size).min(total);
    let end = (start + size).min(total);
    let items: Vec<Value> = (start..end)
        .map(|i| {
            json!({
                "id": i + 1,
                "key": format!("sk-test-{i:04}"),
                "name": format!("key {i}"),
                "group_id": 3,
                "status": "active",
                "group": {"id": 3, "name": "Claude", "platform": "anthropic", "rate_multiplier": 1.0},
            })
        })
        .collect();
    ok(
        json!({"items": items, "total": total, "page": page, "page_size": size, "pages": total.div_ceil(size)}),
    )
}

async fn keys_create(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    let idempotency_key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    mock.idempotency_keys.push(idempotency_key);
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    mock.created.push(body.clone());
    ok(
        json!({"id": 99, "key": "sk-new", "name": body["name"], "group_id": body["group_id"], "status": "active"}),
    )
}

async fn keys_delete(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    mock.deleted.push(id);
    ok(json!({"message": "API key deleted successfully"}))
}

async fn groups(State(mock): State<Shared>, headers: HeaderMap) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    ok(json!([
        {"id": 3, "name": "Claude", "platform": "anthropic", "rate_multiplier": 1.0},
        {"id": 5, "name": "Codex", "platform": "openai", "rate_multiplier": 0.5, "allow_messages_dispatch": true},
    ]))
}

async fn keys_usage(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    let stats: serde_json::Map<String, Value> = body["api_key_ids"]
        .as_array()
        .unwrap()
        .iter()
        .map(|id| {
            let id = id.as_i64().unwrap();
            let usage = json!({"api_key_id": id, "today_actual_cost": id as f64 / 10.0, "total_actual_cost": 1.0});
            (id.to_string(), usage)
        })
        .collect();
    ok(json!({ "stats": stats }))
}

async fn redeem(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    match body["code"].as_str() {
        Some("GOOD-CODE") => ok(json!({
            "id": 1, "code": "GOOD-CODE", "type": "balance", "value": 20.0,
            "status": "used", "validity_days": 0, "group_id": null,
        })),
        Some("USED") => handler_error(
            StatusCode::CONFLICT,
            "REDEEM_CODE_USED",
            "redeem code already used",
        ),
        _ => handler_error(
            StatusCode::NOT_FOUND,
            "REDEEM_CODE_NOT_FOUND",
            "redeem code not found",
        ),
    }
}

async fn shop_bridge_claim_guest(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    assert!(
        headers.get("idempotency-key").is_none(),
        "shopBridge.claimGuestOrder must not send Idempotency-Key"
    );
    mock.console_calls.push((
        "POST /shop-bridge/orders/claim-guest".into(),
        HashMap::new(),
        body.clone(),
    ));
    if body["guest_password"] != "guest-pw-ok" {
        return handler_error(
            StatusCode::BAD_REQUEST,
            "GUEST_ORDER_CLAIM_FAILED",
            "订单号、下单邮箱或查单密码不正确，或该订单暂不符合认领条件",
        );
    }
    ok(json!({
        "order_no": body["order_no"],
        "claimed": true,
    }))
}

async fn studio_handoff(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    mock.studio_targets
        .push(body["target"].as_str().unwrap_or_default().to_string());
    if !mock.studio_handoff_responses.is_empty() {
        let (status, payload) = mock.studio_handoff_responses.remove(0);
        if status.is_success() {
            return ok(payload);
        }
        return (status, Json(payload)).into_response();
    }
    ok(json!({"code": "handoff_abc0123456789xyz", "expires_in": 45}))
}

async fn mcp_config(State(mock): State<Shared>, headers: HeaderMap) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    let origin = mock.origin.clone();
    drop(mock);
    ok(json!({ "resource": format!("{origin}/api/v1/mcp") }))
}

async fn mcp_grants(State(mock): State<Shared>, headers: HeaderMap) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    let items = mock.mcp_grants.clone();
    mock.console_calls
        .push(("GET /user/mcp/grants".into(), HashMap::new(), Value::Null));
    ok(Value::Array(items))
}

async fn mcp_revoke_grant(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Path(grant): Path<String>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    mock.mcp_revoked_grants.push(grant.clone());
    mock.console_calls.push((
        format!("DELETE /user/mcp/grants/{grant}"),
        HashMap::new(),
        Value::Null,
    ));
    ok(json!({ "revoked": true }))
}

async fn mcp_authorize_preview(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    ok(json!({
        "client_id": query.get("client_id").cloned().unwrap_or_default(),
        "client_name": "Claude Code",
        "redirect_uri": query.get("redirect_uri").cloned().unwrap_or_default(),
        "resource": query.get("resource").cloned().unwrap_or_default(),
        "scope": "mcp",
    }))
}

async fn mcp_authorize_decide(
    State(mock): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut mock = mock.lock().unwrap();
    if let Some(denied) = check_auth(&mut mock, &headers) {
        return denied;
    }
    if !mock.mcp_authorize_decide_responses.is_empty() {
        let (status, err_body) = mock.mcp_authorize_decide_responses.remove(0);
        return (status, Json(err_body)).into_response();
    }
    mock.mcp_authorize_bodies.push(body.clone());
    let auth = &body["authorization"];
    let redirect_uri = auth["redirect_uri"].as_str().unwrap_or_default();
    let state = auth["state"].as_str().unwrap_or_default();
    let approved = body["approved"].as_bool().unwrap_or(false);
    let mut parsed = url::Url::parse(redirect_uri).unwrap();
    if approved {
        let code = format!("mcp_code_{}", "a".repeat(43));
        parsed
            .query_pairs_mut()
            .append_pair("code", &code)
            .append_pair("state", state);
        let client_id = auth["client_id"].as_str().unwrap_or_default().to_string();
        // 每轮授权生成唯一 43 位 token，模拟真实网关签发新 grant，便于验证 before_ids 精准识别孤儿授权
        let grant_id = format!("grant_{:03}_{}", mock.mcp_grants.len() + 1, "g".repeat(33));
        mock.mcp_grants.push(json!({
            "id": grant_id,
            "client_id": client_id,
            "client_name": "Claude Code",
            "scope": "user",
            "read_only": body["read_only"].as_bool().unwrap_or(true),
            "created_at": chrono::Utc::now().to_rfc3339(),
            "expires_at": (chrono::Utc::now() + chrono::Duration::days(30)).to_rfc3339(),
            "revoked_at": null,
            "invalidated": false,
        }));
    } else {
        parsed
            .query_pairs_mut()
            .append_pair("error", "access_denied")
            .append_pair("state", state);
    }
    ok(json!({ "redirect_url": parsed.to_string() }))
}

struct Gateway {
    origin: String,
    mock: Shared,
}

impl Gateway {
    fn with<R>(&self, f: impl FnOnce(&mut Mock) -> R) -> R {
        f(&mut self.mock.lock().unwrap())
    }
}

async fn start_gateway() -> Gateway {
    let mock = Shared::default();
    let app = Router::new()
        .route("/api/v1/settings/public", get(public_settings))
        .route("/api/v1/auth/login-captcha", get(captcha))
        .route("/api/v1/auth/login", post(login))
        .route("/api/v1/auth/login/2fa", post(login_2fa))
        .route("/api/v1/auth/refresh", post(refresh))
        .route("/api/v1/auth/logout", post(logout))
        .route("/api/v1/usage/dashboard/stats", get(stats))
        .route("/api/v1/usage/dashboard/trend", get(trend))
        .route("/api/v1/usage/dashboard/api-keys-usage", post(keys_usage))
        .route("/api/v1/usage", get(usage_call))
        .route("/api/v1/usage/stats", get(usage_call))
        .route("/api/v1/usage/dashboard/snapshot-v2", get(usage_call))
        .route("/api/v1/usage/errors", get(usage_call))
        .route("/api/v1/usage/errors/:id", get(usage_call))
        .route("/api/v1/user/api-keys/:id/usage/daily", get(usage_call))
        .route("/api/v1/announcements", get(support_call))
        .route("/api/v1/announcements/:id/read", post(support_call))
        .route(
            "/api/v1/support-tickets",
            get(support_call).post(support_call),
        )
        .route("/api/v1/support-tickets/summary", get(support_call))
        .route("/api/v1/support-tickets/:id", get(support_call))
        .route("/api/v1/support-tickets/:id/messages", post(support_call))
        .route("/api/v1/support-tickets/:id/close", post(support_call))
        .route("/api/v1/support-tickets/:id/reopen", post(support_call))
        .route("/api/v1/user/key-risks", get(support_call))
        .route("/api/v1/user/key-risks/:id/acknowledge", post(support_call))
        .route("/api/v1/user/aff", get(support_call))
        .route("/api/v1/user/aff/transfer", post(support_call))
        .route("/api/v1/redeem/history", get(support_call))
        // 第 4 批：账号与安全
        .route("/api/v1/user/profile", get(support_call))
        .route("/api/v1/user", put(support_call))
        .route("/api/v1/user/notify-email/send-code", post(support_call))
        .route("/api/v1/user/notify-email/verify", post(support_call))
        .route("/api/v1/user/notify-email/toggle", put(support_call))
        .route("/api/v1/user/notify-email", delete(support_call))
        .route("/api/v1/user/totp/status", get(support_call))
        .route("/api/v1/user/totp/verification-method", get(support_call))
        .route("/api/v1/user/totp/send-code", post(support_call))
        .route("/api/v1/user/totp/setup", post(support_call))
        .route("/api/v1/user/totp/enable", post(support_call))
        .route("/api/v1/user/totp/disable", post(support_call))
        .route(
            "/api/v1/user/totp/recovery-codes/regenerate",
            post(support_call),
        )
        .route("/api/v1/user/passkeys", get(support_call))
        .route(
            "/api/v1/user/passkeys/:id",
            patch(support_call).delete(security_call),
        )
        .route(
            "/api/v1/user/account-bindings/email/send-code",
            post(support_call),
        )
        .route("/api/v1/user/account-bindings/email", post(security_call))
        .route(
            "/api/v1/user/account-bindings/:provider",
            delete(security_call),
        )
        .route("/api/v1/user/password", put(security_call))
        .route("/api/v1/auth/revoke-all-sessions", post(security_call))
        .route("/api/v1/auth/register", post(security_call))
        .route("/api/v1/auth/reset-password", post(security_call))
        .route("/api/v1/auth/send-verify-code", post(public_call))
        .route("/api/v1/auth/forgot-password", post(public_call))
        .route("/api/v1/auth/validate-invitation-code", post(public_call))
        .route("/api/v1/auth/validate-promo-code", post(public_call))
        // 安全记录、QQ 群账号绑定
        .route("/api/v1/user/security/summary", get(support_call))
        .route("/api/v1/user/security/events", get(support_call))
        .route("/api/v1/user/security/events/:id", get(support_call))
        .route("/api/v1/user/qqbot/binding", get(support_call))
        .route("/api/v1/user/qqbot/binding-code", post(support_call))
        .route("/api/v1/user/qqbot/binding-confirm", post(support_call))
        // 第 5 批：价格、状态、订阅、MCP、平台额度、Key 并发、Studio
        .route("/api/v1/model-pricing", get(support_call))
        .route("/api/v1/model-plaza", get(public_call))
        .route("/api/v1/groups/rates", get(support_call))
        .route("/api/v1/channel-monitor-v2/matrix", get(support_call))
        .route("/api/v1/channel-monitor-v2/snapshot", get(support_call))
        .route("/api/v1/channel-monitor-v3/status", get(support_call))
        .route("/api/v1/channel-monitor-v3/incidents", get(support_call))
        .route("/api/v1/channel-monitors", get(support_call))
        .route("/api/v1/channel-monitors/:id/status", get(support_call))
        .route("/api/v1/pelican-showcase", get(support_call))
        .route("/api/v1/subscriptions", get(support_call))
        .route("/api/v1/user/platform-quotas", get(support_call))
        .route("/api/v1/keys/concurrency", get(support_call))
        .route("/api/v1/auth/studio-handoff", post(studio_handoff))
        .route("/api/v1/user/mcp/config", get(mcp_config))
        .route("/api/v1/user/mcp/grants", get(mcp_grants))
        .route("/api/v1/user/mcp/grants/:grant", delete(mcp_revoke_grant))
        .route(
            "/api/v1/user/mcp/authorize",
            get(mcp_authorize_preview).post(mcp_authorize_decide),
        )
        .route("/api/v1/keys", get(keys_list).post(keys_create))
        .route("/api/v1/keys/:id", delete(keys_delete).put(keys_update))
        .route(
            "/api/v1/user/check-in",
            get(checkin_status).post(checkin_do),
        )
        .route("/api/v1/payment/orders", post(create_order))
        .route("/api/v1/payment/orders/my", get(my_orders))
        .route("/api/v1/payment/orders/:id", get(get_order))
        .route("/api/v1/groups/available", get(groups))
        .route("/api/v1/redeem", post(redeem))
        .route(
            "/api/v1/shop-bridge/orders/claim-guest",
            post(shop_bridge_claim_guest),
        )
        .with_state(mock.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    mock.lock().unwrap().origin = origin.clone();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    Gateway { origin, mock }
}

struct Harness {
    gateway: Gateway,
    dir: TempDir,
    secrets: MemoryStore,
    account: RelayAccount,
}

impl Harness {
    async fn new() -> Self {
        let gateway = start_gateway().await;
        let dir = tempfile::tempdir().unwrap();
        let secrets = MemoryStore::default();
        let account = account_for(&gateway, &dir, &secrets);
        Self {
            gateway,
            dir,
            secrets,
            account,
        }
    }

    /// 同一个数据目录和凭据库上的新实例（模拟重启应用）
    fn restarted(&self) -> RelayAccount {
        account_for(&self.gateway, &self.dir, &self.secrets)
    }

    fn index_path(&self) -> std::path::PathBuf {
        self.dir.path().join("relay-account.json")
    }

    async fn sign_in(&self) {
        let outcome = self.account.login(good_login()).await.unwrap();
        assert!(matches!(outcome, LoginOutcome::SignedIn { .. }));
    }
}

fn account_for(gateway: &Gateway, dir: &TempDir, secrets: &MemoryStore) -> RelayAccount {
    let client = GatewayClient::new(&gateway.origin).unwrap();
    let host = client.host().to_string();
    let store = SessionStore::new(
        Some(dir.path().join("relay-account.json")),
        Some(Box::new(secrets.clone())),
        host,
    );
    RelayAccount::new(client, store)
}

fn login_input(email: &str, password: &str, answer: &str) -> LoginInput {
    LoginInput {
        email: email.into(),
        password: password.into(),
        captcha_id: "cap_1".into(),
        captcha_answer: answer.into(),
    }
}

fn good_login() -> LoginInput {
    login_input("user@example.com", "pw", "GOOD")
}

#[tokio::test]
async fn login_remembers_the_account_without_writing_tokens_to_disk() {
    let h = Harness::new().await;
    assert!(!h.account.status().await.signed_in);

    let captcha = h.account.captcha().await.unwrap();
    assert_eq!(captcha.captcha_id, "cap_1");

    let LoginOutcome::SignedIn { account } = h.account.login(good_login()).await.unwrap() else {
        panic!("expected a signed-in outcome");
    };
    assert!(account.signed_in && account.remembered);
    assert_eq!(account.user.unwrap().email, "user@example.com");
    assert_eq!(h.secrets.value().as_deref(), Some("rt_0001"));

    let index = std::fs::read_to_string(h.index_path()).unwrap();
    assert!(index.contains("user@example.com"));
    assert!(!index.contains("rt_") && !index.contains("at-"), "{index}");

    let stats = h.account.dashboard().await.unwrap();
    assert_eq!(stats.available_balance, 10.25);
    assert_eq!(stats.today_requests, 17);

    let agents = h.gateway.with(|m| m.user_agents.clone());
    assert!(!agents.is_empty());
    assert!(agents.iter().all(|ua| ua == USER_AGENT), "{agents:?}");
}

async fn login_error(account: &RelayAccount, input: LoginInput) -> super::RelayError {
    account.login(input).await.unwrap_err()
}

#[tokio::test]
async fn the_login_agreement_comes_from_public_settings() {
    let h = Harness::new().await;
    let agreement = h.account.login_agreement().await.unwrap();
    assert!(agreement.enabled);
    assert_eq!(agreement.revision, "b7cd0958ac6ee4a7");
    let titles: Vec<&str> = agreement
        .documents
        .iter()
        .map(|d| d.title.as_str())
        .collect();
    assert_eq!(titles, vec!["服务条款", "隐私政策"]);
}

#[tokio::test]
async fn login_errors_are_reported_by_kind() {
    let h = Harness::new().await;

    let wrong_captcha = login_error(&h.account, login_input("user@example.com", "pw", "BAD")).await;
    assert_eq!(wrong_captcha.kind, RelayErrorKind::CaptchaInvalid);

    let wrong_password =
        login_error(&h.account, login_input("user@example.com", "nope", "GOOD")).await;
    assert_eq!(wrong_password.kind, RelayErrorKind::InvalidCredentials);
    assert_eq!(
        wrong_password.reason.as_deref(),
        Some("INVALID_CREDENTIALS")
    );

    let limited = login_error(&h.account, login_input("limited@example.com", "pw", "GOOD")).await;
    assert_eq!(limited.kind, RelayErrorKind::RateLimited);
    assert_eq!(limited.retry_after, Some(120));

    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.secrets.value(), None);
}

#[tokio::test]
async fn two_factor_codes_can_be_retried_until_right() {
    let h = Harness::new().await;
    let outcome = h
        .account
        .login(login_input("totp@example.com", "pw", "GOOD"))
        .await
        .unwrap();
    assert_eq!(
        outcome,
        LoginOutcome::TwoFactorRequired {
            email_masked: "t***@example.com".into()
        }
    );
    let status = h.account.status().await;
    assert!(status.two_factor_pending && !status.signed_in);

    let wrong = h.account.login_two_factor("000000").await.unwrap_err();
    assert_eq!(wrong.kind, RelayErrorKind::TwoFactorInvalid);
    assert!(h.account.status().await.two_factor_pending);

    let LoginOutcome::SignedIn { account } = h.account.login_two_factor("123 456").await.unwrap()
    else {
        panic!("expected a signed-in outcome");
    };
    assert!(account.signed_in && !account.two_factor_pending);
}

#[tokio::test]
async fn an_expired_two_factor_step_needs_the_password_again() {
    let h = Harness::new().await;
    h.account
        .login(login_input("totp@example.com", "pw", "GOOD"))
        .await
        .unwrap();
    h.gateway.with(|m| m.two_factor_expired = true);

    let expired = h.account.login_two_factor("123456").await.unwrap_err();
    assert_eq!(expired.kind, RelayErrorKind::TwoFactorExpired);
    assert!(!h.account.status().await.two_factor_pending);

    let again = h.account.login_two_factor("123456").await.unwrap_err();
    assert_eq!(again.kind, RelayErrorKind::TwoFactorExpired);
    assert_eq!(again.status, None, "no request without a pending sign-in");
}

#[tokio::test]
async fn concurrent_requests_share_one_refresh() {
    let h = Harness::new().await;
    h.sign_in().await;
    h.gateway.with(|m| m.refresh_delay_ms = 150);
    h.account.expire_access_token_for_test().await;

    let (a, b, c, d, e) = tokio::join!(
        h.account.dashboard(),
        h.account.dashboard(),
        h.account.dashboard(),
        h.account.dashboard(),
        h.account.dashboard(),
    );
    for result in [a, b, c, d, e] {
        assert_eq!(result.unwrap().available_balance, 10.25);
    }
    assert_eq!(h.gateway.with(|m| m.refresh_calls), 1);
    assert_eq!(h.secrets.value().as_deref(), Some("rt_0002"));
}

#[tokio::test]
async fn a_rejected_access_token_is_refreshed_once_and_retried() {
    let h = Harness::new().await;
    h.sign_in().await;
    // 网关那边访问令牌失效了（比如到期），刷新令牌还有效
    h.gateway.with(|m| m.access = None);

    assert!(h.account.dashboard().await.is_ok());
    assert_eq!(h.gateway.with(|m| m.refresh_calls), 1);
}

#[tokio::test]
async fn a_reused_refresh_token_signs_out() {
    let h = Harness::new().await;
    h.sign_in().await;
    h.gateway.with(|m| m.refresh_mode = RefreshMode::Reused);
    h.account.expire_access_token_for_test().await;

    let error = h.account.dashboard().await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::SessionExpired);
    assert_eq!(error.reason.as_deref(), Some("REFRESH_TOKEN_REUSED"));
    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.secrets.value(), None);
    assert!(!h.index_path().exists());
}

#[tokio::test]
async fn a_gateway_outage_keeps_the_session() {
    let h = Harness::new().await;
    h.sign_in().await;
    h.gateway
        .with(|m| m.refresh_mode = RefreshMode::Unavailable);
    h.account.expire_access_token_for_test().await;

    let error = h.account.dashboard().await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::Server);
    assert!(h.account.status().await.signed_in);
    assert_eq!(h.secrets.value().as_deref(), Some("rt_0001"));

    // 网关恢复后照常续期
    h.gateway.with(|m| m.refresh_mode = RefreshMode::Rotate);
    h.account.forget_refresh_failure_for_test().await;
    assert!(h.account.dashboard().await.is_ok());
}

#[tokio::test]
async fn waiting_requests_share_a_failed_refresh() {
    let h = Harness::new().await;
    h.sign_in().await;
    h.gateway.with(|m| {
        m.refresh_mode = RefreshMode::Unavailable;
        m.refresh_delay_ms = 150;
    });
    h.account.expire_access_token_for_test().await;

    let (a, b, c, d) = tokio::join!(
        h.account.dashboard(),
        h.account.dashboard(),
        h.account.dashboard(),
        h.account.dashboard(),
    );
    for result in [a, b, c, d] {
        assert_eq!(result.unwrap_err().kind, RelayErrorKind::Server);
    }
    assert_eq!(
        h.gateway.with(|m| m.refresh_calls),
        1,
        "the queued requests reuse the failure instead of refreshing one by one"
    );
    assert!(h.account.status().await.signed_in);
}

#[tokio::test]
async fn a_restart_restores_the_remembered_sign_in() {
    let h = Harness::new().await;
    h.sign_in().await;

    let restarted = h.restarted();
    let status = restarted.status().await;
    assert!(status.signed_in && status.remembered);
    assert_eq!(status.user.unwrap().email, "user@example.com");
    assert_eq!(h.gateway.with(|m| m.refresh_calls), 0, "status is offline");

    assert!(restarted.dashboard().await.is_ok());
    assert_eq!(h.gateway.with(|m| m.refresh_calls), 1);
    assert_eq!(h.secrets.value().as_deref(), Some("rt_0002"));
}

#[tokio::test]
async fn without_a_credential_store_the_session_lives_in_memory_only() {
    let h = Harness::new().await;
    h.secrets.fail_writes(true);
    let LoginOutcome::SignedIn { account } = h.account.login(good_login()).await.unwrap() else {
        panic!("expected a signed-in outcome");
    };
    assert!(account.signed_in && !account.remembered);
    assert!(!h.index_path().exists());
    assert!(h.account.dashboard().await.is_ok());

    assert!(!h.restarted().status().await.signed_in);
}

#[tokio::test]
async fn a_failed_save_after_rotation_forgets_the_stale_token() {
    let h = Harness::new().await;
    h.sign_in().await;
    h.secrets.fail_writes(true);
    h.account.expire_access_token_for_test().await;

    assert!(h.account.dashboard().await.is_ok());
    let status = h.account.status().await;
    assert!(status.signed_in && !status.remembered);
    assert_eq!(
        h.secrets.value(),
        None,
        "the used refresh token is not kept"
    );
    assert!(!h.index_path().exists());
}

#[tokio::test]
async fn logout_clears_everything_and_revokes_the_gateway_session() {
    let h = Harness::new().await;
    h.sign_in().await;

    let outcome = h.account.logout().await;
    assert!(outcome.server_signed_out);
    assert_eq!(h.gateway.with(|m| m.logout_tokens.clone()), vec!["rt_0001"]);
    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.secrets.value(), None);
    assert!(!h.index_path().exists());

    let error = h.account.dashboard().await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::NotSignedIn);
}

#[tokio::test]
async fn logout_clears_locally_even_when_the_gateway_fails() {
    let h = Harness::new().await;
    h.sign_in().await;
    h.gateway.with(|m| m.logout_fails = true);

    assert!(!h.account.logout().await.server_signed_out);
    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.secrets.value(), None);
}

#[tokio::test]
async fn a_session_without_refresh_token_ends_with_its_access_token() {
    let h = Harness::new().await;
    h.gateway
        .with(|m| m.refresh_mode = RefreshMode::NoRefreshToken);
    let LoginOutcome::SignedIn { account } = h.account.login(good_login()).await.unwrap() else {
        panic!("expected a signed-in outcome");
    };
    assert!(!account.remembered);
    assert!(h.account.dashboard().await.is_ok());

    h.gateway.with(|m| m.access = None);
    let error = h.account.dashboard().await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::SessionExpired);
    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.gateway.with(|m| m.refresh_calls), 0);
}

#[tokio::test]
async fn requests_need_a_sign_in() {
    let h = Harness::new().await;
    let error = h.account.keys().await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::NotSignedIn);
    assert!(h.gateway.with(|m| m.user_agents.is_empty()));
}

#[tokio::test]
async fn a_remembered_sign_in_for_another_host_is_ignored() {
    let h = Harness::new().await;
    std::fs::write(
        h.index_path(),
        json!({"version": 1, "host": "other.example", "user": {"id": 1, "email": "x@y.z", "username": ""}, "signedInAt": "2026-11-23T00:00:00Z"})
            .to_string(),
    )
    .unwrap();
    h.secrets.set_value(Some("rt_9999"));

    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.secrets.value(), None);
    assert!(!h.index_path().exists());
}

#[tokio::test]
async fn keys_are_fetched_across_pages() {
    let h = Harness::new().await;
    h.sign_in().await;
    h.gateway.with(|m| m.key_count = 150);

    let keys = h.account.keys().await.unwrap();
    assert_eq!(keys.len(), 150);
    assert_eq!(keys.first().unwrap().id, 1);
    assert_eq!(keys.last().unwrap().id, 150);
    assert_eq!(keys[0].group.as_ref().unwrap().platform, "anthropic");
}

#[tokio::test]
async fn creating_a_key_sends_one_idempotency_key_even_when_retried() {
    let h = Harness::new().await;
    h.sign_in().await;
    // 第一次被 401 拒（访问令牌在网关那边失效），刷新后用同一个幂等键重试
    h.gateway.with(|m| m.access = None);

    let input = CreateKeyInput {
        name: " Codex ".into(),
        group_id: Some(5),
        group_ids: None,
        quota: None,
        expires_in_days: None,
        request_id: None,
        openai_default_service_tier: None,
        openai_default_fast_mode: None,
        custom_key: None,
        ..CreateKeyInput::default()
    };
    let key = h.account.create_key(&input).await.unwrap();
    assert_eq!(key.id, 99);

    let (keys, created) = h
        .gateway
        .with(|m| (m.idempotency_keys.clone(), m.created.clone()));
    assert_eq!(keys.len(), 2);
    assert_eq!(keys[0], keys[1]);
    assert_eq!(keys[0].len(), 36, "a UUID");
    assert_eq!(created, vec![json!({"name": "Codex", "group_id": 5})]);
}

#[tokio::test]
async fn a_retried_form_reuses_its_idempotency_key() {
    let h = Harness::new().await;
    h.sign_in().await;
    let input = CreateKeyInput {
        name: "k".into(),
        group_id: Some(3),
        group_ids: None,
        quota: None,
        expires_in_days: None,
        request_id: Some("0f8fad5b-d9cb-469f-a165-70867728950e".into()),
        openai_default_service_tier: None,
        openai_default_fast_mode: None,
        custom_key: None,
        ..CreateKeyInput::default()
    };
    h.account.create_key(&input).await.unwrap();
    h.account.create_key(&input).await.unwrap();
    let keys = h.gateway.with(|m| m.idempotency_keys.clone());
    assert_eq!(
        keys,
        vec!["0f8fad5b-d9cb-469f-a165-70867728950e".to_string(); 2]
    );
}

#[tokio::test]
async fn a_bare_403_from_refresh_keeps_the_session() {
    let h = Harness::new().await;
    h.sign_in().await;
    h.gateway
        .with(|m| m.refresh_mode = RefreshMode::EdgeForbidden);
    h.account.expire_access_token_for_test().await;

    let error = h.account.dashboard().await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::Forbidden);
    assert!(h.account.status().await.signed_in);
    assert_eq!(h.secrets.value().as_deref(), Some("rt_0001"));
}

#[tokio::test]
async fn a_401_retry_is_not_resent_for_another_account() {
    let h = Harness::new().await;
    h.sign_in().await;
    let first = h.account.session_id_for_test().await.unwrap();
    // 退出后用另一个账号登录（同一个模拟网关）
    h.account.logout().await;
    h.sign_in().await;
    let second = h.account.session_id_for_test().await.unwrap();
    assert_ne!(first, second);

    let error = h
        .account
        .refresh_after_unauthorized("at-1", first)
        .await
        .unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::SessionExpired);
    assert_eq!(h.gateway.with(|m| m.refresh_calls), 0);
    assert!(h.account.status().await.signed_in, "the new sign-in stays");
}

#[tokio::test]
async fn the_daily_spend_comes_per_gateway_day() {
    let h = Harness::new().await;
    h.sign_in().await;

    let trend = h.account.usage_trend().await.unwrap();
    assert_eq!(trend.end_date, "2026-11-24");
    let days: Vec<(&str, i64, f64)> = trend
        .days
        .iter()
        .map(|day| (day.date.as_str(), day.requests, day.actual_cost))
        .collect();
    assert_eq!(
        days,
        vec![
            ("2026-11-18", 5, 0.4),
            ("2026-11-21", 2, 1.25),
            ("2026-11-24", 0, 0.0),
        ],
        "days without usage stay absent; missing fields are zero"
    );

    // 只要「日」粒度；不带日期（网关给截至它的今天的近 8 天），也不带本机时区
    let queries = h.gateway.with(|m| m.trend_queries.clone());
    assert_eq!(queries.len(), 1);
    assert_eq!(
        queries[0],
        HashMap::from([("granularity".to_string(), "day".to_string())])
    );

    // 前端拿到的是 camelCase，网关的 `trend` 改叫 `days`
    let sent = serde_json::to_value(&trend).unwrap();
    assert_eq!(sent["endDate"], json!("2026-11-24"));
    assert_eq!(sent["days"][1]["actualCost"], json!(1.25));
    assert!(sent.get("trend").is_none());
}

#[tokio::test]
async fn the_daily_spend_needs_a_session() {
    let h = Harness::new().await;
    let error = h.account.usage_trend().await.unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::NotSignedIn);
    assert!(h.gateway.with(|m| m.trend_queries.is_empty()));
}

fn call_args(path: &[(&str, &str)], query: &[(&str, &str)], body: Option<Value>) -> CallArgs {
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
        idempotency_key: None,
    }
}

#[tokio::test]
async fn listed_console_calls_reach_the_gateway_as_checked() {
    let h = Harness::new().await;
    h.sign_in().await;

    let status = h
        .account
        .call("checkin.status", CallArgs::default())
        .await
        .unwrap();
    assert_eq!(status["total_days"], json!(3));
    // 签到是不带请求体的 POST
    h.account
        .call("checkin.do", CallArgs::default())
        .await
        .unwrap();

    let order = json!({"amount": 50, "payment_type": "alipay", "order_type": "balance"});
    let created = h
        .account
        .call(
            "payment.createOrder",
            call_args(&[], &[], Some(order.clone())),
        )
        .await
        .unwrap();
    assert_eq!(created["qr_code"], json!("https://qr.alipay.com/bax00000"));
    let polled = h
        .account
        .call("payment.order", call_args(&[("id", "1001")], &[], None))
        .await
        .unwrap();
    assert_eq!(polled["status"], json!("COMPLETED"));
    h.account
        .call(
            "payment.myOrders",
            call_args(&[], &[("page", "2"), ("status", "COMPLETED")], None),
        )
        .await
        .unwrap();
    let updated = h
        .account
        .call(
            "keys.update",
            call_args(&[("id", "5")], &[], Some(json!({"status": "inactive"}))),
        )
        .await
        .unwrap();
    assert_eq!(updated["status"], json!("inactive"));

    let calls = h.gateway.with(|m| m.console_calls.clone());
    let routes: Vec<&str> = calls.iter().map(|(route, _, _)| route.as_str()).collect();
    assert_eq!(
        routes,
        vec![
            "GET /user/check-in",
            "POST /user/check-in",
            "POST /payment/orders",
            "GET /payment/orders/1001",
            "GET /payment/orders/my",
            "PUT /keys/5",
        ]
    );
    assert_eq!(calls[2].2, order, "the order body is sent as given");
    assert_eq!(
        calls[4].1,
        HashMap::from([
            ("page".to_string(), "2".to_string()),
            ("status".to_string(), "COMPLETED".to_string()),
        ])
    );
    assert_eq!(calls[5].2, json!({"status": "inactive"}));
}

#[tokio::test]
async fn usage_calls_reach_the_gateway_as_checked() {
    let h = Harness::new().await;
    h.sign_in().await;
    let range = [
        ("start_date", "2026-11-18"),
        ("end_date", "2026-11-24"),
        ("timezone", "Asia/Shanghai"),
    ];
    let list_query: Vec<(&str, &str)> = range
        .iter()
        .copied()
        .chain([("api_key_id", "5"), ("page", "2"), ("page_size", "50")])
        .collect();
    let page = h
        .account
        .call("usage.list", call_args(&[], &list_query, None))
        .await
        .unwrap();
    assert_eq!(page["page_size"], json!(50));
    h.account
        .call("usage.stats", call_args(&[], &range, None))
        .await
        .unwrap();
    let snapshot_query: Vec<(&str, &str)> = range
        .iter()
        .copied()
        .chain([("granularity", "day"), ("include_group_stats", "true")])
        .collect();
    h.account
        .call("usage.snapshot", call_args(&[], &snapshot_query, None))
        .await
        .unwrap();
    h.account
        .call(
            "usage.errors",
            call_args(&[], &[("status_code", "429"), ("page", "1")], None),
        )
        .await
        .unwrap();
    h.account
        .call("usage.errorDetail", call_args(&[("id", "77")], &[], None))
        .await
        .unwrap();
    h.account
        .call(
            "keys.dailyUsage",
            call_args(&[("id", "5")], &[("days", "30"), ("timezone", "UTC")], None),
        )
        .await
        .unwrap();

    let calls = h.gateway.with(|m| m.console_calls.clone());
    let routes: Vec<&str> = calls.iter().map(|(route, _, _)| route.as_str()).collect();
    assert_eq!(
        routes,
        vec![
            "GET /usage",
            "GET /usage/stats",
            "GET /usage/dashboard/snapshot-v2",
            "GET /usage/errors",
            "GET /usage/errors/77",
            "GET /user/api-keys/5/usage/daily",
        ]
    );
    let owned = |pairs: &[(&str, &str)]| -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    };
    assert_eq!(calls[0].1, owned(&list_query));
    assert_eq!(calls[2].1, owned(&snapshot_query));
    assert_eq!(calls[5].1, owned(&[("days", "30"), ("timezone", "UTC")]));
}

#[tokio::test]
async fn support_calls_reach_the_gateway_as_checked() {
    let h = Harness::new().await;
    h.sign_in().await;
    let calls: Vec<(&str, CallArgs)> = vec![
        (
            "announcements.list",
            call_args(&[], &[("unread_only", "1")], None),
        ),
        ("announcements.read", call_args(&[("id", "7")], &[], None)),
        ("tickets.summary", call_args(&[], &[], None)),
        (
            "tickets.list",
            call_args(&[], &[("status", "open"), ("page", "1")], None),
        ),
        (
            "tickets.create",
            call_args(
                &[],
                &[],
                Some(json!({"category": "其他", "title": "充值没到账", "body": "订单 #12"})),
            ),
        ),
        ("tickets.get", call_args(&[("id", "12")], &[], None)),
        (
            "tickets.reply",
            call_args(&[("id", "12")], &[], Some(json!({"body": "补充一句"}))),
        ),
        ("tickets.close", call_args(&[("id", "12")], &[], None)),
        ("tickets.reopen", call_args(&[("id", "12")], &[], None)),
        ("keyRisk.list", call_args(&[], &[("before", "0")], None)),
        (
            "keyRisk.acknowledge",
            call_args(
                &[("id", "88")],
                &[],
                Some(json!({"generation": 2, "confirm": true})),
            ),
        ),
        ("affiliate.detail", call_args(&[], &[], None)),
        ("affiliate.transfer", call_args(&[], &[], None)),
        (
            "redeem.history",
            call_args(&[], &[("page", "1"), ("page_size", "20")], None),
        ),
    ];
    for (name, args) in calls {
        h.account.call(name, args).await.unwrap();
    }

    let seen = h.gateway.with(|m| m.console_calls.clone());
    let routes: Vec<&str> = seen.iter().map(|(route, _, _)| route.as_str()).collect();
    assert_eq!(
        routes,
        vec![
            "GET /announcements",
            "POST /announcements/7/read",
            "GET /support-tickets/summary",
            "GET /support-tickets",
            "POST /support-tickets",
            "GET /support-tickets/12",
            "POST /support-tickets/12/messages",
            "POST /support-tickets/12/close",
            "POST /support-tickets/12/reopen",
            "GET /user/key-risks",
            "POST /user/key-risks/88/acknowledge",
            "GET /user/aff",
            "POST /user/aff/transfer",
            "GET /redeem/history",
        ]
    );
    // 请求体原样到网关；不收请求体的 POST 什么也不带
    assert_eq!(seen[4].2["title"], json!("充值没到账"));
    assert_eq!(seen[6].2, json!({"body": "补充一句"}));
    assert_eq!(seen[10].2, json!({"generation": 2, "confirm": true}));
    assert_eq!(seen[7].2, Value::Null);
    assert_eq!(seen[12].2, Value::Null);
    assert_eq!(seen[3].1.get("status"), Some(&"open".to_string()));
}

#[tokio::test]
async fn bad_console_calls_never_reach_the_gateway() {
    let h = Harness::new().await;
    h.sign_in().await;
    for (name, args) in [
        ("admin.users", CallArgs::default()),
        (
            "payment.order",
            call_args(&[("id", "../../admin")], &[], None),
        ),
        (
            "payment.myOrders",
            call_args(&[], &[("user_id", "1")], None),
        ),
        ("checkin.do", call_args(&[], &[], Some(json!({"x": 1})))),
        (
            "keys.update",
            call_args(&[("id", "5")], &[], Some(json!("inactive"))),
        ),
    ] {
        let error = h.account.call(name, args).await.unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{name}");
    }
    assert!(h.gateway.with(|m| m.console_calls.is_empty()));
}

#[tokio::test]
async fn public_console_calls_work_signed_out_and_user_calls_do_not() {
    let h = Harness::new().await;
    let settings = h
        .account
        .call("settings.public", CallArgs::default())
        .await
        .unwrap();
    assert_eq!(settings["site_name"], json!("luchikey"));
    let error = h
        .account
        .call("checkin.status", CallArgs::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::NotSignedIn);
    assert!(h.gateway.with(|m| m.console_calls.is_empty()));
}

#[tokio::test]
async fn groups_usage_delete_and_redeem() {
    let h = Harness::new().await;
    h.sign_in().await;

    let groups = h.account.groups().await.unwrap();
    assert_eq!(groups.len(), 2);
    assert!(groups[1].allow_messages_dispatch);

    let usage = h.account.keys_usage(&[3, 1, 3]).await.unwrap();
    let ids: Vec<i64> = usage.iter().map(|u| u.api_key_id).collect();
    assert_eq!(ids, vec![1, 3]);
    assert_eq!(usage[1].today_actual_cost, 0.3);
    assert!(h.account.keys_usage(&[0]).await.is_err());

    h.account.delete_key(5).await.unwrap();
    assert_eq!(h.gateway.with(|m| m.deleted.clone()), vec![5]);

    let redeemed = h.account.redeem(" GOOD-CODE ").await.unwrap();
    assert_eq!((redeemed.kind.as_str(), redeemed.value), ("balance", 20.0));
    let used = h.account.redeem("USED").await.unwrap_err();
    assert_eq!(used.kind, RelayErrorKind::Conflict);
    assert_eq!(used.reason.as_deref(), Some("REDEEM_CODE_USED"));
    let missing = h.account.redeem("NOPE").await.unwrap_err();
    assert_eq!(missing.kind, RelayErrorKind::NotFound);
}

#[tokio::test]
async fn changing_the_password_signs_this_app_out_at_once() {
    let h = Harness::new().await;
    h.sign_in().await;
    // 当前密码不对：网关回 400，登录还在
    let error = h
        .account
        .change_password(ChangePasswordInput {
            old_password: "nope".into(),
            new_password: "newpass1".into(),
        })
        .await
        .unwrap_err();
    assert_eq!(error.reason.as_deref(), Some("PASSWORD_INCORRECT"));
    assert!(h.account.status().await.signed_in);
    // 新密码太短、和旧的一样：不发请求
    for (old, new) in [("pw", "12345"), ("samepass", "samepass")] {
        let error = h
            .account
            .change_password(ChangePasswordInput {
                old_password: old.into(),
                new_password: new.into(),
            })
            .await
            .unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest);
    }
    assert!(h.gateway.with(|m| m.console_calls.is_empty()));

    let outcome = h
        .account
        .change_password(ChangePasswordInput {
            old_password: "pw".into(),
            new_password: "newpass1".into(),
        })
        .await
        .unwrap();
    assert!(outcome.signed_out);
    // 网关已经作废了所有令牌：本机马上忘掉，不等下一个请求 401
    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.secrets.value(), None);
    assert!(!h.index_path().exists());
    let calls = h.gateway.with(|m| m.console_calls.clone());
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "PUT /user/password");
    assert_eq!(
        calls[0].2,
        json!({"old_password": "pw", "new_password": "newpass1"})
    );
}

#[tokio::test]
async fn signing_out_everywhere_and_changing_the_email_also_sign_out() {
    let h = Harness::new().await;
    h.sign_in().await;
    assert!(h.account.revoke_all_sessions().await.unwrap().signed_out);
    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.secrets.value(), None);

    h.sign_in().await;
    let outcome = h
        .account
        .bind_email(BindEmailInput {
            email: " new@example.com ".into(),
            verify_code: " 123 456".into(),
            password: "pw".into(),
            first_bind: false,
        })
        .await
        .unwrap();
    assert!(outcome.signed_out);
    assert!(!h.account.status().await.signed_in);
    let calls = h.gateway.with(|m| m.console_calls.clone());
    let routes: Vec<&str> = calls.iter().map(|(route, _, _)| route.as_str()).collect();
    assert_eq!(
        routes,
        vec![
            "POST /auth/revoke-all-sessions",
            "POST /user/account-bindings/email"
        ]
    );
    assert_eq!(
        calls[1].2,
        json!({"email": "new@example.com", "verify_code": "123456", "password": "pw"})
    );
    // 第一次绑定时密码是新设的：至少 6 个字符
    h.sign_in().await;
    let error = h
        .account
        .bind_email(BindEmailInput {
            email: "a@b.co".into(),
            verify_code: "123456".into(),
            password: "12345".into(),
            first_bind: true,
        })
        .await
        .unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::InvalidRequest);
    assert!(h.account.status().await.signed_in);
}

#[tokio::test]
async fn unbinding_identity_signs_out_matching_session_and_rejects_bad_providers() {
    let h = Harness::new().await;
    // 未登录时不发请求
    let not_signed_in = h.account.unbind_identity("github").await.unwrap_err();
    assert_eq!(not_signed_in.kind, RelayErrorKind::NotSignedIn);
    assert!(h.gateway.with(|m| m.console_calls.is_empty()));

    h.sign_in().await;
    // 非法 provider 标识在本地直接拦下，不发请求且保持登录态
    let too_long = "a".repeat(33);
    for bad in [
        "",
        "   ",
        "../admin",
        "github/foo",
        "github?x=1",
        "github#x",
        "git hub",
        too_long.as_str(),
    ] {
        let err = h.account.unbind_identity(bad).await.unwrap_err();
        assert_eq!(err.kind, RelayErrorKind::InvalidRequest, "bad={bad:?}");
    }
    assert!(h.gateway.with(|m| m.console_calls.is_empty()));
    assert!(h.account.status().await.signed_in);

    // 网关拒绝解绑唯一登录方式时，原样透传错误原因并保留当前会话
    let last_method = h.account.unbind_identity("last_only").await.unwrap_err();
    assert_eq!(last_method.kind, RelayErrorKind::InvalidRequest);
    assert_eq!(
        last_method.reason.as_deref(),
        Some("IDENTITY_UNBIND_LAST_METHOD")
    );
    assert!(h.account.status().await.signed_in);
    assert!(h.secrets.value().is_some());

    // 正常解绑：去空白并小写化后调 DELETE /user/account-bindings/{provider}，立刻忘掉当前会话
    let outcome = h.account.unbind_identity(" GitHub ").await.unwrap();
    assert!(outcome.signed_out);
    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.secrets.value(), None);
    assert!(!h.index_path().exists());
    assert!(h.account.pending_console_clear_target().is_some());
    let calls = h.gateway.with(|m| m.console_calls.clone());
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "DELETE /user/account-bindings/github");
    assert_eq!(calls[0].2, Value::Null);

    // 请求飞行期间若已退出并切到新会话，旧解绑返回不得清掉新会话
    h.sign_in().await;
    let first_session_id = h.account.session_id_for_test().await.unwrap();
    let (entered_tx, entered_rx) = tokio::sync::oneshot::channel();
    let (release_tx, release_rx) = tokio::sync::oneshot::channel();
    h.gateway.with(|m| {
        m.unbind_entered = Some(entered_tx);
        m.unbind_release = Some(release_rx);
    });
    let (unbind_res, second_session_id) =
        tokio::join!(h.account.unbind_identity("linuxdo"), async {
            entered_rx.await.unwrap();
            h.account.logout().await;
            h.sign_in().await;
            let next_id = h.account.session_id_for_test().await.unwrap();
            let _ = release_tx.send(());
            next_id
        });
    assert_ne!(first_session_id, second_session_id);
    assert!(!unbind_res.unwrap().signed_out);
    assert!(h.account.status().await.signed_in);
    assert_eq!(
        h.account.session_id_for_test().await,
        Some(second_session_id)
    );
    assert!(h.secrets.value().is_some());
    assert!(h.index_path().exists());
}

#[tokio::test]
async fn deleting_a_passkey_keeps_the_session() {
    let h = Harness::new().await;
    h.sign_in().await;
    h.account.delete_passkey(7, "pw".into()).await.unwrap();
    assert!(h.account.status().await.signed_in);
    let calls = h.gateway.with(|m| m.console_calls.clone());
    assert_eq!(calls.last().unwrap().0, "DELETE /user/passkeys/7");
    assert_eq!(calls.last().unwrap().2, json!({"password": "pw"}));
    // 编号、密码不对的不发请求
    for (id, password) in [(0, "pw"), (7, "")] {
        let error = h
            .account
            .delete_passkey(id, password.into())
            .await
            .unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest);
    }
    assert_eq!(h.gateway.with(|m| m.console_calls.len()), 1);
}

#[tokio::test]
async fn registering_signs_in_and_a_reset_signs_out_only_the_same_account() {
    let h = Harness::new().await;
    let outcome = h
        .account
        .register(RegisterInput {
            email: " new@example.com".into(),
            password: "secret1".into(),
            verify_code: Some("123456".into()),
            invitation_code: Some("  ".into()),
            promo_code: None,
            aff_code: Some(" AFF1 ".into()),
            captcha_id: None,
            captcha_answer: None,
        })
        .await
        .unwrap();
    assert!(matches!(outcome, LoginOutcome::SignedIn { .. }));
    let status = h.account.status().await;
    assert!(status.signed_in);
    assert_eq!(
        status.user.as_ref().map(|user| user.email.as_str()),
        Some("new@example.com")
    );
    // 和登录一样记住刷新令牌
    assert!(h.secrets.value().is_some());
    let calls = h.gateway.with(|m| m.console_calls.clone());
    assert_eq!(calls[0].0, "POST /auth/register");
    assert_eq!(
        calls[0].2,
        json!({"email": "new@example.com", "password": "secret1", "verify_code": "123456", "aff_code": "AFF1"})
    );
    let taken = h
        .account
        .register(RegisterInput {
            email: "taken@example.com".into(),
            password: "secret1".into(),
            verify_code: None,
            invitation_code: None,
            promo_code: None,
            aff_code: None,
            captcha_id: None,
            captcha_answer: None,
        })
        .await
        .unwrap_err();
    assert_eq!(taken.reason.as_deref(), Some("EMAIL_EXISTS"));
    assert!(h.account.status().await.signed_in);

    let reset = |email: &str, token: String| ResetPasswordInput {
        email: email.into(),
        token,
        new_password: "newpass1".into(),
    };
    // 别的账号的密码重设了：这个应用的登录不受影响
    let other = h
        .account
        .reset_password(reset("someone@example.com", "a".repeat(64)))
        .await
        .unwrap();
    assert!(!other.signed_out);
    assert!(h.account.status().await.signed_in);
    // 链接里的令牌不对：在本机就拦下，不发给网关
    let error = h
        .account
        .reset_password(reset("new@example.com", "not-a-token".into()))
        .await
        .unwrap_err();
    assert_eq!(error.kind, RelayErrorKind::InvalidRequest);
    let expired = h
        .account
        .reset_password(reset("new@example.com", "b".repeat(64)))
        .await
        .unwrap_err();
    assert_eq!(expired.reason.as_deref(), Some("INVALID_RESET_TOKEN"));
    assert!(h.account.status().await.signed_in);
    // 正登录着的就是这个账号：网关作废了它的所有登录，本机也退出
    let same = h
        .account
        .reset_password(reset("NEW@example.com", "a".repeat(64)))
        .await
        .unwrap();
    assert!(same.signed_out);
    assert!(!h.account.status().await.signed_in);
    assert_eq!(h.secrets.value(), None);
}

#[tokio::test]
async fn register_forwards_optional_captcha_fields_and_rejects_partial_captcha() {
    let h = Harness::new().await;
    // Partial captcha must be rejected locally without hitting the gateway.
    let partial = h
        .account
        .register(RegisterInput {
            email: "cap@example.com".into(),
            password: "secret1".into(),
            verify_code: None,
            invitation_code: None,
            promo_code: None,
            aff_code: None,
            captcha_id: Some("cap_1".into()),
            captcha_answer: None,
        })
        .await
        .unwrap_err();
    assert_eq!(partial.kind, RelayErrorKind::CaptchaInvalid);
    assert!(h.gateway.with(|m| m.console_calls.is_empty()));

    // Both captcha fields present -> trimmed and forwarded to POST /auth/register.
    let outcome = h
        .account
        .register(RegisterInput {
            email: "cap@example.com".into(),
            password: "secret1".into(),
            verify_code: None,
            invitation_code: None,
            promo_code: None,
            aff_code: None,
            captcha_id: Some(" cap_1 ".into()),
            captcha_answer: Some(" GOOD ".into()),
        })
        .await
        .unwrap();
    assert!(matches!(outcome, LoginOutcome::SignedIn { .. }));
    let calls = h.gateway.with(|m| m.console_calls.clone());
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "POST /auth/register");
    assert_eq!(
        calls[0].2,
        json!({
            "email": "cap@example.com",
            "password": "secret1",
            "captcha_id": "cap_1",
            "captcha_answer": "GOOD"
        })
    );
}

#[tokio::test]
async fn account_calls_reach_the_gateway_as_checked() {
    let h = Harness::new().await;
    // 登录页上的几个不用登录
    h.account
        .call(
            "auth.forgotPassword",
            call_args(&[], &[], Some(json!({"email": "a@b.co"}))),
        )
        .await
        .unwrap();
    h.sign_in().await;
    let calls: Vec<(&str, CallArgs)> = vec![
        ("profile.get", call_args(&[], &[], None)),
        (
            "profile.update",
            call_args(&[], &[], Some(json!({"balance_notify_threshold": 5}))),
        ),
        (
            "notifyEmail.remove",
            call_args(&[], &[], Some(json!({"email": "x@y.z"}))),
        ),
        (
            "totp.setup",
            call_args(&[], &[], Some(json!({"password": "pw"}))),
        ),
        ("totp.sendCode", call_args(&[], &[], None)),
        (
            "passkeys.rename",
            call_args(&[("id", "3")], &[], Some(json!({"name": "笔记本"}))),
        ),
    ];
    for (name, args) in calls {
        h.account.call(name, args).await.unwrap();
    }
    let seen = h.gateway.with(|m| m.console_calls.clone());
    let routes: Vec<&str> = seen.iter().map(|(route, _, _)| route.as_str()).collect();
    assert_eq!(
        routes,
        vec![
            "POST /auth/forgot-password",
            "GET /user/profile",
            "PUT /user",
            "DELETE /user/notify-email",
            "POST /user/totp/setup",
            "POST /user/totp/send-code",
            "PATCH /user/passkeys/3",
        ]
    );
    assert_eq!(seen[0].2, json!({"email": "a@b.co"}));
    assert_eq!(seen[3].2, json!({"email": "x@y.z"}));
    assert_eq!(seen[5].2, Value::Null);
}

#[tokio::test]
async fn security_records_and_qq_binding_reach_the_gateway_as_checked() {
    let h = Harness::new().await;
    h.sign_in().await;
    let calls: Vec<(&str, CallArgs)> = vec![
        ("security.summary", call_args(&[], &[], None)),
        (
            "security.events",
            call_args(&[], &[("page", "1"), ("page_size", "10")], None),
        ),
        ("security.event", call_args(&[("id", "9")], &[], None)),
        ("qqbot.binding", call_args(&[], &[], None)),
        ("qqbot.createCode", call_args(&[], &[], None)),
        (
            "qqbot.confirm",
            call_args(&[], &[], Some(json!({"member_id": "M1"}))),
        ),
    ];
    for (name, args) in calls {
        h.account.call(name, args).await.unwrap();
    }
    let seen = h.gateway.with(|m| m.console_calls.clone());
    let routes: Vec<&str> = seen.iter().map(|(route, _, _)| route.as_str()).collect();
    assert_eq!(
        routes,
        vec![
            "GET /user/security/summary",
            "GET /user/security/events",
            "GET /user/security/events/9",
            "GET /user/qqbot/binding",
            "POST /user/qqbot/binding-code",
            "POST /user/qqbot/binding-confirm",
        ]
    );
    assert_eq!(seen[1].1.get("page_size").map(String::as_str), Some("10"));
    assert_eq!(seen[4].2, Value::Null);
    assert_eq!(seen[5].2, json!({"member_id": "M1"}));
}

#[tokio::test]
async fn batch5_endpoints_reach_the_gateway_with_checked_params() {
    let h = Harness::new().await;
    // 未登录可调公开广场
    h.account
        .call("pricing.plaza", CallArgs::default())
        .await
        .unwrap();

    h.sign_in().await;
    let grant_id = "G".repeat(43);
    let calls: Vec<(&str, CallArgs)> = vec![
        ("pricing.list", call_args(&[], &[], None)),
        ("groups.rates", call_args(&[], &[], None)),
        (
            "monitor.v2Matrix",
            call_args(
                &[],
                &[
                    ("range", "7d"),
                    ("group_by", "group"),
                    ("recent_samples", "12"),
                ],
                None,
            ),
        ),
        (
            "monitor.v2Snapshot",
            call_args(&[], &[("range", "24h")], None),
        ),
        (
            "monitor.v3Status",
            call_args(&[], &[("end", "1700000000")], None),
        ),
        (
            "monitor.v3Incidents",
            call_args(&[], &[("page", "1"), ("page_size", "20")], None),
        ),
        ("monitor.v1List", call_args(&[], &[], None)),
        ("monitor.v1Detail", call_args(&[("id", "4")], &[], None)),
        ("pelican.list", call_args(&[], &[], None)),
        ("subscriptions.list", call_args(&[], &[], None)),
        ("user.platformQuotas", call_args(&[], &[], None)),
        ("keys.concurrency", call_args(&[], &[("ids", "1,2")], None)),
        ("mcp.config", call_args(&[], &[], None)),
        ("mcp.grants", call_args(&[], &[], None)),
        (
            "mcp.revokeGrant",
            call_args(&[("grant", &grant_id)], &[], None),
        ),
    ];
    for (name, args) in calls {
        h.account.call(name, args).await.unwrap();
    }
    let seen = h.gateway.with(|m| m.console_calls.clone());
    let routes: Vec<&str> = seen.iter().map(|(route, _, _)| route.as_str()).collect();
    assert!(routes.contains(&"GET /model-pricing"));
    assert!(routes.contains(&"GET /groups/rates"));
    assert!(routes.contains(&"GET /channel-monitor-v2/matrix"));
    assert!(routes.contains(&"GET /channel-monitor-v3/status"));
    assert!(routes.contains(&"GET /subscriptions"));
    assert!(routes.contains(&"GET /user/platform-quotas"));
    assert!(routes.contains(&"GET /keys/concurrency"));
    assert!(routes.contains(&"GET /user/mcp/grants"));
    assert!(routes.contains(&format!("DELETE /user/mcp/grants/{grant_id}").as_str()));
}

#[tokio::test]
async fn studio_handoff_opens_url_retries_sk_prefix_and_falls_back_plain() {
    use super::studio::{StudioOpenKind, StudioTarget};

    let h = Harness::new().await;
    let err = h
        .account
        .open_studio_with(StudioTarget::Image, |_| Ok(()))
        .await
        .unwrap_err();
    assert_eq!(err.kind, RelayErrorKind::NotSignedIn);

    h.sign_in().await;

    // 1. 正常签发换票码 -> 带 ?handoff= 打开
    let mut opened = Vec::new();
    let res = h
        .account
        .open_studio_with(StudioTarget::Image, |url| {
            opened.push(url.to_string());
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(res.outcome, StudioOpenKind::SignedIn);
    assert_eq!(res.fallback_kind, None);
    assert_eq!(
        opened,
        vec!["https://image.luchikey.cn/?handoff=handoff_abc0123456789xyz"]
    );

    // 2. 首次返回 sk- 开头（会被工作台误认成 API Key），自动重试 1 次
    h.gateway.with(|m| {
        m.studio_handoff_responses = vec![
            (StatusCode::OK, json!({"code": "sk-looks-like-key-12345"})),
            (StatusCode::OK, json!({"code": "handoff_retried_0123456"})),
        ];
    });
    opened.clear();
    let res = h
        .account
        .open_studio_with(StudioTarget::Chat, |url| {
            opened.push(url.to_string());
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(res.outcome, StudioOpenKind::SignedIn);
    assert_eq!(
        opened,
        vec!["https://chat.luchikey.cn/?handoff=handoff_retried_0123456"]
    );

    // 3. 500 / 429 / 403 / 404 -> 打开裸地址并报告 plain + fallback_kind
    for (status, expected_kind) in [
        (StatusCode::INTERNAL_SERVER_ERROR, RelayErrorKind::Server),
        (StatusCode::TOO_MANY_REQUESTS, RelayErrorKind::RateLimited),
        (StatusCode::FORBIDDEN, RelayErrorKind::Forbidden),
        (StatusCode::NOT_FOUND, RelayErrorKind::NotFound),
    ] {
        h.gateway.with(|m| {
            m.studio_handoff_responses = vec![(status, json!({"message": "unavailable"}))];
        });
        opened.clear();
        let res = h
            .account
            .open_studio_with(StudioTarget::Image, |url| {
                opened.push(url.to_string());
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(res.outcome, StudioOpenKind::Plain);
        assert_eq!(res.fallback_kind, Some(expected_kind));
        assert_eq!(opened, vec!["https://image.luchikey.cn/"]);
    }

    // 4. opener 自身失败：错误信息仅含裸 URL，绝不泄漏换票码
    let opener_err = h
        .account
        .open_studio_with(StudioTarget::Image, |_| Err("xdg-open missing".into()))
        .await
        .unwrap_err();
    assert_eq!(opener_err.kind, RelayErrorKind::Local);
    assert!(!opener_err.message.contains("handoff_abc0123456789xyz"));
    assert!(opener_err.message.contains("https://image.luchikey.cn/"));
}

#[tokio::test]
async fn mcp_consent_delivers_loopback_and_revokes_orphan_on_gone() {
    use super::mcp::{McpConsentDecideInput, McpDeliveryKind};
    use axum::http::Uri;

    let h = Harness::new().await;
    h.sign_in().await;

    let spawn_callback = |status: StatusCode| async move {
        let captured = Arc::new(Mutex::new(Vec::<String>::new()));
        let captured_clone = captured.clone();
        let router = Router::new().route(
            "/callback",
            get(move |uri: Uri| {
                let captured_inner = captured_clone.clone();
                async move {
                    captured_inner.lock().unwrap().push(uri.to_string());
                    (status, "done")
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        (port, captured)
    };

    let make_link = |port: u16, state: &str| {
        let mut u = url::Url::parse(&format!("{}/oauth/mcp/authorize", h.gateway.origin)).unwrap();
        u.query_pairs_mut()
            .append_pair("response_type", "code")
            .append_pair("client_id", "mcp_client_test123")
            .append_pair("redirect_uri", &format!("http://127.0.0.1:{port}/callback"))
            .append_pair("scope", "mcp")
            .append_pair("state", state)
            .append_pair("code_challenge", &"0123456789abcdef".repeat(3)[..43])
            .append_pair("code_challenge_method", "S256")
            .append_pair("resource", &format!("{}/api/v1/mcp", h.gateway.origin));
        u.to_string()
    };

    // 1. Direct 200 投递成功
    let (port_ok, seen_ok) = spawn_callback(StatusCode::OK).await;
    let preview = h
        .account
        .mcp_consent_open(&make_link(port_ok, "st_ok"))
        .await
        .unwrap();
    assert_eq!(preview.client_name, "Claude Code");
    assert!(preview.loopback);
    let outcome = h
        .account
        .mcp_consent_decide(McpConsentDecideInput {
            handle: preview.handle.clone(),
            approved: true,
            read_only: true,
        })
        .await
        .unwrap();
    assert_eq!(outcome.delivery, McpDeliveryKind::Direct);
    assert!(!outcome.grant_revoked);
    let callbacks = seen_ok.lock().unwrap().clone();
    assert_eq!(callbacks.len(), 1);
    assert!(callbacks[0].contains("code=mcp_code_"));
    assert!(callbacks[0].contains("state=st_ok"));

    // 同一个 handle 不能重复使用
    assert!(h
        .account
        .mcp_consent_decide(McpConsentDecideInput {
            handle: preview.handle,
            approved: true,
            read_only: true,
        })
        .await
        .is_err());

    // 2. Deny 投递 error=access_denied
    let (port_deny, seen_deny) = spawn_callback(StatusCode::OK).await;
    let preview_deny = h
        .account
        .mcp_consent_open(&make_link(port_deny, "st_deny"))
        .await
        .unwrap();
    let outcome_deny = h
        .account
        .mcp_consent_decide(McpConsentDecideInput {
            handle: preview_deny.handle,
            approved: false,
            read_only: true,
        })
        .await
        .unwrap();
    assert!(!outcome_deny.approved);
    assert_eq!(outcome_deny.delivery, McpDeliveryKind::Direct);
    assert!(seen_deny.lock().unwrap()[0].contains("error=access_denied"));

    // 3. ToolError (500): 本地工具明确拒绝回调，自动撤销新增孤儿 grant
    let (port_err, _) = spawn_callback(StatusCode::INTERNAL_SERVER_ERROR).await;
    let preview_err = h
        .account
        .mcp_consent_open(&make_link(port_err, "st_500"))
        .await
        .unwrap();
    let outcome_err = h
        .account
        .mcp_consent_decide(McpConsentDecideInput {
            handle: preview_err.handle,
            approved: true,
            read_only: false,
        })
        .await
        .unwrap();
    assert_eq!(outcome_err.delivery, McpDeliveryKind::ToolError);
    assert!(outcome_err.grant_revoked);

    // 4. ToolGone (端口已关闭): 自动撤销刚产生的孤儿 grant
    let closed_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let closed_port = closed_listener.local_addr().unwrap().port();
    drop(closed_listener);
    let preview_gone = h
        .account
        .mcp_consent_open(&make_link(closed_port, "st_gone"))
        .await
        .unwrap();
    let outcome_gone = h
        .account
        .mcp_consent_decide(McpConsentDecideInput {
            handle: preview_gone.handle,
            approved: true,
            read_only: true,
        })
        .await
        .unwrap();
    assert_eq!(outcome_gone.delivery, McpDeliveryKind::ToolGone);
    assert!(outcome_gone.grant_revoked);
    let revoked = h.gateway.with(|m| m.mcp_revoked_grants.clone());
    assert_eq!(
        revoked,
        vec![
            format!("grant_{:03}_{}", 2, "g".repeat(33)),
            format!("grant_{:03}_{}", 3, "g".repeat(33)),
        ]
    );

    // 5. 登出清空冻结的 consent handle
    let (port_logout, _) = spawn_callback(StatusCode::OK).await;
    let preview_logout = h
        .account
        .mcp_consent_open(&make_link(port_logout, "st_logout"))
        .await
        .unwrap();
    h.account.logout().await;
    assert!(h
        .account
        .mcp_consent_decide(McpConsentDecideInput {
            handle: preview_logout.handle,
            approved: true,
            read_only: true,
        })
        .await
        .is_err());

    // 6. 网关返 MCP_GRANT_LIMIT (409) 后不销毁 handle，清理旧授权后同一 handle 可重试成功，且兼容真三段 signed client_id
    h.sign_in().await;
    let (port_retry, seen_retry) = spawn_callback(StatusCode::OK).await;
    let signed_client_id = format!(
        "mcp_client_n12345.{}.sig0123456789",
        "eyJjbGllbnRfbmFtZSI6IkNsYXVkZSBDb2RlIn0".repeat(4)
    );
    let mut signed_url =
        url::Url::parse(&format!("{}/oauth/mcp/authorize", h.gateway.origin)).unwrap();
    signed_url
        .query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &signed_client_id)
        .append_pair(
            "redirect_uri",
            &format!("http://127.0.0.1:{port_retry}/callback"),
        )
        .append_pair("scope", "mcp")
        .append_pair("state", "st_retry")
        .append_pair("code_challenge", &"0123456789abcdef".repeat(3)[..43])
        .append_pair("code_challenge_method", "S256")
        .append_pair("resource", &format!("{}/api/v1/mcp", h.gateway.origin));
    let preview_retry = h
        .account
        .mcp_consent_open(signed_url.as_str())
        .await
        .unwrap();
    h.gateway.with(|m| {
        m.mcp_authorize_decide_responses.push((
            StatusCode::CONFLICT,
            json!({"code": 409, "reason": "MCP_GRANT_LIMIT", "message": "too many grants"}),
        ));
    });
    let first_err = h
        .account
        .mcp_consent_decide(McpConsentDecideInput {
            handle: preview_retry.handle.clone(),
            approved: true,
            read_only: false,
        })
        .await
        .unwrap_err();
    assert_eq!(first_err.reason.as_deref(), Some("MCP_GRANT_LIMIT"));

    // 同一 handle 再次提交可成功
    let second_ok = h
        .account
        .mcp_consent_decide(McpConsentDecideInput {
            handle: preview_retry.handle.clone(),
            approved: true,
            read_only: false,
        })
        .await
        .unwrap();
    assert_eq!(second_ok.delivery, McpDeliveryKind::Direct);
    assert_eq!(seen_retry.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn checkin_requests_attach_stable_device_id_across_logout_and_restart() {
    let h = Harness::new().await;
    h.sign_in().await;

    h.account
        .call("checkin.status", CallArgs::default())
        .await
        .unwrap();
    h.account
        .call("checkin.do", CallArgs::default())
        .await
        .unwrap();

    // 登出后重启实例再登录，X-Checkin-Device-ID 必须保持一致（按安装实例持久化，独立于账号）
    let _ = h.account.logout().await;
    let restarted = h.restarted();
    restarted.login(good_login()).await.unwrap();
    restarted
        .call("checkin.status", CallArgs::default())
        .await
        .unwrap();
    restarted
        .call("checkin.do", CallArgs::default())
        .await
        .unwrap();

    let seen = h.gateway.with(|m| m.checkin_device_ids.clone());
    assert_eq!(seen.len(), 4);
    let first = seen[0]
        .as_deref()
        .expect("checkin.status must attach X-Checkin-Device-ID");
    assert!(
        super::session::is_valid_checkin_device_id(first),
        "X-Checkin-Device-ID must match ^[A-Za-z0-9._:-]{{16,128}}$, got {first:?}"
    );
    for (idx, header) in seen.iter().enumerate() {
        assert_eq!(
            header.as_deref(),
            Some(first),
            "checkin call #{idx} device id drifted across calls/logout/restart"
        );
    }
}

#[tokio::test]
async fn shop_bridge_claim_guest_order_requires_auth_and_forwards_payload() {
    let h = Harness::new().await;
    let payload = json!({
        "order_no": "DJ202612250001",
        "guest_email": "guest@example.com",
        "guest_password": "guest-pw-ok",
    });

    // 未登录时本地拒绝（Access::User），不打向网关
    let signed_out_err = h
        .account
        .call(
            "shopBridge.claimGuestOrder",
            call_args(&[], &[], Some(payload.clone())),
        )
        .await
        .unwrap_err();
    assert_eq!(signed_out_err.kind, RelayErrorKind::NotSignedIn);
    assert!(h.gateway.with(|m| m.console_calls.is_empty()));

    // 登录后透传 { order_no, guest_email, guest_password } 并原样保留错误 reason
    h.sign_in().await;
    let claimed = h
        .account
        .call(
            "shopBridge.claimGuestOrder",
            call_args(&[], &[], Some(payload.clone())),
        )
        .await
        .unwrap();
    assert_eq!(
        claimed,
        json!({ "order_no": "DJ202612250001", "claimed": true })
    );

    let failed = h
        .account
        .call(
            "shopBridge.claimGuestOrder",
            call_args(
                &[],
                &[],
                Some(json!({
                    "order_no": "DJ202612250001",
                    "guest_email": "guest@example.com",
                    "guest_password": "wrong-password",
                })),
            ),
        )
        .await
        .unwrap_err();
    assert_eq!(failed.kind, RelayErrorKind::InvalidRequest);
    assert_eq!(failed.status, Some(400));
    assert_eq!(failed.reason.as_deref(), Some("GUEST_ORDER_CLAIM_FAILED"));

    let calls = h.gateway.with(|m| m.console_calls.clone());
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, "POST /shop-bridge/orders/claim-guest");
    assert_eq!(calls[0].2, payload);
}
