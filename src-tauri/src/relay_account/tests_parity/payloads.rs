//! 首页统计、分组、Key：新网关的完整回应和旧网关的回应都要读得出来。

use super::*;

fn full_group() -> Value {
    json!({
        "id": 13, "name": "Codex", "description": "d", "platform": "openai",
        "rate_multiplier": 1.2, "subscription_type": "standard",
        "claude_code_only": true, "allow_messages_dispatch": true,
        "peak_rate_enabled": true, "peak_start": "09:00", "peak_end": "18:30",
        "peak_rate_multiplier": 1.5, "allow_image_generation": true,
        "fast_multiplier": 2.0, "rpm_limit": 60, "max_reasoning_effort": "high",
        "max_reasoning_effort_over_limit": "reject", "status": "active",
    })
}

#[test]
fn parity_groups_parse_new_and_old_payloads() {
    let group: RelayGroup = serde_json::from_value(full_group()).unwrap();
    assert!(group.peak_rate_enabled && group.allow_image_generation && group.claude_code_only);
    assert_eq!(
        (group.peak_start.as_str(), group.peak_end.as_str()),
        ("09:00", "18:30")
    );
    assert_eq!(group.peak_rate_multiplier, 1.5);
    assert_eq!(group.fast_multiplier, Some(2.0));
    assert_eq!(group.rpm_limit, 60);
    assert_eq!(group.max_reasoning_effort, "high");
    let sent = serde_json::to_value(&group).unwrap();
    for (field, value) in [
        ("peakRateEnabled", json!(true)),
        ("peakStart", json!("09:00")),
        ("peakEnd", json!("18:30")),
        ("peakRateMultiplier", json!(1.5)),
        ("allowImageGeneration", json!(true)),
        ("fastMultiplier", json!(2.0)),
        ("rpmLimit", json!(60)),
        ("maxReasoningEffort", json!("high")),
        ("claudeCodeOnly", json!(true)),
    ] {
        assert_eq!(sent[field], value, "{field}");
    }

    // 旧网关：没有这些字段，按「没有这个限制」算
    let old: RelayGroup = serde_json::from_value(json!({
        "id": 3, "name": "Claude", "platform": "anthropic", "rate_multiplier": 1.0,
    }))
    .unwrap();
    assert!(!old.peak_rate_enabled && !old.allow_image_generation && !old.claude_code_only);
    assert_eq!((old.peak_start.as_str(), old.peak_end.as_str()), ("", ""));
    assert_eq!(old.peak_rate_multiplier, 0.0);
    assert_eq!(old.fast_multiplier, None);
    assert_eq!(old.rpm_limit, 0);
    assert_eq!(old.max_reasoning_effort, "");
    assert_eq!(
        serde_json::to_value(&old).unwrap()["fastMultiplier"],
        Value::Null
    );
}

#[test]
fn parity_keys_parse_new_and_old_payloads() {
    let key: RelayApiKey = serde_json::from_value(json!({
        "id": 5, "key": API_KEY, "name": "mine", "status": "active", "group_id": 13,
        "quota": 10.0, "quota_used": 1.5,
        "rate_limit_5h": 1.0, "usage_5h": 0.1, "reset_5h_at": "2026-12-02T05:00:00Z",
        "rate_limit_1d": 2.0, "usage_1d": 0.2, "reset_1d_at": "2026-12-03T00:00:00Z",
        "rate_limit_7d": 3.0, "usage_7d": 0.3, "reset_7d_at": "2026-12-08T00:00:00Z",
        "created_at": "2026-11-01T08:00:00Z", "updated_at": "2026-11-02T08:00:00Z",
        "last_used_at": "2026-12-01T23:59:59Z", "last_used_ip": "203.0.113.7",
        "allowed_models": ["claude-sonnet-4-5", "gpt-5"],
        "group": full_group(),
    }))
    .unwrap();
    assert_eq!(key.created_at.as_deref(), Some("2026-11-01T08:00:00Z"));
    assert_eq!(key.last_used_at.as_deref(), Some("2026-12-01T23:59:59Z"));
    assert_eq!(key.last_used_ip.as_deref(), Some("203.0.113.7"));
    assert_eq!(key.reset_5h_at.as_deref(), Some("2026-12-02T05:00:00Z"));
    assert_eq!(key.reset_1d_at.as_deref(), Some("2026-12-03T00:00:00Z"));
    assert_eq!(key.reset_7d_at.as_deref(), Some("2026-12-08T00:00:00Z"));
    assert_eq!(key.allowed_models, vec!["claude-sonnet-4-5", "gpt-5"]);
    assert_eq!(key.group.as_ref().map(|group| group.rpm_limit), Some(60));
    let sent = serde_json::to_value(&key).unwrap();
    for (field, value) in [
        ("createdAt", "2026-11-01T08:00:00Z"),
        ("lastUsedAt", "2026-12-01T23:59:59Z"),
        ("lastUsedIp", "203.0.113.7"),
        ("reset1dAt", "2026-12-03T00:00:00Z"),
        ("reset7dAt", "2026-12-08T00:00:00Z"),
    ] {
        assert_eq!(sent[field], json!(value), "{field}");
    }
    assert_eq!(sent["allowedModels"], json!(["claude-sonnet-4-5", "gpt-5"]));

    // 没用过的 Key（网关给 null）和旧网关（不给）都读得出来
    for payload in [
        json!({"id": 6, "key": API_KEY, "last_used_at": null, "last_used_ip": null}),
        json!({"id": 6, "key": API_KEY, "name": "old", "status": "active"}),
    ] {
        let old: RelayApiKey = serde_json::from_value(payload).unwrap();
        assert_eq!(old.created_at, None);
        assert_eq!(old.last_used_at, None);
        assert_eq!(old.last_used_ip, None);
        assert_eq!(old.reset_1d_at, None);
        assert_eq!(old.reset_7d_at, None);
    }
}

#[test]
fn parity_keys_keep_ip_rules_and_concurrency_limit() {
    let key: RelayApiKey = serde_json::from_value(json!({
        "id": 5, "key": API_KEY, "name": "mine", "status": "active",
        "ip_whitelist": ["203.0.113.8", "10.0.0.0/24"], "ip_blacklist": ["198.51.100.0/24"],
        "concurrency_limit": 3, "current_concurrency": 1,
    }))
    .unwrap();
    assert_eq!(key.ip_whitelist, vec!["203.0.113.8", "10.0.0.0/24"]);
    assert_eq!(key.ip_blacklist, vec!["198.51.100.0/24"]);
    assert_eq!(key.concurrency_limit, 3);
    let sent = serde_json::to_value(&key).unwrap();
    assert_eq!(sent["ipWhitelist"], json!(["203.0.113.8", "10.0.0.0/24"]));
    assert_eq!(sent["ipBlacklist"], json!(["198.51.100.0/24"]));
    assert_eq!(sent["concurrencyLimit"], json!(3));
    // 日志里不出现 IP
    assert!(!format!("{key:?}").contains("203.0.113.8"));

    // 网关没设时给 null；旧网关不给：都按空名单、0（不额外限制）
    for payload in [
        json!({"id": 6, "key": API_KEY, "ip_whitelist": null, "ip_blacklist": null,
               "concurrency_limit": null}),
        json!({"id": 6, "key": API_KEY, "name": "old", "status": "active"}),
    ] {
        let old: RelayApiKey = serde_json::from_value(payload).unwrap();
        assert!(old.ip_whitelist.is_empty() && old.ip_blacklist.is_empty());
        assert_eq!(old.concurrency_limit, 0);
        let sent = serde_json::to_value(&old).unwrap();
        assert_eq!(sent["ipWhitelist"], json!([]));
        assert_eq!(sent["ipBlacklist"], json!([]));
        assert_eq!(sent["concurrencyLimit"], json!(0));
    }
}

#[test]
fn parity_dashboard_parses_new_and_old_payloads() {
    let stats: DashboardStats = serde_json::from_value(json!({
        "balance": 12.5, "available_balance": 13.5, "active_temporary_balance": 1.0,
        "total_api_keys": 4, "active_api_keys": 3,
        "total_requests": 1000, "total_input_tokens": 11, "total_output_tokens": 12,
        "total_cache_creation_tokens": 13, "total_cache_read_tokens": 14, "total_tokens": 50,
        "total_cost": 9.5, "total_actual_cost": 8.5,
        "today_requests": 100, "today_input_tokens": 1, "today_output_tokens": 2,
        "today_cache_creation_tokens": 3, "today_cache_read_tokens": 4, "today_tokens": 10,
        "today_cost": 0.95, "today_actual_cost": 0.85,
        "average_duration_ms": 1234.5, "rpm": 7, "tpm": 890,
        "by_platform": [
            {"platform": "openai", "total_requests": 600, "total_tokens": 30,
             "total_actual_cost": 5.0, "today_requests": 60, "today_tokens": 6,
             "today_actual_cost": 0.5},
            {"platform": "anthropic"},
        ],
        "usage_discount_ranks": [
            {"group_id": 18, "day": "2026-12-20", "rank": 3,
             "chart": {"top_percent": 5, "own_bin": 9, "bars": [1, 2, 3], "points": [10, 20]}},
        ],
        "yesterday_site_rank": {"day": "2026-12-20", "rank": 12},
    }))
    .unwrap();
    assert_eq!((stats.today_requests, stats.total_requests), (100, 1000));
    assert_eq!((stats.today_cost, stats.today_actual_cost), (0.95, 0.85));
    assert_eq!((stats.total_cost, stats.total_actual_cost), (9.5, 8.5));
    assert_eq!(
        (
            stats.today_input_tokens,
            stats.today_output_tokens,
            stats.today_cache_creation_tokens,
            stats.today_cache_read_tokens,
            stats.today_tokens,
        ),
        (1, 2, 3, 4, 10)
    );
    assert_eq!(
        (
            stats.total_input_tokens,
            stats.total_output_tokens,
            stats.total_cache_creation_tokens,
            stats.total_cache_read_tokens,
            stats.total_tokens,
        ),
        (11, 12, 13, 14, 50)
    );
    assert_eq!(
        (stats.rpm, stats.tpm, stats.average_duration_ms),
        (7, 890, 1234.5)
    );
    assert_eq!(stats.by_platform.len(), 2);
    assert_eq!(stats.by_platform[0].platform, "openai");
    assert_eq!(stats.by_platform[0].today_actual_cost, 0.5);
    assert_eq!(stats.by_platform[1].total_requests, 0);
    let sent = serde_json::to_value(&stats).unwrap();
    for (field, value) in [
        ("totalRequests", json!(1000)),
        ("todayCost", json!(0.95)),
        ("totalCost", json!(9.5)),
        ("todayInputTokens", json!(1)),
        ("todayCacheCreationTokens", json!(3)),
        ("totalCacheReadTokens", json!(14)),
        ("totalTokens", json!(50)),
        ("averageDurationMs", json!(1234.5)),
        ("rpm", json!(7)),
        ("tpm", json!(890)),
    ] {
        assert_eq!(sent[field], value, "{field}");
    }
    assert_eq!(sent["byPlatform"][0]["todayActualCost"], json!(0.5));
    assert_eq!(sent["byPlatform"][0]["totalTokens"], json!(30));
    assert_eq!(stats.usage_discount_ranks.len(), 1);
    assert_eq!(stats.usage_discount_ranks[0].group_id, 18);
    assert_eq!(stats.usage_discount_ranks[0].rank, 3);
    assert_eq!(
        stats.usage_discount_ranks[0]
            .chart
            .as_ref()
            .map(|c| c.top_percent),
        Some(5)
    );
    assert_eq!(stats.yesterday_site_rank.as_ref().map(|r| r.rank), Some(12));
    assert_eq!(sent["usageDiscountRanks"][0]["groupId"], json!(18));
    assert_eq!(
        sent["usageDiscountRanks"][0]["chart"]["topPercent"],
        json!(5)
    );
    assert_eq!(sent["yesterdaySiteRank"]["rank"], json!(12));

    // 旧网关只有这几项；`by_platform` 是 null 的也读得出来
    for payload in [
        json!({"balance": 1.0, "available_balance": 1.0, "today_requests": 2,
               "today_actual_cost": 0.1, "total_actual_cost": 0.2}),
        json!({"balance": 1.0, "available_balance": 1.0, "today_requests": 2,
               "today_actual_cost": 0.1, "total_actual_cost": 0.2, "by_platform": null}),
    ] {
        let old: DashboardStats = serde_json::from_value(payload).unwrap();
        assert_eq!((old.today_requests, old.today_actual_cost), (2, 0.1));
        assert_eq!(
            (old.total_requests, old.total_cost, old.today_cost),
            (0, 0.0, 0.0)
        );
        assert_eq!(
            (old.today_tokens, old.total_tokens, old.rpm, old.tpm),
            (0, 0, 0, 0)
        );
        assert!(old.by_platform.is_empty());
    }
}

#[tokio::test]
async fn parity_typed_calls_read_the_new_fields_from_the_gateway() {
    let h = Harness::signed_in().await;
    h.script(
        "GET /api/v1/groups/available",
        success(json!([full_group()])),
    );
    let groups = h.account.groups().await.unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].max_reasoning_effort, "high");

    let stats = json!({"today_requests": 3, "today_cost": 0.5, "rpm": 2,
                       "by_platform": [{"platform": "gemini", "today_requests": 3}]});
    h.script("GET /api/v1/usage/dashboard/stats", success(stats));
    let stats = h.account.dashboard().await.unwrap();
    assert_eq!(
        (stats.today_requests, stats.today_cost, stats.rpm),
        (3, 0.5, 2)
    );
    assert_eq!(stats.by_platform[0].platform, "gemini");

    let keys = json!({"items": [{"id": 5, "key": API_KEY, "last_used_ip": "203.0.113.7",
                                 "created_at": "2026-11-01T08:00:00Z"}], "total": 1});
    h.script("GET /api/v1/keys", success(keys));
    let keys = h.account.keys().await.unwrap();
    assert_eq!(keys[0].last_used_ip.as_deref(), Some("203.0.113.7"));
    assert_eq!(keys[0].created_at.as_deref(), Some("2026-11-01T08:00:00Z"));
}
