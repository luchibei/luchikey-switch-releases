//! 第 7 批（自助开票与官方代充商店订单桥接）：发票摘要/列表/订单校验/开票申请/修改抬头/支付手续费/撤回、
//! 常用抬头 CRUD、官方代充商店订单列表与游客订单认领。路径照线上网关（73a759694）的路由；检查规则见上一层。

use reqwest::Method;

use super::{endpoint, keyed_endpoint, Access, Body, Endpoint, Idempotency, NO_QUERY};

/// 发票列表：状态筛选 + 发票号精确查找 + 分页（每页最多 100）
const INVOICE_LIST_QUERY: &[&str] = &["status", "invoice_no", "page", "page_size"];
/// 站内可开票订单：批量 `ids` 校验（最多 100 个正整数逗号拼接，放宽到 2000 字符）+ 状态 + 分页
const INVOICE_ORDERS_QUERY: &[&str] = &["ids", "state", "page", "page_size"];
/// 官方代充商店订单：分页 + 仅看可开票
const SHOP_BRIDGE_ORDERS_QUERY: &[&str] = &["page", "page_size", "invoicable_only"];

pub(super) static ENDPOINTS: &[Endpoint] = &[
    // 自助开票
    endpoint(
        "invoices.summary",
        Method::GET,
        "/invoices/summary",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "invoices.list",
        Method::GET,
        "/invoices",
        INVOICE_LIST_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "invoices.orders",
        Method::GET,
        "/invoices/orders",
        INVOICE_ORDERS_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "invoices.get",
        Method::GET,
        "/invoices/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 申请开票：必须带 36 位 UUID 幂等键（防重试重复开票、支持多域传输重试）
    keyed_endpoint(
        "invoices.create",
        Method::POST,
        "/invoices",
        NO_QUERY,
        Body::Json,
        Access::User,
        Idempotency::Required,
    ),
    endpoint(
        "invoices.updateHeader",
        Method::PATCH,
        "/invoices/{id}",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "invoices.payFee",
        Method::POST,
        "/invoices/{id}/pay-fee",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "invoices.cancel",
        Method::POST,
        "/invoices/{id}/cancel",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 常用发票抬头（每账号最多 20 条）
    endpoint(
        "invoices.profiles.list",
        Method::GET,
        "/invoices/profiles",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "invoices.profiles.create",
        Method::POST,
        "/invoices/profiles",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "invoices.profiles.update",
        Method::PUT,
        "/invoices/profiles/{id}",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "invoices.profiles.delete",
        Method::DELETE,
        "/invoices/profiles/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 官方代充商店订单桥接（用于订单列表、商店开票选单与游客订单认领）
    endpoint(
        "shopBridge.orders",
        Method::GET,
        "/shop-bridge/orders",
        SHOP_BRIDGE_ORDERS_QUERY,
        Body::None,
        Access::User,
    ),
    // 认领官方代充商店游客订单（请求体含查单密码；Idempotency::None，建连后绝不跨域重放）
    endpoint(
        "shopBridge.claimGuestOrder",
        Method::POST,
        "/shop-bridge/orders/claim-guest",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
];

#[cfg(test)]
mod tests {
    use reqwest::Method;
    use serde_json::json;

    use super::super::tests::{args, build, refused};
    use super::super::tests_idempotency::{keyed, refused_for};
    use super::super::{
        find, Access, Body, CallArgs, Idempotency, MAX_CONCURRENCY_IDS_CHARS, MAX_QUERY_VALUE_CHARS,
    };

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
    fn invoice_read_and_action_endpoints_match_gateway_contract() {
        let summary = build("invoices.summary", CallArgs::default()).unwrap();
        assert_eq!(
            (summary.method, summary.path.as_str()),
            (Method::GET, "/invoices/summary")
        );
        assert_eq!(find("invoices.summary").unwrap().access, Access::User);
        refused(build("invoices.summary", args(&[], &[("page", "1")], None)));

        let list_query = [("page", "2"), ("page_size", "20"), ("status", "pending")];
        let list = build("invoices.list", args(&[], &list_query, None)).unwrap();
        assert_eq!(
            (list.method, list.path.as_str()),
            (Method::GET, "/invoices")
        );
        assert_eq!(list.query, pairs(&list_query));
        refused(build("invoices.list", args(&[], &[("user_id", "1")], None)));

        let detail = build("invoices.get", args(&[("id", "42")], &[], None)).unwrap();
        assert_eq!(
            (detail.method, detail.path.as_str()),
            (Method::GET, "/invoices/42")
        );
        for bad in ["", "0", "042", "-1", "42/files", "abc"] {
            refused(build("invoices.get", args(&[("id", bad)], &[], None)));
        }

        let header_body = json!({"title": "测试科技有限公司", "item_name": "技术服务费"});
        let update_header = build(
            "invoices.updateHeader",
            args(&[("id", "42")], &[], Some(header_body.clone())),
        )
        .unwrap();
        assert_eq!(
            (update_header.method, update_header.path.as_str()),
            (Method::PATCH, "/invoices/42")
        );
        assert_eq!(update_header.body, Some(header_body));
        refused(build(
            "invoices.updateHeader",
            args(&[("id", "42")], &[], Some(json!([1]))),
        ));

        let pay_fee = build("invoices.payFee", args(&[("id", "42")], &[], None)).unwrap();
        assert_eq!(
            (pay_fee.method, pay_fee.path.as_str(), pay_fee.body),
            (Method::POST, "/invoices/42/pay-fee", None)
        );
        refused(build(
            "invoices.payFee",
            args(&[("id", "42")], &[], Some(json!({}))),
        ));

        let cancel = build("invoices.cancel", args(&[("id", "42")], &[], None)).unwrap();
        assert_eq!(
            (cancel.method, cancel.path.as_str(), cancel.body),
            (Method::POST, "/invoices/42/cancel", None)
        );
        refused(build(
            "invoices.cancel",
            args(&[("id", "42")], &[], Some(json!({}))),
        ));
    }

    #[test]
    fn invoice_create_requires_36_char_uuid_idempotency_key() {
        let payload = || {
            args(
                &[],
                &[],
                Some(json!({
                    "source_type": "gateway",
                    "order_ids": [101, 102],
                    "type": "normal",
                    "entity": "永兴县闪匙互联网店（个体工商户）",
                    "tax_label": "普票",
                    "title": "个人",
                    "item_name": "技术服务费",
                    "expected_amount": 100.0,
                    "expected_fee": 0.0,
                })),
            )
        };

        let created = build(
            "invoices.create",
            keyed(payload(), "0F8FAD5B-D9CB-469F-A165-70867728950E"),
        )
        .unwrap();
        assert_eq!(
            (created.method, created.path.as_str()),
            (Method::POST, "/invoices")
        );
        assert_eq!(created.idempotency_key.as_deref(), Some(KEY));
        assert!(created.body.is_some());

        refused_for(
            build("invoices.create", payload()),
            "IDEMPOTENCY_KEY_REQUIRED",
        );
        for bad in ["", "inv-1", "0f8fad5b-d9cb-469f-a165-70867728950", "xyz"] {
            refused_for(
                build("invoices.create", keyed(payload(), bad)),
                "IDEMPOTENCY_KEY_INVALID",
            );
        }
    }

    #[test]
    fn invoice_orders_ids_uses_2000_char_concurrency_validator() {
        // 100 个长整数 ID 逗号拼接，总长超过默认 200 字符上限但在 2000 字符以内
        let hundred_ids = (100_000_001u64..=100_000_100u64)
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert!(hundred_ids.len() > MAX_QUERY_VALUE_CHARS);
        assert!(hundred_ids.len() <= MAX_CONCURRENCY_IDS_CHARS);

        let req = build(
            "invoices.orders",
            args(
                &[],
                &[
                    ("ids", hundred_ids.as_str()),
                    ("state", "eligible"),
                    ("page", "1"),
                    ("page_size", "100"),
                ],
                None,
            ),
        )
        .unwrap();
        assert_eq!(
            (req.method, req.path.as_str()),
            (Method::GET, "/invoices/orders")
        );
        assert_eq!(
            req.query,
            pairs(&[
                ("ids", hundred_ids.as_str()),
                ("state", "eligible"),
                ("page", "1"),
                ("page_size", "100"),
            ])
        );

        // 101 个 ID、非法字符、0、前导 0、超 2000 字符一律拒绝
        let too_many_ids = (1..=101)
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let too_long_ids = (0..100)
            .map(|_| "1234567890123456789")
            .collect::<Vec<_>>()
            .join(",");
        assert!(too_long_ids.len() <= MAX_CONCURRENCY_IDS_CHARS);
        for bad in ["", "0", "01,2", "1,,2", "1,abc", "1, 2", &too_many_ids] {
            refused(build("invoices.orders", args(&[], &[("ids", bad)], None)));
        }
        let over_2000 = format!("1,{}", "9".repeat(MAX_CONCURRENCY_IDS_CHARS));
        refused(build(
            "invoices.orders",
            args(&[], &[("ids", &over_2000)], None),
        ));
    }

    #[test]
    fn invoice_profiles_and_shop_bridge_match_gateway_contract() {
        let plist = build("invoices.profiles.list", CallArgs::default()).unwrap();
        assert_eq!(
            (plist.method, plist.path.as_str()),
            (Method::GET, "/invoices/profiles")
        );

        let pbody = json!({"title": "抬头A", "tax_no": "91110108MA01ABCD1X", "is_default": true});
        let pcreate = build(
            "invoices.profiles.create",
            args(&[], &[], Some(pbody.clone())),
        )
        .unwrap();
        assert_eq!(
            (pcreate.method, pcreate.path.as_str()),
            (Method::POST, "/invoices/profiles")
        );

        let pupdate = build(
            "invoices.profiles.update",
            args(&[("id", "9")], &[], Some(pbody)),
        )
        .unwrap();
        assert_eq!(
            (pupdate.method, pupdate.path.as_str()),
            (Method::PUT, "/invoices/profiles/9")
        );

        let pdel = build("invoices.profiles.delete", args(&[("id", "9")], &[], None)).unwrap();
        assert_eq!(
            (pdel.method, pdel.path.as_str(), pdel.body),
            (Method::DELETE, "/invoices/profiles/9", None)
        );
        refused(build(
            "invoices.profiles.delete",
            args(&[("id", "9")], &[], Some(json!({}))),
        ));

        let shop_query = [
            ("invoicable_only", "true"),
            ("page", "1"),
            ("page_size", "20"),
        ];
        let shop = build("shopBridge.orders", args(&[], &shop_query, None)).unwrap();
        assert_eq!(
            (shop.method, shop.path.as_str()),
            (Method::GET, "/shop-bridge/orders")
        );
        assert_eq!(shop.query, pairs(&shop_query));
        refused(build(
            "shopBridge.orders",
            args(&[], &[("user_id", "1")], None),
        ));
    }

    #[test]
    fn invoice_list_accepts_invoice_no_query_param() {
        let req = build(
            "invoices.list",
            args(
                &[],
                &[
                    ("invoice_no", "INV-20261220-0001"),
                    ("page", "1"),
                    ("page_size", "20"),
                    ("status", "issued"),
                ],
                None,
            ),
        )
        .unwrap();
        assert_eq!((req.method, req.path.as_str()), (Method::GET, "/invoices"));
        assert_eq!(
            req.query,
            pairs(&[
                ("invoice_no", "INV-20261220-0001"),
                ("page", "1"),
                ("page_size", "20"),
                ("status", "issued"),
            ])
        );
        refused(build(
            "invoices.list",
            args(&[], &[("invoice_no", "bad\nno")], None),
        ));
    }

    #[test]
    fn shop_bridge_claim_guest_order_contract_and_secret_redaction() {
        let spec = find("shopBridge.claimGuestOrder").unwrap();
        assert_eq!(spec.method, Method::POST);
        assert_eq!(spec.path, "/shop-bridge/orders/claim-guest");
        assert_eq!(spec.body, Body::Json);
        assert_eq!(spec.access, Access::User);
        assert_eq!(spec.idempotency, Idempotency::None);

        let secret_pw = "guest-secret-pass-98765";
        let payload = json!({
            "order_no": "DJ202612250001",
            "guest_email": "guest@example.com",
            "guest_password": secret_pw,
        });
        let call = args(&[], &[], Some(payload.clone()));

        let call_debug = format!("{call:?}");
        assert!(!call_debug.contains(secret_pw), "{call_debug}");
        assert!(!call_debug.contains("guest@example.com"), "{call_debug}");
        assert!(!call_debug.contains("DJ202612250001"), "{call_debug}");
        assert!(call_debug.contains("<redacted keys="), "{call_debug}");
        assert!(call_debug.contains("guest_password"), "{call_debug}");

        let req = build("shopBridge.claimGuestOrder", call).unwrap();
        assert_eq!(
            (req.method.clone(), req.path.as_str()),
            (Method::POST, "/shop-bridge/orders/claim-guest")
        );
        assert!(req.query.is_empty());
        assert_eq!(req.idempotency_key, None);
        assert_eq!(req.body, Some(payload.clone()));

        let req_debug = format!("{req:?}");
        assert!(!req_debug.contains(secret_pw), "{req_debug}");
        assert!(!req_debug.contains("guest@example.com"), "{req_debug}");
        assert!(!req_debug.contains("DJ202612250001"), "{req_debug}");
        assert!(req_debug.contains("<redacted keys="), "{req_debug}");
        assert!(req_debug.contains("guest_password"), "{req_debug}");

        // 非幂等 POST 禁止携带 Idempotency-Key，且拒绝多余查询/路径参数与非对象请求体
        refused_for(
            build(
                "shopBridge.claimGuestOrder",
                keyed(args(&[], &[], Some(payload.clone())), KEY),
            ),
            "IDEMPOTENCY_KEY_NOT_ALLOWED",
        );
        refused(build(
            "shopBridge.claimGuestOrder",
            args(&[], &[("order_no", "DJ1")], Some(payload.clone())),
        ));
        refused(build(
            "shopBridge.claimGuestOrder",
            args(&[("id", "1")], &[], Some(payload)),
        ));
        refused(build(
            "shopBridge.claimGuestOrder",
            args(&[], &[], Some(json!(["bad"]))),
        ));
    }
}
