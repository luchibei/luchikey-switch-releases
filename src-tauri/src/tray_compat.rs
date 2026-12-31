//! Windows：兼容 MyDockFinder 这类接管了系统托盘的第三方宿主。
//!
//! tray-icon 收到托盘回调后要先用 `Shell_NotifyIconGetRect` 取图标矩形，取不到就把这次
//! 消息整个丢掉。第三方宿主转发了点击，却不支持这个查询，于是左右键都没有点击事件，
//! 面板和原生菜单都打不开；有的宿主右键还直接发 `WM_CONTEXTMENU`。
//!
//! 这里给托盘的隐藏窗口加一层子类：取不到矩形时，把光标位置当作图标补发一次点击，
//! 交给 `tray::handle_tray_icon_event`，和正常托盘走同一套面板 / 主界面逻辑；原生菜单模式
//! 下右键再自己弹出当前菜单。Explorer 下矩形取得到，消息原样交给 tray-icon。

use crate::sync_utils::MutexExt;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use tauri::menu::{ContextMenu, Menu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, PhysicalPosition, PhysicalSize, Rect, Wry};
use windows_sys::Win32::Foundation::{
    HANDLE, HWND, LPARAM, LRESULT, NO_ERROR, POINT, RECT, S_OK, WPARAM,
};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    MibAddInstance, MibDeleteInstance, NotifyIpInterfaceChange, IF_TYPE_SOFTWARE_LOOPBACK,
    MIB_IPINTERFACE_ROW, MIB_NOTIFICATION_TYPE,
};
use windows_sys::Win32::Networking::WinSock::AF_UNSPEC;
use windows_sys::Win32::UI::Shell::{
    DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass, Shell_NotifyIconGetRect,
    NOTIFYICONIDENTIFIER,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, SetForegroundWindow, TrackPopupMenu, TPM_BOTTOMALIGN, TPM_LEFTALIGN,
    WM_CONTEXTMENU, WM_LBUTTONUP, WM_NCDESTROY, WM_RBUTTONUP, WM_SETTINGCHANGE,
};

use crate::tray::TRAY_ID;

/// tray-icon 注册图标时用的回调消息（它内部的 `WM_USER_TRAYICON`）。
const TRAY_CALLBACK_MSG: u32 = 6002;
/// 这层子类的 id，和 muda 挂在同一窗口上的菜单子类错开。
const SUBCLASS_ID: usize = 0x4343_5357;
/// 一次右键可能既有回调又有 `WM_CONTEXTMENU`：这段时间内的第二条不再处理。
const RIGHT_CLICK_DEDUP: Duration = Duration::from_millis(300);
const WM_POWERBROADCAST: u32 = 0x0218;
const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;

static APP: OnceLock<AppHandle> = OnceLock::new();
static LAST_RIGHT_CLICK: Mutex<Option<Instant>> = Mutex::new(None);
/// 当前挂在托盘上的原生菜单（`create_tray_menu` 每次重建都覆盖）。
static NATIVE_MENU: Mutex<Option<Menu<Wry>>> = Mutex::new(None);

pub fn remember_native_menu(menu: &Menu<Wry>) {
    *NATIVE_MENU.lock_recover() = Some(menu.clone());
}

/// 托盘建好后调用一次（主线程）。
pub fn install(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let hwnd = match tray.with_inner_tray_icon(|t| t.window_handle() as isize) {
        Ok(hwnd) => hwnd,
        Err(e) => {
            log::warn!("[TrayCompat] 取托盘窗口句柄失败: {e}");
            return;
        }
    };
    let _ = APP.set(app.clone());
    if unsafe { SetWindowSubclass(hwnd as HWND, Some(subclass_proc), SUBCLASS_ID, 0) } == 0 {
        log::warn!(
            "[TrayCompat] 挂托盘窗口子类失败: {}",
            std::io::Error::last_os_error()
        );
    }
}

const SETTING_CHANGE_DEBOUNCE: Duration = Duration::from_millis(500);
const SETTING_CHANGE_MAX_WAIT: Duration = Duration::from_millis(1500);
const NETWORK_CHANGE_DEBOUNCE: Duration = Duration::from_millis(500);
const NETWORK_CHANGE_MAX_WAIT: Duration = Duration::from_millis(1500);
const MAX_SETTING_CHANGE_AREA_UNITS: usize = 128;

#[derive(Default)]
struct NetworkChangeDebounceState {
    pending: bool,
    last_event: Option<Instant>,
    scheduled: bool,
}

static NETWORK_CHANGE_APP: OnceLock<AppHandle> = OnceLock::new();
static IP_CHANGE_LISTENER_REGISTERED: AtomicBool = AtomicBool::new(false);
static IP_CHANGE_NOTIFY_HANDLE: OnceLock<usize> = OnceLock::new();
static NETWORK_CHANGE_DEBOUNCE_STATE: Mutex<NetworkChangeDebounceState> =
    Mutex::new(NetworkChangeDebounceState {
        pending: false,
        last_event: None,
        scheduled: false,
    });

fn schedule_network_change_debounced_with(
    state_lock: &'static Mutex<NetworkChangeDebounceState>,
    debounce: Duration,
    max_wait: Duration,
    on_fire: impl Fn() + Send + Sync + 'static,
) {
    let should_spawn = {
        let mut state = state_lock.lock_recover();
        state.pending = true;
        state.last_event = Some(Instant::now());
        if state.scheduled {
            false
        } else {
            state.scheduled = true;
            true
        }
    };
    if !should_spawn {
        return;
    }
    let runner = async move {
        let mut batch_started = Instant::now();
        loop {
            let wait = {
                let state = state_lock.lock_recover();
                let debounce_left = state
                    .last_event
                    .map(|t| debounce.saturating_sub(t.elapsed()))
                    .unwrap_or(Duration::ZERO);
                let max_left = max_wait.saturating_sub(batch_started.elapsed());
                debounce_left.min(max_left)
            };
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
                continue;
            }
            let should_run = {
                let mut state = state_lock.lock_recover();
                if !std::mem::take(&mut state.pending) {
                    state.scheduled = false;
                    return;
                }
                true
            };
            if should_run {
                on_fire();
            }
            batch_started = Instant::now();
        }
    };
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(runner);
    } else {
        tauri::async_runtime::spawn(runner);
    }
}

/// 从 Windows `NET_LUID_LH.Value` 中提取高 16 位 IANA `IfType`
/// （见 Windows SDK `ifdef.h`：`Reserved:24 | NetLuidIndex:24 | IfType:16`）。
fn net_luid_if_type(luid_value: u64) -> u32 {
    ((luid_value >> 48) & 0xFFFF) as u32
}

/// 判定 `NotifyIpInterfaceChange` 回调是否属于应触发网络自愈的结构性网卡变更：
/// - 过滤 `MibInitialNotification` 与高频 `MibParameterNotification`（IPv6 RA / DHCP / 虚网卡参数抖动）；
/// - 仅在非回环接口（排除 `IF_TYPE_SOFTWARE_LOOPBACK`）发生 `MibAddInstance` / `MibDeleteInstance` 时触发。
fn should_trigger_network_change_for_ip_interface(
    notification_type: MIB_NOTIFICATION_TYPE,
    if_type: Option<u32>,
) -> bool {
    if notification_type != MibAddInstance && notification_type != MibDeleteInstance {
        return false;
    }
    if_type != Some(IF_TYPE_SOFTWARE_LOOPBACK)
}

unsafe extern "system" fn ip_interface_change_callback(
    _caller_context: *const c_void,
    row: *const MIB_IPINTERFACE_ROW,
    notification_type: MIB_NOTIFICATION_TYPE,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let if_type = if row.is_null() {
            None
        } else {
            // SAFETY: Windows passes a valid `MIB_IPINTERFACE_ROW` pointer for non-null
            // `NotifyIpInterfaceChange` notifications; `InterfaceLuid.Value` is a plain `u64`.
            let luid_value = unsafe { (*row).InterfaceLuid.Value };
            Some(net_luid_if_type(luid_value))
        };
        if !should_trigger_network_change_for_ip_interface(notification_type, if_type) {
            return;
        }
        schedule_network_change_debounced_with(
            &NETWORK_CHANGE_DEBOUNCE_STATE,
            NETWORK_CHANGE_DEBOUNCE,
            NETWORK_CHANGE_MAX_WAIT,
            || {
                let app = NETWORK_CHANGE_APP.get().or_else(|| APP.get()).cloned();
                crate::proxy::http_client::trigger_network_change_refresh(app);
            },
        );
    }));
}

/// 注册 Windows IP 接口变更监听（Wi-Fi / VPN TUN / 网卡切换），经 500ms 防抖触发网络自愈。
#[cfg(windows)]
pub(crate) fn register_windows_network_change_listener(app: tauri::AppHandle) {
    let _ = APP.set(app.clone());
    let _ = NETWORK_CHANGE_APP.set(app);
    if IP_CHANGE_LISTENER_REGISTERED
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let mut notify_handle: HANDLE = std::ptr::null_mut();
    // SAFETY: `ip_interface_change_callback` matches `PIPINTERFACE_CHANGE_CALLBACK` and never
    // unwinds across FFI; `initialnotification = false` avoids a spurious startup refresh.
    let status = unsafe {
        NotifyIpInterfaceChange(
            AF_UNSPEC,
            Some(ip_interface_change_callback),
            std::ptr::null(),
            false,
            &mut notify_handle,
        )
    };
    if status != NO_ERROR {
        IP_CHANGE_LISTENER_REGISTERED.store(false, Ordering::Release);
        log::warn!("[TrayCompat] NotifyIpInterfaceChange 注册失败: code={status}");
        return;
    }
    let _ = IP_CHANGE_NOTIFY_HANDLE.set(notify_handle as usize);
    log::debug!("[TrayCompat] Registered Windows IP interface change listener");
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct SettingChangeInterest {
    theme: bool,
    proxy: bool,
}

impl SettingChangeInterest {
    fn is_any(self) -> bool {
        self.theme || self.proxy
    }
}

#[derive(Default)]
struct SettingChangeState {
    pending_theme: bool,
    pending_proxy: bool,
    last_event: Option<Instant>,
    scheduled: bool,
}

static SETTING_CHANGE_STATE: Mutex<SettingChangeState> = Mutex::new(SettingChangeState {
    pending_theme: false,
    pending_proxy: false,
    last_event: None,
    scheduled: false,
});

fn decode_setting_change_area(lparam: LPARAM) -> Option<String> {
    if lparam == 0 || (lparam as usize) % std::mem::align_of::<u16>() != 0 {
        return None;
    }
    let ptr = lparam as *const u16;
    let mut len = 0usize;
    while len < MAX_SETTING_CHANGE_AREA_UNITS {
        // SAFETY: Windows 在 WM_SETTINGCHANGE 非空 lParam 中传入以 NUL 结尾的 UTF-16 缓冲区，
        // 这里只在窗口过程同步读取并设置上限 MAX_SETTING_CHANGE_AREA_UNITS。
        let unit = unsafe { *ptr.add(len) };
        if unit == 0 {
            break;
        }
        len += 1;
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    Some(String::from_utf16_lossy(slice))
}

fn classify_setting_change(area: Option<&str>) -> SettingChangeInterest {
    match area {
        None | Some("") => SettingChangeInterest {
            theme: true,
            proxy: true,
        },
        Some(s)
            if s.eq_ignore_ascii_case("ImmersiveColorSet")
                || s.eq_ignore_ascii_case("WindowsThemeElement") =>
        {
            SettingChangeInterest {
                theme: true,
                proxy: false,
            }
        }
        Some(s) if s.eq_ignore_ascii_case("InternetSettings") => SettingChangeInterest {
            theme: false,
            proxy: true,
        },
        Some(_) => SettingChangeInterest {
            theme: false,
            proxy: false,
        },
    }
}

fn schedule_setting_change(interest: SettingChangeInterest) {
    if !interest.is_any() {
        return;
    }
    let should_spawn = {
        let mut state = SETTING_CHANGE_STATE.lock_recover();
        state.pending_theme |= interest.theme;
        state.pending_proxy |= interest.proxy;
        state.last_event = Some(Instant::now());
        if state.scheduled {
            false
        } else {
            state.scheduled = true;
            true
        }
    };
    if !should_spawn {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut batch_started = Instant::now();
        loop {
            let wait = {
                let state = SETTING_CHANGE_STATE.lock_recover();
                let debounce_left = state
                    .last_event
                    .map(|t| SETTING_CHANGE_DEBOUNCE.saturating_sub(t.elapsed()))
                    .unwrap_or(Duration::ZERO);
                let max_left = SETTING_CHANGE_MAX_WAIT.saturating_sub(batch_started.elapsed());
                debounce_left.min(max_left)
            };
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
                continue;
            }
            let (run_theme, run_proxy) = {
                let mut state = SETTING_CHANGE_STATE.lock_recover();
                let theme = std::mem::take(&mut state.pending_theme);
                let proxy = std::mem::take(&mut state.pending_proxy);
                if !theme && !proxy {
                    state.scheduled = false;
                    return;
                }
                (theme, proxy)
            };
            if run_theme {
                if let Some(app) = APP.get() {
                    crate::tray::refresh_tray_theme_if_changed(app);
                }
            }
            if run_proxy {
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    crate::proxy::http_client::refresh_if_system_proxy_changed();
                })
                .await;
            }
            batch_started = Instant::now();
        }
    });
}

unsafe extern "system" fn subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    _data: usize,
) -> LRESULT {
    let handled = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Option<LRESULT> {
        match msg {
            // tray-icon 没调 NIM_SETVERSION，走旧协议：wParam 是图标 id，lParam 是鼠标消息。
            TRAY_CALLBACK_MSG if matches!(lparam as u32, WM_LBUTTONUP | WM_RBUTTONUP) => {
                let button = if lparam as u32 == WM_LBUTTONUP {
                    MouseButton::Left
                } else {
                    MouseButton::Right
                };
                if icon_rect_available(hwnd, wparam as u32) {
                    if button == MouseButton::Right {
                        claim_right_click();
                    }
                } else {
                    if button == MouseButton::Left || claim_right_click() {
                        post_click(hwnd, button);
                    }
                    return Some(0);
                }
            }
            WM_CONTEXTMENU => {
                if claim_right_click() {
                    post_click(hwnd, MouseButton::Right);
                }
                return Some(0);
            }
            WM_SETTINGCHANGE => {
                let area = decode_setting_change_area(lparam);
                let interest = classify_setting_change(area.as_deref());
                schedule_setting_change(interest);
            }
            WM_POWERBROADCAST if wparam == PBT_APMRESUMEAUTOMATIC => {
                crate::proxy::http_client::trigger_network_change_refresh(APP.get().cloned());
            }
            WM_NCDESTROY => {
                let _ = RemoveWindowSubclass(hwnd, Some(subclass_proc), id);
            }
            _ => {}
        }
        None
    }));
    match handled {
        Ok(Some(res)) => res,
        Ok(None) => DefSubclassProc(hwnd, msg, wparam, lparam),
        Err(_) => DefSubclassProc(hwnd, msg, wparam, lparam),
    }
}

fn icon_rect_available(hwnd: HWND, id: u32) -> bool {
    let nid = NOTIFYICONIDENTIFIER {
        cbSize: std::mem::size_of::<NOTIFYICONIDENTIFIER>() as u32,
        hWnd: hwnd,
        uID: id,
        ..unsafe { std::mem::zeroed() }
    };
    let mut rect: RECT = unsafe { std::mem::zeroed() };
    unsafe { Shell_NotifyIconGetRect(&nid, &mut rect) == S_OK }
}

/// 记下这次右键；离上次不到 `RIGHT_CLICK_DEDUP` 就算同一次，返回 false。
fn claim_right_click() -> bool {
    let mut last = LAST_RIGHT_CLICK.lock_recover();
    let duplicate = last.is_some_and(|at| at.elapsed() < RIGHT_CLICK_DEDUP);
    *last = Some(Instant::now());
    !duplicate
}

/// 先挪出窗口过程，和 tray-icon 的点击事件一样回到事件循环里处理。
fn post_click(hwnd: HWND, button: MouseButton) {
    let Some(app) = APP.get().cloned() else {
        return;
    };
    let mut cursor = POINT { x: 0, y: 0 };
    unsafe { GetCursorPos(&mut cursor) };
    let (x, y) = (cursor.x, cursor.y);
    let hwnd = hwnd as isize;
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || click(&handle, hwnd, button, x, y));
    });
}

fn click(app: &AppHandle, hwnd: isize, button: MouseButton, x: i32, y: i32) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    // 拿不到图标矩形：把光标处当成图标，面板弹在光标旁边。
    let rect = Rect {
        position: PhysicalPosition::new(x, y).into(),
        size: PhysicalSize::new(1u32, 1u32).into(),
    };
    crate::tray::handle_tray_icon_event(
        &tray,
        TrayIconEvent::Click {
            id: tray.id().clone(),
            position: PhysicalPosition::new(x as f64, y as f64),
            rect,
            button,
            button_state: MouseButtonState::Up,
        },
    );
    if button == MouseButton::Right && crate::tray_panel::uses_native_menu() {
        show_native_menu(hwnd, x, y);
    }
}

/// 和 tray-icon 弹托盘菜单一样：托盘窗口上挂着 muda 的子类，菜单项点击照常派发。
fn show_native_menu(hwnd: isize, x: i32, y: i32) {
    let menu = NATIVE_MENU.lock_recover().clone();
    let Some(hmenu) = menu.and_then(|m| m.hpopupmenu().ok()) else {
        return;
    };
    unsafe {
        SetForegroundWindow(hwnd as HWND);
        TrackPopupMenu(
            hmenu as _,
            TPM_BOTTOMALIGN | TPM_LEFTALIGN,
            x,
            y,
            0,
            hwnd as HWND,
            std::ptr::null(),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_setting_change_filters_unrelated_broadcasts() {
        assert_eq!(
            classify_setting_change(None),
            SettingChangeInterest {
                theme: true,
                proxy: true,
            }
        );
        assert_eq!(
            classify_setting_change(Some("")),
            SettingChangeInterest {
                theme: true,
                proxy: true,
            }
        );
        assert_eq!(
            classify_setting_change(Some("ImmersiveColorSet")),
            SettingChangeInterest {
                theme: true,
                proxy: false,
            }
        );
        assert_eq!(
            classify_setting_change(Some("windowsthemeelement")),
            SettingChangeInterest {
                theme: true,
                proxy: false,
            }
        );
        assert_eq!(
            classify_setting_change(Some("InternetSettings")),
            SettingChangeInterest {
                theme: false,
                proxy: true,
            }
        );
        assert_eq!(
            classify_setting_change(Some("Environment")),
            SettingChangeInterest {
                theme: false,
                proxy: false,
            }
        );
        assert_eq!(
            classify_setting_change(Some("intl")),
            SettingChangeInterest {
                theme: false,
                proxy: false,
            }
        );
    }

    #[tokio::test]
    async fn network_change_debouncer_coalesces_burst_into_single_refresh() {
        use std::sync::{atomic::AtomicUsize, Arc};
        static TEST_DEBOUNCE_STATE: Mutex<NetworkChangeDebounceState> =
            Mutex::new(NetworkChangeDebounceState {
                pending: false,
                last_event: None,
                scheduled: false,
            });
        let fires = Arc::new(AtomicUsize::new(0));
        for _ in 0..5 {
            let counter = Arc::clone(&fires);
            schedule_network_change_debounced_with(
                &TEST_DEBOUNCE_STATE,
                Duration::from_millis(40),
                Duration::from_millis(200),
                move || {
                    counter.fetch_add(1, Ordering::SeqCst);
                },
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert_eq!(
            fires.load(Ordering::SeqCst),
            1,
            "burst of IP interface change callbacks must coalesce into one refresh"
        );
    }

    #[test]
    fn ip_interface_change_filter_rejects_noise_and_loopback_while_accepting_real_adapters() {
        use windows_sys::Win32::NetworkManagement::IpHelper::{
            MibInitialNotification, MibParameterNotification, IF_TYPE_ETHERNET_CSMACD,
            IF_TYPE_IEEE80211, IF_TYPE_PROP_VIRTUAL, IF_TYPE_TUNNEL,
        };

        // 1. Verify NET_LUID_LH.Value high-16-bit IfType extraction.
        let make_luid =
            |if_type: u32, idx: u64| ((if_type as u64) << 48) | ((idx & 0xFF_FFFF) << 24);
        assert_eq!(
            net_luid_if_type(make_luid(IF_TYPE_SOFTWARE_LOOPBACK, 1)),
            IF_TYPE_SOFTWARE_LOOPBACK
        );
        assert_eq!(
            net_luid_if_type(make_luid(IF_TYPE_ETHERNET_CSMACD, 7)),
            IF_TYPE_ETHERNET_CSMACD
        );
        assert_eq!(
            net_luid_if_type(make_luid(IF_TYPE_IEEE80211, 3)),
            IF_TYPE_IEEE80211
        );
        assert_eq!(
            net_luid_if_type(make_luid(IF_TYPE_PROP_VIRTUAL, 12)),
            IF_TYPE_PROP_VIRTUAL
        );
        assert_eq!(
            net_luid_if_type(make_luid(IF_TYPE_TUNNEL, 5)),
            IF_TYPE_TUNNEL
        );
        assert_eq!(net_luid_if_type(0), 0);

        // 2. MibInitialNotification and MibParameterNotification (IPv6 RA / DHCP / virtual NIC churn)
        //    must NEVER trigger a network refresh, regardless of interface type.
        for noisy_type in [MibInitialNotification, MibParameterNotification, 99] {
            for if_type in [
                None,
                Some(IF_TYPE_SOFTWARE_LOOPBACK),
                Some(IF_TYPE_ETHERNET_CSMACD),
                Some(IF_TYPE_IEEE80211),
                Some(IF_TYPE_PROP_VIRTUAL),
                Some(IF_TYPE_TUNNEL),
            ] {
                assert!(
                    !should_trigger_network_change_for_ip_interface(noisy_type, if_type),
                    "noisy notification_type={noisy_type} if_type={if_type:?} must be ignored"
                );
            }
        }

        // 3. Loopback add/delete must be ignored.
        for structural in [MibAddInstance, MibDeleteInstance] {
            assert!(
                !should_trigger_network_change_for_ip_interface(
                    structural,
                    Some(IF_TYPE_SOFTWARE_LOOPBACK)
                ),
                "loopback interface must be ignored for structural notification {structural}"
            );
        }

        // 4. Structural add/delete on non-loopback interfaces (Ethernet, Wi-Fi, VPN TUN / Wintun) must trigger.
        for structural in [MibAddInstance, MibDeleteInstance] {
            for if_type in [
                None,
                Some(IF_TYPE_ETHERNET_CSMACD),
                Some(IF_TYPE_IEEE80211),
                Some(IF_TYPE_PROP_VIRTUAL),
                Some(IF_TYPE_TUNNEL),
            ] {
                assert!(
                    should_trigger_network_change_for_ip_interface(structural, if_type),
                    "structural notification {structural} for if_type={if_type:?} must trigger refresh"
                );
            }
        }
    }
}
