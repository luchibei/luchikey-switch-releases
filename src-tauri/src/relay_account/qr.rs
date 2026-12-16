//! 二维码：付款（支付宝 / 微信的付款链接、USDT 收款地址）和两步验证的密钥都在本机生成，
//! 不经过任何网站。前端拿到点阵画成 SVG（`<path d>`，不用 innerHTML）。

use std::fmt::Write as _;

use qrcodegen::{QrCode, QrCodeEcc};
use serde::Serialize;

use super::error::RelayError;

/// 二维码里最多放这么多字节：付款链接、收款地址、otpauth 链接都远小于这个，再长扫起来也费劲
const MAX_QR_BYTES: usize = 1024;

/// 画二维码要的东西。四周的留白由前端加（viewBox 往外扩 4 格）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrMatrix {
    /// 每边多少格（不含留白）
    pub size: u32,
    /// SVG 路径：每一段是同一行里连着的深色格子（`M x y h n v 1 h -n z`），一格一个单位
    pub path: String,
}

/// 把一段文字编成二维码（中等纠错，网页控制台也是这个级别）。
pub fn qr_matrix(text: &str) -> Result<QrMatrix, RelayError> {
    if text.is_empty() || text.len() > MAX_QR_BYTES {
        return Err(RelayError::invalid_input("qr text is empty or too long"));
    }
    if text.chars().any(char::is_control) {
        return Err(RelayError::invalid_input("qr text has control characters"));
    }
    let code = QrCode::encode_text(text, QrCodeEcc::Medium)
        .map_err(|_| RelayError::invalid_input("qr text does not fit in a qr code"))?;
    let size = code.size();
    let mut path = String::new();
    for y in 0..size {
        let mut x = 0;
        while x < size {
            if !code.get_module(x, y) {
                x += 1;
                continue;
            }
            let start = x;
            while x < size && code.get_module(x, y) {
                x += 1;
            }
            let run = x - start;
            // 写进 String 不会失败
            let _ = write!(path, "M{start} {y}h{run}v1h-{run}z");
        }
    }
    Ok(QrMatrix {
        size: u32::try_from(size).unwrap_or(0),
        path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::relay_account::error::RelayErrorKind;

    #[test]
    fn a_short_link_is_a_version_2_code_with_its_finder_patterns() {
        // 19 字节在中等纠错下放不进版本 1（14 字节），是 25×25 的版本 2
        let qr = qr_matrix("https://example.com").unwrap();
        assert_eq!(qr.size, 25);
        // 左上、右上的定位图案：第一行 x=0..6 和 x=18..24 是连着的 7 格
        assert!(qr.path.starts_with("M0 0h7v1h-7z"), "{}", qr.path);
        assert!(qr.path.contains("M18 0h7v1h-7z"), "{}", qr.path);
        // 左下的定位图案从第 18 行开始
        assert!(qr.path.contains("M0 18h7v1h-7z"), "{}", qr.path);
    }

    #[test]
    fn longer_text_gets_a_bigger_code() {
        let address = "TQrZ8tKfjRrQ9u3LxF9cP5GQ9xY7pXr2Vb";
        let wechat = format!("weixin://wxpay/bizpayurl?pr={}", "a".repeat(40));
        assert!(qr_matrix(&wechat).unwrap().size > qr_matrix(address).unwrap().size);
    }

    #[test]
    fn refuses_empty_long_or_control_text() {
        for text in [
            String::new(),
            "a".repeat(MAX_QR_BYTES + 1),
            "line\nbreak".to_string(),
        ] {
            let error = qr_matrix(&text).unwrap_err();
            assert_eq!(error.kind, RelayErrorKind::InvalidRequest);
        }
        // 正好到上限还能编（版本 40 中等纠错放得下 2331 字节）
        assert!(qr_matrix(&"a".repeat(MAX_QR_BYTES)).is_ok());
    }
}
