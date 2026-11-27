//! 刷新令牌放在哪：Windows 凭据管理器、macOS 钥匙串；其他平台没有处处可用的钥匙串，只放内存
//! （重启要重新登录）。写法同 `services::skill_repo_tokens`，名字用自己的前缀，不和上游的
//! `cc-switch-*` 条目撞。

use anyhow::Result;
use sha2::{Digest, Sha256};

/// Windows 凭据目标名是 `luchikey-switch-relay:<主机>`（非默认配置目录附加短哈希后缀）；macOS 是 service 名，account 是作用域主机。
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
const SERVICE: &str = "luchikey-switch-relay";
/// 网关的刷新令牌是 `rt_` 加 64 位十六进制；Windows 凭据上限 2560 字节
const MAX_SECRET_LEN: usize = 2048;

/// 一台网关的那一条凭据。测试换成内存实现，别碰真实的凭据库。
pub(crate) trait SecretStore: Send + Sync {
    fn read(&self) -> Result<Option<String>>;
    fn write(&self, value: &str) -> Result<()>;
    /// 没有这一条也算成功
    fn delete(&self) -> Result<()>;
}

/// 能不能放进凭据库：macOS 经 `security -i` 的命令行写入，值放在引号里，只收这些字符。
pub(crate) fn is_storable(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_SECRET_LEN
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.~+/=".contains(&b))
}

fn is_valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
}

fn normalized_dir_bytes(path: &std::path::Path) -> Vec<u8> {
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    canonical.to_string_lossy().into_owned().into_bytes()
}

/// 为自定义配置目录（或测试主目录）附加配置目录路径 SHA-256 前 12 位后缀，避免多目录互串/互删凭据；
/// 默认配置目录保持旧名称以确保老用户升级平滑保留登录。
fn scoped_host_for_dir(
    host: &str,
    active_dir: &std::path::Path,
    default_dir: &std::path::Path,
) -> String {
    let custom_override = crate::config::has_test_home_override()
        || crate::app_store::get_app_config_dir_override().is_some();
    if !custom_override && normalized_dir_bytes(active_dir) == normalized_dir_bytes(default_dir) {
        return host.to_string();
    }
    let digest = Sha256::digest(normalized_dir_bytes(active_dir));
    let mut hex = String::with_capacity(12);
    for byte in &digest[..6] {
        hex.push_str(&format!("{byte:02x}"));
    }
    format!("{host}-{hex}")
}

/// 本机的系统凭据库；没有（或主机名不合规）时返回 `None`，会话只放内存。
pub(crate) fn system_store(host: &str) -> Option<Box<dyn SecretStore>> {
    if !is_valid_host(host) {
        log::warn!("relay account: host {host:?} cannot be used as a credential name");
        return None;
    }
    let active_dir = crate::config::get_app_config_dir();
    let default_dir = crate::config::get_home_dir().join(".luchikey-switch");
    let scoped = scoped_host_for_dir(host, &active_dir, &default_dir);
    platform_store(&scoped)
}

#[cfg(any(target_os = "macos", windows))]
fn platform_store(host: &str) -> Option<Box<dyn SecretStore>> {
    Some(Box::new(SystemStore {
        host: host.to_string(),
    }))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn platform_store(_host: &str) -> Option<Box<dyn SecretStore>> {
    None
}

#[cfg(any(target_os = "macos", windows))]
struct SystemStore {
    host: String,
}

#[cfg(target_os = "macos")]
impl SecretStore for SystemStore {
    fn read(&self) -> Result<Option<String>> {
        macos::read(SERVICE, &self.host)
    }
    fn write(&self, value: &str) -> Result<()> {
        macos::write(SERVICE, &self.host, value)
    }
    fn delete(&self) -> Result<()> {
        macos::delete(SERVICE, &self.host)
    }
}

#[cfg(windows)]
impl SecretStore for SystemStore {
    fn read(&self) -> Result<Option<String>> {
        wincred::read(&wincred::target(&self.host))
    }
    fn write(&self, value: &str) -> Result<()> {
        wincred::write(&wincred::target(&self.host), &self.host, value)
    }
    fn delete(&self) -> Result<()> {
        wincred::delete(&wincred::target(&self.host))
    }
}

/// 经 `/usr/bin/security` 读写（同 `skill_repo_tokens::macos`）：条目由它创建，以后读不会弹授权框。
/// 主机名和令牌都校验过字符集，可以放进引号里。
#[cfg(target_os = "macos")]
mod macos {
    use std::io::Write;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    use anyhow::{anyhow, Result};

    const SECURITY: &str = "/usr/bin/security";
    /// 找不到条目时的退出码（errSecItemNotFound）
    const NOT_FOUND_EXIT: i32 = 44;
    const SECURITY_TIMEOUT: Duration = Duration::from_secs(5);

    fn has_security_error(stderr: &str) -> bool {
        stderr.lines().any(|line| {
            let trimmed = line.trim();
            trimmed.starts_with("security:")
                || trimmed.contains("errSec")
                || trimmed.contains("SecKeychain")
        })
    }

    pub fn read(service: &str, account: &str) -> Result<Option<String>> {
        let output = Command::new(SECURITY)
            .args(["find-generic-password", "-s", service, "-a", account, "-w"])
            .stdin(Stdio::null())
            .output()?;
        if output.status.code() == Some(NOT_FOUND_EXIT) {
            return Ok(None);
        }
        if !output.status.success() {
            return Err(anyhow!("security exit code {:?}", output.status.code()));
        }
        let value = String::from_utf8(output.stdout)?;
        let value = value.trim_end_matches(['\r', '\n']);
        Ok((!value.is_empty()).then(|| value.to_string()))
    }

    /// `-U` 原地更新。值经 `security -i` 的标准输入传，不出现在进程参数里；带超时防钥匙串弹窗卡死 `store_gate`。
    pub fn write(service: &str, account: &str, value: &str) -> Result<()> {
        let line =
            format!("add-generic-password -U -s \"{service}\" -a \"{account}\" -w \"{value}\"\n");
        let mut child = Command::new(SECURITY)
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(line.as_bytes())?;
        }
        let start = Instant::now();
        loop {
            match child.try_wait()? {
                Some(_) => break,
                None if start.elapsed() >= SECURITY_TIMEOUT => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(anyhow!("security -i timed out after 5s"));
                }
                None => std::thread::sleep(Duration::from_millis(50)),
            }
        }
        let output = child.wait_with_output()?;
        // `security -i` 出错也可能退出 0，仅在 stderr 出现真实 security 错误行时判失败（忽略系统库非致命 warning）
        let stderr = String::from_utf8_lossy(&output.stderr);
        if !output.status.success() || has_security_error(&stderr) {
            return Err(anyhow!(
                "security exit code {:?}: {}",
                output.status.code(),
                stderr.trim()
            ));
        }
        Ok(())
    }

    pub fn delete(service: &str, account: &str) -> Result<()> {
        let output = Command::new(SECURITY)
            .args(["delete-generic-password", "-s", service, "-a", account])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .output()?;
        if output.status.success() || output.status.code() == Some(NOT_FOUND_EXIT) {
            Ok(())
        } else {
            Err(anyhow!("security exit code {:?}", output.status.code()))
        }
    }
}

/// Windows 凭据管理器：普通凭据，目标名 `luchikey-switch-relay:<主机>`，用户名是主机。
#[cfg(windows)]
mod wincred {
    use std::ptr;

    use anyhow::{anyhow, Result};
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn target(host: &str) -> String {
        format!("{}:{host}", super::SERVICE)
    }

    pub fn read(target: &str) -> Result<Option<String>> {
        let target = wide(target);
        let mut credential: *mut CREDENTIALW = ptr::null_mut();
        // SAFETY: target 以 0 结尾、在调用期间存活；成功时 credential 指向系统分配的结构，下面用完即 CredFree。
        let ok = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) };
        if ok == 0 {
            // SAFETY: 紧跟在失败的系统调用之后取错误码。
            let code = unsafe { GetLastError() };
            if code == ERROR_NOT_FOUND {
                return Ok(None);
            }
            return Err(anyhow!("CredReadW failed (Windows error {code})"));
        }
        // SAFETY: CredReadW 成功，credential 非空；blob 长度由系统给出，复制出来后再释放。
        let bytes = unsafe {
            let blob = &*credential;
            let bytes = if blob.CredentialBlob.is_null() || blob.CredentialBlobSize == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts(blob.CredentialBlob, blob.CredentialBlobSize as usize)
                    .to_vec()
            };
            CredFree(credential as *const core::ffi::c_void);
            bytes
        };
        let value = String::from_utf8(bytes)?;
        Ok((!value.is_empty()).then_some(value))
    }

    pub fn write(target: &str, user: &str, value: &str) -> Result<()> {
        let blob = value.as_bytes();
        if blob.len() > super::MAX_SECRET_LEN {
            return Err(anyhow!(
                "credential blob length {} exceeds max {}",
                blob.len(),
                super::MAX_SECRET_LEN
            ));
        }
        let blob_size = u32::try_from(blob.len())
            .map_err(|_| anyhow!("credential blob length overflows u32"))?;
        let mut target = wide(target);
        let mut user = wide(user);
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            CredentialBlobSize: blob_size,
            CredentialBlob: blob.as_ptr() as *mut u8,
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            UserName: user.as_mut_ptr(),
            ..Default::default()
        };
        // SAFETY: 结构里的指针都指向本函数里存活的缓冲区；CredWriteW 只读不写它们。
        let ok = unsafe { CredWriteW(&credential, 0) };
        if ok == 0 {
            // SAFETY: 紧跟在失败的系统调用之后取错误码。
            let code = unsafe { GetLastError() };
            return Err(anyhow!("CredWriteW failed (Windows error {code})"));
        }
        Ok(())
    }

    pub fn delete(target: &str) -> Result<()> {
        let target = wide(target);
        // SAFETY: target 以 0 结尾、在调用期间存活。
        let ok = unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) };
        if ok == 0 {
            // SAFETY: 紧跟在失败的系统调用之后取错误码。
            let code = unsafe { GetLastError() };
            if code != ERROR_NOT_FOUND {
                return Err(anyhow!("CredDeleteW failed (Windows error {code})"));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod memory {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    use anyhow::{anyhow, Result};

    use super::SecretStore;

    /// 测试用：一条放在内存里的凭据；可以让写入失败，模拟凭据管理器出错。克隆的共用同一条。
    #[derive(Clone, Default)]
    pub(crate) struct MemoryStore {
        value: Arc<Mutex<Option<String>>>,
        fail_writes: Arc<AtomicBool>,
    }

    impl MemoryStore {
        pub fn value(&self) -> Option<String> {
            self.value.lock().unwrap().clone()
        }

        pub fn set_value(&self, value: Option<&str>) {
            *self.value.lock().unwrap() = value.map(str::to_string);
        }

        pub fn fail_writes(&self, fail: bool) {
            self.fail_writes.store(fail, Ordering::SeqCst);
        }
    }

    impl SecretStore for MemoryStore {
        fn read(&self) -> Result<Option<String>> {
            Ok(self.value())
        }
        fn write(&self, value: &str) -> Result<()> {
            if self.fail_writes.load(Ordering::SeqCst) {
                return Err(anyhow!("credential store unavailable"));
            }
            self.set_value(Some(value));
            Ok(())
        }
        fn delete(&self) -> Result<()> {
            self.set_value(None);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gateway_refresh_tokens_are_storable() {
        assert!(is_storable(&format!("rt_{}", "ab12".repeat(16))));
        assert!(is_storable("eyJhbGciOi.J9-_~+/="));
        assert!(!is_storable(""));
        assert!(!is_storable("has space"));
        assert!(!is_storable("quote\"inside"));
        assert!(!is_storable("back\\slash"));
        assert!(!is_storable(&"a".repeat(MAX_SECRET_LEN + 1)));
    }

    #[test]
    fn only_plain_hosts_name_a_credential() {
        assert!(is_valid_host("sub2api.luchikey.com"));
        assert!(is_valid_host("127.0.0.1"));
        assert!(!is_valid_host(""));
        assert!(!is_valid_host("Sub2API.luchikey.com"));
        assert!(!is_valid_host("a\"b"));
        assert!(system_store("bad host").is_none());
    }
}
