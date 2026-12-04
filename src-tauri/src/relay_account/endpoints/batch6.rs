//! 第 6 批（和网页控制台对齐）：抽奖、充值优惠券、通道监控 V2 的筛选项、分表和用户排行、
//! 鹈鹕作品原文、流量统计。路径照线上网关（334db3191）的路由；检查规则和别的批一样，见上一层。

use reqwest::Method;

use super::{
    endpoint, keyed_endpoint, large_endpoint, Access, Body, Endpoint, Idempotency,
    LARGE_RESPONSE_BYTES, MONITOR_V2_SNAPSHOT_QUERY, NO_QUERY,
};

/// 抽奖记录：分页（每页最多 1000）+ 按奖池筛选
const LOTTERY_RECORDS_QUERY: &[&str] = &["page", "page_size", "pool_id"];
/// 我的优惠券：分页（每页最多 100）+ 状态（`available`、`reserved`、`used`、`expired`、`revoked`）
const COUPON_LIST_QUERY: &[&str] = &["page", "page_size", "status"];
/// 优惠券使用记录：分页 + 状态（`reserved`、`released`、`used`、`conflict`、`honored`）+ 搜索
const COUPON_USAGE_QUERY: &[&str] = &["page", "page_size", "status", "search"];
/// 流量统计：时间段（`period` = day / week / month / year，`date` = 其中一天）、看什么
/// （`view` = all / summary / details）、按 Key 筛选、翻页（`cursor` 和 `page` 二选一）。
/// 网关还认一个 `user_id`，那是管理员用的，不放行。
const TRAFFIC_QUERY: &[&str] = &[
    "period",
    "date",
    "view",
    "cursor",
    "api_key_id",
    "page",
    "page_size",
];
/// 流量统计里能筛的 Key（含已删除的）：按名字搜
const TRAFFIC_KEYS_QUERY: &[&str] = &["q"];
/// 通道监控 V2 的筛选项、按模型、按错误类别、用户排行，筛选参数和快照一样
const MONITOR_V2_FILTER_QUERY: &[&str] = MONITOR_V2_SNAPSHOT_QUERY;

pub(super) static ENDPOINTS: &[Endpoint] = &[
    // 抽奖（网关没开抽奖时奖池列表是空的，别的回 403 LOTTERY_DISABLED）
    endpoint(
        "lottery.pools",
        Method::GET,
        "/lottery/pools",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 抽一次。必须带幂等键：同一个键重试拿到的是同一次抽奖的结果，不会多扣一张券
    keyed_endpoint(
        "lottery.draw",
        Method::POST,
        "/lottery/pools/{id}/draw",
        NO_QUERY,
        Body::None,
        Access::User,
        Idempotency::Required,
    ),
    endpoint(
        "lottery.records",
        Method::GET,
        "/lottery/records",
        LOTTERY_RECORDS_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "lottery.invite",
        Method::GET,
        "/lottery/pools/{id}/invite",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 认领邀请：网关凭浏览器里的访客 Cookie 认人；软件里没有这个 Cookie，调了也只是回成功
    endpoint(
        "lottery.claimInvitation",
        Method::POST,
        "/lottery/invitations/claim",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 充值优惠券（下单时在 `payment.createOrder` 的请求体里带 `coupon_id`）
    endpoint(
        "payment.coupons",
        Method::GET,
        "/payment/coupons",
        COUPON_LIST_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.couponQuote",
        Method::POST,
        "/payment/coupons/{id}/quote",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "payment.couponUsage",
        Method::GET,
        "/payment/coupons/usage",
        COUPON_USAGE_QUERY,
        Body::None,
        Access::User,
    ),
    // 通道监控 V2：筛选项、按模型、按错误类别
    endpoint(
        "monitor.v2Dimensions",
        Method::GET,
        "/channel-monitor-v2/dimensions",
        MONITOR_V2_FILTER_QUERY,
        Body::None,
        Access::User,
    ),
    large_endpoint(
        "monitor.v2Models",
        Method::GET,
        "/channel-monitor-v2/models",
        MONITOR_V2_FILTER_QUERY,
        Body::None,
        Access::User,
        LARGE_RESPONSE_BYTES,
    ),
    endpoint(
        "monitor.v2Errors",
        Method::GET,
        "/channel-monitor-v2/errors",
        MONITOR_V2_FILTER_QUERY,
        Body::None,
        Access::User,
    ),
    // 用户排行：前 10 名加本人（别人匿名），最多 11 行；网关另限每人 10 秒 30 次
    endpoint(
        "monitor.v2Users",
        Method::GET,
        "/channel-monitor-v2/users",
        MONITOR_V2_FILTER_QUERY,
        Body::None,
        Access::User,
    ),
    // 鹈鹕作品原文：网关存的原文最大 2 MiB，JSON 转义后最多膨胀到 6 倍
    large_endpoint(
        "pelican.item",
        Method::GET,
        "/pelican-showcase/items/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
        LARGE_RESPONSE_BYTES,
    ),
    // 流量统计（和用量那一组接口共用限流）
    endpoint(
        "usage.traffic",
        Method::GET,
        "/usage/traffic",
        TRAFFIC_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "usage.trafficKeys",
        Method::GET,
        "/usage/traffic/keys",
        TRAFFIC_KEYS_QUERY,
        Body::None,
        Access::User,
    ),
];

#[cfg(test)]
mod tests {
    use reqwest::Method;
    use serde_json::json;

    use super::super::tests::{args, build, refused};
    use super::super::tests_idempotency::{keyed, refused_for};
    use super::super::{CallArgs, LARGE_RESPONSE_BYTES, MAX_QUERY_VALUE_CHARS};

    const KEY: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

    fn pairs(query: &[(&str, &str)]) -> Vec<(String, String)> {
        let mut sorted: Vec<(String, String)> = query
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        sorted.sort();
        sorted
    }

    #[test]
    fn lottery_calls_take_their_parameters_and_nothing_else() {
        let pools = build("lottery.pools", CallArgs::default()).unwrap();
        assert_eq!(
            (pools.method, pools.path.as_str()),
            (Method::GET, "/lottery/pools")
        );
        refused(build("lottery.pools", args(&[], &[("page", "1")], None)));

        let records_query = [("page", "2"), ("page_size", "10"), ("pool_id", "3")];
        let records = build("lottery.records", args(&[], &records_query, None)).unwrap();
        assert_eq!(records.path, "/lottery/records");
        assert_eq!(records.query, pairs(&records_query));
        refused(build(
            "lottery.records",
            args(&[], &[("user_id", "1")], None),
        ));

        let invite = build("lottery.invite", args(&[("id", "3")], &[], None)).unwrap();
        assert_eq!(
            (invite.method, invite.path.as_str()),
            (Method::GET, "/lottery/pools/3/invite")
        );
        for id in ["", "0", "03", "-1", "abc", "3/draw", "3?x=1"] {
            refused(build("lottery.invite", args(&[("id", id)], &[], None)));
        }
        refused(build("lottery.invite", CallArgs::default()));

        let claim = build("lottery.claimInvitation", CallArgs::default()).unwrap();
        assert_eq!(
            (claim.method, claim.path.as_str(), claim.body),
            (Method::POST, "/lottery/invitations/claim", None)
        );
        refused(build(
            "lottery.claimInvitation",
            args(&[], &[], Some(json!({"visitor": "x"}))),
        ));
        refused_for(
            build("lottery.claimInvitation", keyed(CallArgs::default(), KEY)),
            "IDEMPOTENCY_KEY_NOT_ALLOWED",
        );
    }

    #[test]
    fn a_draw_needs_a_pool_and_an_idempotency_key() {
        let pool = || args(&[("id", "7")], &[], None);
        let draw = build(
            "lottery.draw",
            keyed(pool(), "0F8FAD5B-D9CB-469F-A165-70867728950E"),
        )
        .unwrap();
        assert_eq!(
            (draw.method, draw.path.as_str(), draw.body),
            (Method::POST, "/lottery/pools/7/draw", None)
        );
        assert_eq!(draw.idempotency_key.as_deref(), Some(KEY));
        assert!(draw.query.is_empty());

        // 没带键、键的写法不对：都不发
        refused_for(build("lottery.draw", pool()), "IDEMPOTENCY_KEY_REQUIRED");
        for bad in ["", "draw-1", "0f8fad5b-d9cb-469f-a165-70867728950", "1234"] {
            refused_for(
                build("lottery.draw", keyed(pool(), bad)),
                "IDEMPOTENCY_KEY_INVALID",
            );
        }
        // 奖池号不对、带了请求体或查询参数
        for id in ["", "0", "07", "7/../8", "x"] {
            refused(build(
                "lottery.draw",
                keyed(args(&[("id", id)], &[], None), KEY),
            ));
        }
        refused(build("lottery.draw", keyed(CallArgs::default(), KEY)));
        refused(build(
            "lottery.draw",
            keyed(args(&[("id", "7")], &[], Some(json!({}))), KEY),
        ));
        refused(build(
            "lottery.draw",
            keyed(args(&[("id", "7")], &[("times", "10")], None), KEY),
        ));
    }

    #[test]
    fn coupon_calls_take_their_parameters_and_nothing_else() {
        let list_query = [("page", "1"), ("page_size", "20"), ("status", "available")];
        let list = build("payment.coupons", args(&[], &list_query, None)).unwrap();
        assert_eq!(
            (list.method.clone(), list.path.as_str()),
            (Method::GET, "/payment/coupons")
        );
        assert_eq!(list.query, pairs(&list_query));
        // `search` 只有使用记录认
        refused(build(
            "payment.coupons",
            args(&[], &[("search", "x")], None),
        ));
        refused(build(
            "payment.coupons",
            args(&[], &[("template_id", "1")], None),
        ));

        let body = json!({"amount": 100, "payment_type": "alipay", "payment_subtype": "qr"});
        let quote = build(
            "payment.couponQuote",
            args(&[("id", "12")], &[], Some(body.clone())),
        )
        .unwrap();
        assert_eq!(
            (quote.method, quote.path.as_str()),
            (Method::POST, "/payment/coupons/12/quote")
        );
        assert_eq!(quote.body, Some(body.clone()));
        assert_eq!(quote.idempotency_key, None);
        for id in ["", "0", "012", "1e3", "12/quote"] {
            refused(build(
                "payment.couponQuote",
                args(&[("id", id)], &[], Some(body.clone())),
            ));
        }
        refused(build(
            "payment.couponQuote",
            args(&[("id", "12")], &[], Some(json!([1]))),
        ));
        refused_for(
            build(
                "payment.couponQuote",
                keyed(args(&[("id", "12")], &[], Some(body)), KEY),
            ),
            "IDEMPOTENCY_KEY_NOT_ALLOWED",
        );

        let usage_query = [
            ("page", "1"),
            ("page_size", "20"),
            ("search", "1024"),
            ("status", "used"),
        ];
        let usage = build("payment.couponUsage", args(&[], &usage_query, None)).unwrap();
        assert_eq!(usage.path, "/payment/coupons/usage");
        assert_eq!(usage.query, pairs(&usage_query));
        refused(build(
            "payment.couponUsage",
            args(&[], &[("user_id", "1")], None),
        ));
        let long = "x".repeat(MAX_QUERY_VALUE_CHARS + 1);
        refused(build(
            "payment.couponUsage",
            args(&[], &[("search", &long)], None),
        ));
        // 下单时优惠券放在请求体里
        let order = json!({"amount": 100, "payment_type": "alipay", "coupon_id": 12});
        let request = build("payment.createOrder", args(&[], &[], Some(order.clone()))).unwrap();
        assert_eq!(request.body, Some(order));
    }

    #[test]
    fn monitor_v2_tables_share_the_snapshot_filters() {
        let many_models = (0..30)
            .map(|i| format!("claude-sonnet-4-model-{i}"))
            .collect::<Vec<_>>()
            .join(",");
        assert!(many_models.len() > MAX_QUERY_VALUE_CHARS);
        let filters = [
            ("range", "24h"),
            ("platform", "anthropic,openai"),
            ("group_id", "3,5"),
            ("model", many_models.as_str()),
        ];
        let too_many = "m,".repeat(600);
        let cases = [
            (
                "monitor.v2Dimensions",
                "/channel-monitor-v2/dimensions",
                None,
            ),
            (
                "monitor.v2Models",
                "/channel-monitor-v2/models",
                Some(LARGE_RESPONSE_BYTES),
            ),
            ("monitor.v2Errors", "/channel-monitor-v2/errors", None),
            ("monitor.v2Users", "/channel-monitor-v2/users", None),
        ];
        for (name, path, cap) in cases {
            let request = build(name, args(&[], &filters, None)).unwrap();
            assert_eq!(
                (request.method.clone(), request.path.as_str()),
                (Method::GET, path)
            );
            assert_eq!(request.query, pairs(&filters), "{name}");
            assert_eq!(request.max_body_bytes, cap, "{name}");
            assert!(build(name, CallArgs::default()).is_ok(), "{name}");
            // 矩阵才有的参数、管理员的参数、太长的筛选
            refused(build(name, args(&[], &[("group_by", "group")], None)));
            refused(build(name, args(&[], &[("recent_samples", "12")], None)));
            refused(build(name, args(&[], &[("account_id", "1")], None)));
            refused(build(name, args(&[], &[("model", &too_many)], None)));
            let long_range = "7".repeat(MAX_QUERY_VALUE_CHARS + 1);
            refused(build(name, args(&[], &[("range", &long_range)], None)));
            refused(build(name, args(&[("id", "1")], &[], None)));
        }
    }

    #[test]
    fn pelican_item_takes_an_id_and_a_large_answer() {
        let item = build("pelican.item", args(&[("id", "42")], &[], None)).unwrap();
        assert_eq!(
            (item.method, item.path.as_str()),
            (Method::GET, "/pelican-showcase/items/42")
        );
        assert_eq!(item.max_body_bytes, Some(LARGE_RESPONSE_BYTES));
        for id in ["", "0", "042", "latest", "42/raw", "-42"] {
            refused(build("pelican.item", args(&[("id", id)], &[], None)));
        }
        refused(build("pelican.item", CallArgs::default()));
        refused(build(
            "pelican.item",
            args(&[("id", "42")], &[("download", "1")], None),
        ));
    }

    #[test]
    fn traffic_calls_take_their_parameters_and_nothing_else() {
        let cursor = "c".repeat(256);
        let query = [
            ("period", "week"),
            ("date", "2026-12-01"),
            ("view", "details"),
            ("cursor", cursor.as_str()),
            ("api_key_id", "5"),
            ("page", "1"),
            ("page_size", "50"),
        ];
        let traffic = build("usage.traffic", args(&[], &query, None)).unwrap();
        assert_eq!(
            (traffic.method.clone(), traffic.path.as_str()),
            (Method::GET, "/usage/traffic")
        );
        assert_eq!(traffic.query, pairs(&query));
        assert!(build("usage.traffic", CallArgs::default()).is_ok());
        // 管理员的 user_id 不放行；游标太长、带控制字符的不发
        refused(build("usage.traffic", args(&[], &[("user_id", "1")], None)));
        let long_cursor = "c".repeat(257);
        refused(build(
            "usage.traffic",
            args(&[], &[("cursor", &long_cursor)], None),
        ));
        refused(build(
            "usage.traffic",
            args(&[], &[("cursor", "a\nb")], None),
        ));
        // 别的参数还是默认的长度上限
        let long_date = "2".repeat(MAX_QUERY_VALUE_CHARS + 1);
        refused(build(
            "usage.traffic",
            args(&[], &[("date", &long_date)], None),
        ));

        let search = "k".repeat(256);
        let keys = build("usage.trafficKeys", args(&[], &[("q", &search)], None)).unwrap();
        assert_eq!(keys.path, "/usage/traffic/keys");
        assert_eq!(keys.query, pairs(&[("q", search.as_str())]));
        assert!(build("usage.trafficKeys", CallArgs::default()).is_ok());
        let long_search = "k".repeat(257);
        refused(build(
            "usage.trafficKeys",
            args(&[], &[("q", &long_search)], None),
        ));
        refused(build(
            "usage.trafficKeys",
            args(&[], &[("user_id", "1")], None),
        ));
        refused(build(
            "usage.trafficKeys",
            args(&[], &[("page", "1")], None),
        ));
    }
}
