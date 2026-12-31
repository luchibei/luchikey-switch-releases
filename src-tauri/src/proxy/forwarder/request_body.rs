//! Outbound request body rewrites that do not depend on forwarder state.

use super::*;

/// Own the parsed request on its first attempt. Keep the already-read wire bytes
/// for lazy reconstruction after an error instead of cloning the JSON tree on
/// every successful request. Before forwarding, handlers only rewrite `model`
/// (Stack resolution); remember that resolved value for retries as well.
pub struct ForwardBody {
    first: Option<Value>,
    bytes: Bytes,
    model: Option<Value>,
    #[cfg(test)]
    pub(super) replay_count: Arc<std::sync::atomic::AtomicUsize>,
}

impl ForwardBody {
    pub fn from_parsed(body: Value, bytes: Bytes) -> Self {
        let model = body.get("model").cloned();
        Self {
            first: Some(body),
            bytes,
            model,
            #[cfg(test)]
            replay_count: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        }
    }

    pub(super) fn initial(&self) -> &Value {
        self.first.as_ref().expect("initial body has not been sent")
    }

    /// Borrow the already-read client wire bytes when non-empty.
    pub(super) fn raw_bytes(&self) -> Option<&Bytes> {
        (!self.bytes.is_empty()).then_some(&self.bytes)
    }

    pub(super) fn replay(&self) -> Result<Value, ProxyError> {
        #[cfg(test)]
        self.replay_count
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut body: Value = if self.bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&self.bytes)
                .map_err(|e| ProxyError::Internal(format!("Failed to replay request body: {e}")))?
        };
        if let Some(model) = &self.model {
            body["model"] = model.clone();
        }
        Ok(body)
    }

    pub(super) fn next(&mut self) -> Result<Value, ProxyError> {
        self.first.take().map(Ok).unwrap_or_else(|| self.replay())
    }
}

/// All rectifiers for one provider share a single, lazily prepared replay.
pub(super) struct RetryBody<'a> {
    forwarder: &'a RequestForwarder,
    original: &'a ForwardBody,
    attempt: &'a Attempt<'a>,
    prepared: Option<Value>,
}

impl<'a> RetryBody<'a> {
    pub(super) fn new(
        forwarder: &'a RequestForwarder,
        original: &'a ForwardBody,
        attempt: &'a Attempt<'a>,
    ) -> Self {
        Self {
            forwarder,
            original,
            attempt,
            prepared: None,
        }
    }

    pub(super) fn get(&mut self) -> Result<&mut Value, ProxyError> {
        if self.prepared.is_none() {
            let mut body = self.original.replay()?;
            self.forwarder
                .prepare_provider_body(&mut body, self.attempt);
            self.prepared = Some(body);
        }
        Ok(self
            .prepared
            .as_mut()
            .expect("retry body has been prepared"))
    }
}

/// Shared request pipeline after native Responses transport selection.
/// Normalize standalone receipts for third parties before the strict-Grok gate.
pub(super) fn apply_native_responses_request_compat(
    provider: &Provider,
    body: &mut Value,
    keep_resolved_model: bool,
) -> Result<bool, ProxyError> {
    let mut changed = !crate::proxy::providers::is_codex_official_provider(provider)
        && crate::proxy::providers::transform_codex_responses_xai_sanitize::rewrite_xai_call_id_less_tool_outputs(body);
    if changed {
        log::info!(
            "[Codex] Rewrote function_call_output items without call_id for native Responses upstream (provider={})",
            provider.id
        );
    }
    // Namespace flattening and the xAI sanitizers are gated independently:
    // a non-xAI route can need flattening alone (OpenCode-routed Muse,
    // #10431) and must not receive xAI model remapping / schema stripping.
    let outbound_model = body
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_string);
    if crate::proxy::providers::provider_needs_responses_namespace_flatten(
        provider,
        outbound_model.as_deref(),
    )
        && crate::proxy::providers::transform_codex_responses_namespace::flatten_request_namespaces(
            body,
        )?
    {
        changed = true;
        log::debug!(
            "[Codex] Flattened namespace tools for native Responses upstream (provider={})",
            provider.id
        );
    }
    if crate::proxy::providers::provider_needs_xai_responses_sanitize(
        provider,
        outbound_model.as_deref(),
    ) {
        // Copilot already resolved against its live catalog; never replace that
        // model with the card default. Direct xAI keeps its existing fallback.
        let upstream_model = if keep_resolved_model || provider.is_github_copilot() {
            None
        } else {
            crate::proxy::providers::codex_provider_upstream_model(provider)
        };
        changed |= crate::proxy::providers::transform_codex_responses_xai_sanitize::apply_xai_native_responses_request_compat(
            body,
            &provider.id,
            upstream_model.as_deref(),
            &provider.settings_config,
        );
    }
    Ok(changed)
}

pub(super) const CLAUDE_CODE_SYSTEM_IDENTITY: &str =
    "You are Claude Code, Anthropic's official CLI for Claude.";

/// Insert the Claude Code identity as the first line before the `system` field in
/// the Anthropic request body.
///
/// Anthropic subscription/OAuth plans require the first system block to be exactly
/// this identity line. After conversion `system` is a string (from Codex
/// instructions); normalize it into an array here: [identity line, original system...].
pub(super) fn prepend_claude_code_system_prompt(body: &mut Value) {
    let identity = serde_json::json!({ "type": "text", "text": CLAUDE_CODE_SYSTEM_IDENTITY });
    let mut blocks: Vec<Value> = vec![identity];
    match body.get("system") {
        Some(Value::String(existing)) if !existing.is_empty() => {
            blocks.push(serde_json::json!({ "type": "text", "text": existing }));
        }
        Some(Value::Array(existing)) => {
            // Idempotent: skip re-injection if the first block is already the identity line.
            if existing
                .first()
                .and_then(|b| b.get("text"))
                .and_then(|t| t.as_str())
                == Some(CLAUDE_CODE_SYSTEM_IDENTITY)
            {
                return;
            }
            blocks.extend(existing.iter().cloned());
        }
        _ => {}
    }
    body["system"] = Value::Array(blocks);
}

/// Codex 只对内置 openai 发的字段（`output.encrypted_content`、
/// `internal_chat_message_metadata_passthrough` 等，见
/// `strip_codex_openai_only_request_fields`）只有 ChatGPT 后端认。第三方与本地原生
/// Responses 网关收到会把整条请求 400 掉（#9042）。官方卡和 ChatGPT 托管账号那条路逐字节
/// 不变；转 Chat / Anthropic 的路径重新组装请求，本来就不带这些字段。
pub(super) fn should_strip_codex_openai_only_fields(
    app_type: &AppType,
    provider: &Provider,
    codex_responses_to_chat: bool,
    codex_responses_to_anthropic: bool,
    codex_responses_to_gemini_native: bool,
) -> bool {
    matches!(app_type, AppType::Codex)
        && !codex_responses_to_chat
        && !codex_responses_to_anthropic
        && !codex_responses_to_gemini_native
        && !crate::proxy::providers::is_codex_official_provider(provider)
        && !provider.is_codex_oauth()
}

/// Prompt caching is part of the Codex→Anthropic protocol bridge rather than an
/// optional Bedrock optimizer. Codex requests do not contain Anthropic
/// `cache_control`, so keep bridge caching on by default while still honoring the
/// dedicated cache-injection switch. Injected breakpoints always use Anthropic's
/// standard 5-minute TTL.
pub(super) fn codex_anthropic_cache_config(config: &OptimizerConfig) -> OptimizerConfig {
    OptimizerConfig {
        enabled: true,
        thinking_optimizer: false,
        cache_injection: config.cache_injection,
    }
}

pub(super) fn apply_local_proxy_body_overrides(
    body: &mut Value,
    overrides: &LocalProxyRequestOverrides,
) -> bool {
    let Some(override_body) = overrides.body.as_ref() else {
        return false;
    };

    if !override_body.is_object() {
        log::warn!("[LocalProxyOverrides] Ignoring body override because it is not an object");
        return false;
    }

    merge_json_override(body, override_body)
}

pub(super) fn merge_json_override(target: &mut Value, patch: &Value) -> bool {
    merge_json_override_inner(target, patch, true)
}

pub(super) fn merge_json_override_inner(
    target: &mut Value,
    patch: &Value,
    is_top_level: bool,
) -> bool {
    match (target, patch) {
        (Value::Object(target_map), Value::Object(patch_map)) => {
            let mut changed = false;
            for (key, patch_value) in patch_map {
                if is_top_level && key == "stream" {
                    log::warn!(
                        "[LocalProxyOverrides] Ignoring body override for protected field: stream"
                    );
                    continue;
                }
                match target_map.get_mut(key) {
                    Some(target_value) => {
                        changed |= merge_json_override_inner(target_value, patch_value, false);
                    }
                    None => {
                        target_map.insert(key.clone(), patch_value.clone());
                        changed = true;
                    }
                }
            }
            changed
        }
        (target_value, patch_value) => {
            if target_value == patch_value {
                false
            } else {
                *target_value = patch_value.clone();
                true
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PrivateParamScope {
    Normal,
    SchemaNameMap,
    UserData,
}

fn matches_schema_name_map(key: &str) -> bool {
    matches!(
        key,
        "properties" | "patternProperties" | "definitions" | "$defs"
    )
}

fn is_tool_argument_key(key: &str, is_tool_use: bool, has_name: bool) -> bool {
    match key {
        "input" => is_tool_use,
        "args" | "arguments" => has_name,
        _ => false,
    }
}

fn has_private_params_in_scope(value: &Value, scope: PrivateParamScope) -> bool {
    if scope == PrivateParamScope::UserData {
        return false;
    }
    match value {
        Value::Object(map) => {
            let is_tool_use = map
                .get("type")
                .and_then(Value::as_str)
                .is_some_and(|kind| kind.ends_with("tool_use"));
            let has_name = map.contains_key("name");
            for (key, val) in map {
                if key.starts_with('_') && scope != PrivateParamScope::SchemaNameMap {
                    return true;
                }
                let child_scope = if matches_schema_name_map(key) {
                    PrivateParamScope::SchemaNameMap
                } else if is_tool_argument_key(key, is_tool_use, has_name) {
                    PrivateParamScope::UserData
                } else {
                    PrivateParamScope::Normal
                };
                if has_private_params_in_scope(val, child_scope) {
                    return true;
                }
            }
            false
        }
        Value::Array(items) => items
            .iter()
            .any(|item| has_private_params_in_scope(item, scope)),
        _ => false,
    }
}

/// Zero-allocation read-only check mirroring `body_filter::filter_private_params_with_whitelist(_, &[])`.
pub(super) fn has_private_params(value: &Value) -> bool {
    has_private_params_in_scope(value, PrivateParamScope::Normal)
}

fn is_fully_sorted(value: &Value) -> bool {
    match value {
        Value::Object(map) => {
            (map.len() <= 1 || map.keys().is_sorted()) && map.values().all(is_fully_sorted)
        }
        Value::Array(items) => items.iter().all(is_fully_sorted),
        _ => true,
    }
}

pub(super) fn prepare_upstream_request_body(mut request_body: Value) -> Value {
    if has_private_params(&request_body) {
        request_body = filter_private_params_with_whitelist(request_body, &[]);
    }
    if !is_fully_sorted(&request_body) {
        request_body = canonicalize_value(request_body);
    }
    request_body
}

/// Fast raw-JSON prefilter for `has_private_params`: in valid RFC 8259 JSON,
/// an object key starting with `_` must begin with `b"\"_"` or a unicode escape `b"\"\\u"`.
/// When neither sequence appears in the unmodified wire bytes, the parsed tree cannot contain
/// any `_`-prefixed private parameters, skipping full multi-MiB `IndexMap` DOM traversal.
#[inline]
fn raw_bytes_may_contain_private_param_key(raw: &[u8]) -> bool {
    raw.windows(2).any(|w| w == b"\"_") || raw.windows(3).any(|w| w == b"\"\\u")
}

/// Prepare the request body for outbound forwarding, returning `Some(raw_bytes)`
/// when a native passthrough request received zero semantic edits and contains
/// no `_`-prefixed private parameters (allowing zero-copy wire reuse without
/// full-tree sorting or re-serialization).
pub(super) fn prepare_upstream_request_body_or_passthrough(
    request_body: Value,
    unmodified_raw_bytes: Option<&Bytes>,
) -> (Value, Option<Bytes>) {
    if let Some(raw_bytes) = unmodified_raw_bytes {
        if !raw_bytes.is_empty()
            && (!raw_bytes_may_contain_private_param_key(raw_bytes)
                || !has_private_params(&request_body))
        {
            return (request_body, Some(raw_bytes.clone()));
        }
    }
    (prepare_upstream_request_body(request_body), None)
}

/// Encode the finalized request body into `UpstreamBody`, reusing zero-copy
/// `passthrough_bytes` whenever available and skipping body encoding on GET/HEAD.
pub(super) fn encode_upstream_request_body(
    body: &Value,
    passthrough_bytes: Option<Bytes>,
    skip_body_for_method: bool,
) -> Result<send::UpstreamBody, ProxyError> {
    if skip_body_for_method {
        return Ok(send::UpstreamBody::Owned(Vec::new()));
    }
    if let Some(raw_bytes) = passthrough_bytes {
        return Ok(send::UpstreamBody::Shared(raw_bytes));
    }
    serde_json::to_vec(body)
        .map(send::UpstreamBody::Owned)
        .map_err(|e| ProxyError::Internal(format!("Failed to serialize request body: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unmodified_passthrough_reuses_raw_bytes_without_sorting_or_reserializing() {
        // Deliberately unsorted keys + whitespace so any sort/re-serialization would change bytes.
        let raw_text =
            r#"{ "z_model": "gpt-5.4", "a_input": [ { "role": "user", "content": "hi" } ] }"#;
        let raw_bytes = Bytes::from_static(raw_text.as_bytes());
        let raw_ptr = raw_bytes.as_ptr();
        let parsed: Value = serde_json::from_slice(&raw_bytes).unwrap();

        let (final_val, passthrough) =
            prepare_upstream_request_body_or_passthrough(parsed, Some(&raw_bytes));
        let wire = encode_upstream_request_body(&final_val, passthrough, false).unwrap();
        match wire {
            send::UpstreamBody::Shared(shared) => {
                assert_eq!(shared.as_ptr(), raw_ptr, "must zero-copy share raw_bytes");
                assert_eq!(shared.as_ref(), raw_text.as_bytes());
            }
            send::UpstreamBody::Owned(_) => panic!("expected zero-copy Shared body"),
        }
        assert_eq!(final_val["z_model"], "gpt-5.4");
    }

    #[test]
    fn passthrough_with_private_param_still_strips_and_canonicalizes() {
        let raw_text = r#"{"z":1,"_secret":"drop","a":2,"tools":[{"name":"t","parameters":{"properties":{"_id":{"type":"string"}}}}]}"#;
        let raw_bytes = Bytes::from_static(raw_text.as_bytes());
        let parsed: Value = serde_json::from_slice(&raw_bytes).unwrap();

        let (final_val, passthrough) =
            prepare_upstream_request_body_or_passthrough(parsed, Some(&raw_bytes));
        assert!(passthrough.is_none());
        let wire = encode_upstream_request_body(&final_val, passthrough, false).unwrap();
        assert!(final_val.get("_secret").is_none());
        assert!(final_val["tools"][0]["parameters"]["properties"]
            .get("_id")
            .is_some());
        match wire {
            send::UpstreamBody::Owned(bytes) => {
                let s = String::from_utf8(bytes).unwrap();
                assert!(!s.contains("_secret"));
                assert!(s.contains("\"_id\""));
                // Canonical sorted order preserved when fallback path runs.
                assert!(s.starts_with(r#"{"a":2,"tools":"#));
            }
            send::UpstreamBody::Shared(_) => {
                panic!("private param must force filtering and re-serialization")
            }
        }
    }

    #[test]
    fn has_private_params_exempts_schema_property_maps_and_tool_arguments() {
        let exempt = json!({
            "tools": [{
                "name": "lookup",
                "input_schema": {
                    "properties": { "_id": { "type": "string" } }
                }
            }],
            "messages": [{
                "role": "assistant",
                "content": [{
                    "type": "tool_use",
                    "name": "mcp__find",
                    "input": { "_id": "abc", "__typename": "Row" }
                }]
            }],
            "contents": [{ "parts": [{ "functionCall": { "name": "f", "args": { "_id": "g" } } }] }]
        });
        assert!(!has_private_params(&exempt));

        let non_exempt = json!({
            "tools": [{
                "name": "lookup",
                "input_schema": {
                    "properties": { "_id": { "type": "string", "_private_note": "drop" } }
                }
            }]
        });
        assert!(has_private_params(&non_exempt));
    }

    #[test]
    fn modified_body_canonicalizes_and_get_head_skips_wire_body() {
        let parsed = json!({"z": 1, "a": 2});
        let (prepared, passthrough) =
            prepare_upstream_request_body_or_passthrough(parsed.clone(), None);
        let wire = encode_upstream_request_body(&prepared, passthrough, false).unwrap();
        match wire {
            send::UpstreamBody::Owned(bytes) => {
                assert_eq!(bytes, br#"{"a":2,"z":1}"#);
            }
            send::UpstreamBody::Shared(_) => panic!("modified body must serialize"),
        }

        let raw = Bytes::from_static(br#"{"z":1,"a":2}"#);
        let (prepared_get, passthrough_get) =
            prepare_upstream_request_body_or_passthrough(parsed, Some(&raw));
        let empty_wire =
            encode_upstream_request_body(&prepared_get, passthrough_get, true).unwrap();
        assert_eq!(empty_wire.len(), 0);
    }

    #[test]
    fn raw_bytes_private_param_prefilter_handles_clean_and_unicode_escaped_underscore_keys() {
        let clean = br#"{"model":"claude-sonnet-4","messages":[{"role":"user","content":"a_b"}]}"#;
        assert!(!raw_bytes_may_contain_private_param_key(clean));

        let direct_private = br#"{"model":"claude-sonnet-4","_debug":true}"#;
        assert!(raw_bytes_may_contain_private_param_key(direct_private));

        // JSON unicode-escaped leading `_` (`\u005fsecret`) must NOT bypass private param filtering!
        let escaped_private = Bytes::from_static(br#"{"z":1,"\u005fsecret":"drop","a":2}"#);
        assert!(raw_bytes_may_contain_private_param_key(&escaped_private));
        let parsed: Value = serde_json::from_slice(&escaped_private).unwrap();
        let (final_val, passthrough) =
            prepare_upstream_request_body_or_passthrough(parsed, Some(&escaped_private));
        assert!(passthrough.is_none());
        assert!(final_val.get("_secret").is_none());
    }
}
