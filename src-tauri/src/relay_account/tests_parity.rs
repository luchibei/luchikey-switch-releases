//! 第 6 批（和网页控制台对齐）对着本机模拟网关的测试：白名单新接口、幂等键、自定义 Key、
//! 按 ID 测 Key，以及首页统计、分组、Key 新旧两种回应都能读。
//!
//! 这里的模拟网关只做三件事：发令牌（登录、刷新）、把收到的每个请求记下来、按预先排好的回应
//! 回（没排的回一个成功的空对象）。回应格式照线上网关（334db3191）。

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};
use tempfile::TempDir;

use super::client::{GatewayClient, USER_AGENT};
use super::error::{RelayError, RelayErrorKind};
use super::secrets::memory::MemoryStore;
use super::session::SessionStore;
use super::types::{CreateKeyInput, DashboardStats, KeyTestErrorKind, RelayApiKey, RelayGroup};
use super::{CallArgs, LoginInput, LoginOutcome, RelayAccount};

const KEY: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
const API_KEY: &str = "sk-parity-0123456789abcdef";

/// 网关收到的一个请求
#[derive(Debug, Clone, Default, PartialEq)]
struct Seen {
    method: String,
    path: String,
    query: Vec<(String, String)>,
    /// 没有请求体时是 `Null`
    body: Value,
    idempotency_key: Option<String>,
    bearer: Option<String>,
    user_agent: Option<String>,
}

/// 预先排好的一个回应（`body` 是完整的回应体，不再包信封）
#[derive(Debug, Clone)]
struct Reply {
    status: StatusCode,
    retry_after: Option<&'static str>,
    body: Value,
}

#[derive(Debug, Default)]
struct Mock {
    generation: u32,
    access: Option<String>,
    refresh: Option<String>,
    refresh_calls: u32,
    seen: Vec<Seen>,
    /// `方法 路径` → 依次要回的回应
    replies: HashMap<String, VecDeque<Reply>>,
}

type Shared = Arc<Mutex<Mock>>;

fn envelope(data: Value) -> Value {
    json!({"code": 0, "message": "success", "data": data})
}

fn success(data: Value) -> Reply {
    Reply {
        status: StatusCode::OK,
        retry_after: None,
        body: envelope(data),
    }
}

/// 处理函数的错误：`{code, message, reason}`
fn failure(status: u16, reason: &str) -> Reply {
    Reply {
        status: StatusCode::from_u16(status).unwrap(),
        retry_after: None,
        body: json!({"code": status, "message": "refused", "reason": reason}),
    }
}

/// 认证中间件的错误：`code` 是字符串
fn middleware_error(status: u16, code: &str) -> Reply {
    Reply {
        status: StatusCode::from_u16(status).unwrap(),
        retry_after: None,
        body: json!({
            "code": code,
            "message": "refused",
            "error": {"type": code.to_ascii_lowercase(), "message": "refused", "code": code},
        }),
    }
}

fn respond(reply: Reply) -> Response {
    match reply.retry_after {
        Some(wait) => (reply.status, [("Retry-After", wait)], Json(reply.body)).into_response(),
        None => (reply.status, Json(reply.body)).into_response(),
    }
}

fn issue_tokens(mock: &mut Mock) -> Value {
    mock.generation += 1;
    let access = format!("at-{}", mock.generation);
    let refresh = format!("rt_{:04}", mock.generation);
    mock.access = Some(access.clone());
    mock.refresh = Some(refresh.clone());
    json!({
        "access_token": access,
        "refresh_token": refresh,
        "expires_in": 3600,
        "token_type": "Bearer",
        "user": {"id": 42, "email": "user@example.com", "username": "lk", "role": "user"},
    })
}

async fn login(State(shared): State<Shared>, Json(_body): Json<Value>) -> Response {
    let mut mock = shared.lock().unwrap();
    let tokens = issue_tokens(&mut mock);
    respond(success(tokens))
}

async fn refresh(State(shared): State<Shared>, Json(body): Json<Value>) -> Response {
    let mut mock = shared.lock().unwrap();
    mock.refresh_calls += 1;
    if body["refresh_token"].as_str() != mock.refresh.as_deref() {
        return respond(failure(401, "REFRESH_TOKEN_REUSED"));
    }
    let tokens = issue_tokens(&mut mock);
    respond(success(tokens))
}

fn header_text(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn seen_from(method: &Method, uri: &Uri, headers: &HeaderMap, body: &Bytes) -> Seen {
    let query = uri
        .query()
        .map(|raw| {
            url::form_urlencoded::parse(raw.as_bytes())
                .map(|(key, value)| (key.into_owned(), value.into_owned()))
                .collect()
        })
        .unwrap_or_default();
    Seen {
        method: method.to_string(),
        path: uri.path().to_string(),
        query,
        body: serde_json::from_slice(body).unwrap_or(Value::Null),
        idempotency_key: header_text(headers, "idempotency-key"),
        bearer: header_text(headers, "authorization")
            .and_then(|value| value.strip_prefix("Bearer ").map(str::to_string)),
        user_agent: header_text(headers, "user-agent"),
    }
}

/// 其余所有请求：记下来；`/api/v1` 下面的要当前有效的访问令牌；然后回排好的回应
async fn any_call(
    State(shared): State<Shared>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let seen = seen_from(&method, &uri, &headers, &body);
    let mut mock = shared.lock().unwrap();
    let console = seen.path.starts_with("/api/v1/");
    let optional_public = matches!(
        seen.path.as_str(),
        "/api/v1/model-plaza" | "/api/v1/model-plaza/performance"
    );
    let authed = seen.bearer.is_some() && seen.bearer == mock.access;
    let route = format!("{} {}", seen.method, seen.path);
    mock.seen.push(seen.clone());
    if console && !authed && !(optional_public && seen.bearer.is_none()) {
        return respond(middleware_error(401, "INVALID_TOKEN"));
    }
    let reply = mock
        .replies
        .get_mut(&route)
        .and_then(VecDeque::pop_front)
        .unwrap_or_else(|| success(json!({})));
    respond(reply)
}

struct Harness {
    mock: Shared,
    account: RelayAccount,
    _dir: TempDir,
}

impl Harness {
    /// 起一个模拟网关并登录
    async fn signed_in() -> Self {
        let harness = Self::signed_out().await;
        let outcome = harness
            .account
            .login(LoginInput {
                email: "user@example.com".into(),
                password: "pw".into(),
                captcha_id: "cap_1".into(),
                captcha_answer: "GOOD".into(),
            })
            .await
            .unwrap();
        assert!(matches!(outcome, LoginOutcome::SignedIn { .. }));
        harness
    }

    async fn signed_out() -> Self {
        let mock = Shared::default();
        let app = Router::new()
            .route("/api/v1/auth/login", post(login))
            .route("/api/v1/auth/refresh", post(refresh))
            .fallback(any_call)
            .with_state(mock.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let dir = tempfile::tempdir().unwrap();
        let client = GatewayClient::new(&origin).unwrap();
        let host = client.host().to_string();
        let store = SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(MemoryStore::default())),
            host,
        );
        Self {
            mock,
            account: RelayAccount::new(client, store),
            _dir: dir,
        }
    }

    /// 给 `方法 路径` 排下一个回应
    fn script(&self, route: &str, reply: Reply) {
        let mut mock = self.mock.lock().unwrap();
        mock.replies
            .entry(route.to_string())
            .or_default()
            .push_back(reply);
    }

    fn seen(&self) -> Vec<Seen> {
        self.mock.lock().unwrap().seen.clone()
    }

    fn last(&self) -> Seen {
        self.seen().last().cloned().expect("the gateway saw a call")
    }

    fn access(&self) -> Option<String> {
        self.mock.lock().unwrap().access.clone()
    }

    async fn call(&self, name: &str, args: CallArgs) -> Result<Value, RelayError> {
        self.account.call(name, args).await
    }
}

fn pairs(items: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut sorted: Vec<(String, String)> = items
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    sorted.sort();
    sorted
}

fn call_args(path: &[(&str, &str)], query: &[(&str, &str)], body: Option<Value>) -> CallArgs {
    CallArgs {
        path: path
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
        query: pairs(query).into_iter().collect(),
        body,
        idempotency_key: None,
    }
}

fn keyed(args: CallArgs, key: &str) -> CallArgs {
    CallArgs {
        idempotency_key: Some(key.to_string()),
        ..args
    }
}

fn key_input(name: &str, custom_key: Option<&str>) -> CreateKeyInput {
    CreateKeyInput {
        name: name.into(),
        group_id: Some(3),
        group_ids: None,
        quota: None,
        expires_in_days: None,
        request_id: Some(KEY.into()),
        openai_default_service_tier: None,
        openai_default_fast_mode: None,
        custom_key: custom_key.map(str::to_string),
        ..CreateKeyInput::default()
    }
}

/// 白名单的新接口、幂等键
mod calls;
/// 自定义 Key、按 ID 测 Key
mod keys;
/// 首页统计、分组、Key 的新旧两种回应
mod payloads;
