//! Switching to a tray-only app can discard a hidden window's fullscreen Space.
//! Exit the Space before hiding, then restore fullscreen when the window reopens.

use std::{cell::RefCell, ptr::NonNull};

use block2::RcBlock;
use objc2::{
    rc::Retained,
    runtime::{NSObjectProtocol, ProtocolObject},
    MainThreadMarker,
};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationOptions, NSRunningApplication, NSWindow,
    NSWindowDidExitFullScreenNotification, NSWindowWillCloseNotification, NSWorkspace,
    NSWorkspaceDidWakeNotification,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Window};

/// Capture the foreground app before the tray takes focus. Never target ourselves.
pub(crate) fn frontmost_other_app() -> Option<Retained<NSRunningApplication>> {
    NSWorkspace::sharedWorkspace()
        .frontmostApplication()
        .filter(|app| *app != NSRunningApplication::currentApplication())
}

pub(crate) fn return_focus(native: &NSApplication, target: &NSRunningApplication) -> bool {
    if target.isTerminated() || target.isHidden() {
        return false;
    }
    let options = if objc2::available!(macos = 14.0) {
        native.yieldActivationToApplication(target);
        NSApplicationActivationOptions::empty()
    } else {
        // On macOS 12–13 the tray can still be active when we hand focus back.
        #[allow(deprecated)]
        NSApplicationActivationOptions::ActivateIgnoringOtherApps
    };
    target.activateWithOptions(options)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    ExitThenHide,
    ExitThenReopen,
    Hidden,
}

struct Transition {
    window_id: usize,
    phase: Phase,
    will_close_observer: Retained<ProtocolObject<dyn NSObjectProtocol>>,
    did_exit_fullscreen_observer: Retained<ProtocolObject<dyn NSObjectProtocol>>,
}

impl Drop for Transition {
    fn drop(&mut self) {
        let center = NSNotificationCenter::defaultCenter();
        // SAFETY: these are the tokens returned by the default notification center.
        unsafe {
            center.removeObserver(self.will_close_observer.as_ref());
            center.removeObserver(self.did_exit_fullscreen_observer.as_ref());
        }
    }
}

// Only the main window can close to tray. Its native identity changes when
// lightweight mode destroys and recreates it. AppKit delivers these events on
// the main thread, so we can keep the non-Send observer token there as well.
thread_local! {
    static TRANSITION: RefCell<Option<Transition>> = const { RefCell::new(None) };
}

fn clear(window_id: usize) {
    // Drop the observer outside the borrow, as unregistering it calls AppKit.
    drop(TRANSITION.with_borrow_mut(|slot| slot.take_if(|current| current.window_id == window_id)));
}

// Once hidden, only a show request consumes the saved fullscreen state.
fn update_phase(window_id: usize, next: Phase) -> Option<Phase> {
    TRANSITION.with_borrow_mut(|slot| {
        let current = slot
            .as_mut()
            .filter(|current| current.window_id == window_id)?;
        let previous = current.phase;
        if previous != Phase::Hidden {
            current.phase = next;
        }
        Some(previous)
    })
}

fn did_exit(window: &Window, window_id: usize) {
    let previous = update_phase(window_id, Phase::Hidden);
    if previous == Some(Phase::ExitThenHide) {
        if !crate::tray::hide_main_to_tray(window) {
            clear(window_id);
        }
    } else if previous == Some(Phase::ExitThenReopen) {
        clear(window_id);
        if let Err(error) = window.set_fullscreen(true) {
            log::warn!("Could not restore fullscreen after reopening: {error}");
        }
    }
}

/// Called from the native close event on the main thread.
pub fn close_to_tray(window: &Window) -> bool {
    let (Some(_mtm), Ok(ptr)) = (MainThreadMarker::new(), window.ns_window()) else {
        return false;
    };
    let window_id = ptr as usize;
    if !matches!(
        update_phase(window_id, Phase::ExitThenHide),
        Some(Phase::ExitThenHide | Phase::ExitThenReopen)
    ) {
        if !window.is_fullscreen().unwrap_or(false) {
            return false;
        }
        // SAFETY: Tauri owns this NSWindow and the close event is on its main thread.
        let native = unsafe { &*ptr.cast::<NSWindow>() };
        let handle = window.clone();
        let will_close_block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
            clear(window_id);
        });
        let did_exit_block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
            let handle = handle.clone();
            let finish = RcBlock::new(move || did_exit(&handle, window_id));
            // Let Tao's fullscreen delegate complete before another window operation.
            unsafe { NSOperationQueue::mainQueue().addOperationWithBlock(&finish) };
        });
        // SAFETY: subscribe only to the two specific NSWindow notifications on the main queue
        // instead of wildcard `None`, avoiding unrelated observer traffic while hidden.
        let center = NSNotificationCenter::defaultCenter();
        let will_close_observer = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSWindowWillCloseNotification),
                Some(native),
                Some(&NSOperationQueue::mainQueue()),
                &will_close_block,
            )
        };
        let did_exit_fullscreen_observer = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSWindowDidExitFullScreenNotification),
                Some(native),
                Some(&NSOperationQueue::mainQueue()),
                &did_exit_block,
            )
        };
        let previous = TRANSITION.with_borrow_mut(|slot| {
            slot.replace(Transition {
                window_id,
                phase: Phase::ExitThenHide,
                will_close_observer,
                did_exit_fullscreen_observer,
            })
        });
        drop(previous);
    }
    // Repeated close requests may also retry a failed native transition.
    if let Err(error) = window.set_fullscreen(false) {
        clear(window_id);
        log::warn!("Could not exit fullscreen to hide the main window: {error}");
    }
    true
}

/// A second instance or a deep link can also request a show from a worker thread.
pub fn show(window: &WebviewWindow) {
    let handle = window.clone();
    if let Err(error) = window.run_on_main_thread(move || {
        crate::tray::apply_tray_policy(handle.app_handle(), true);
        let _ = handle.unminimize();
        crate::window_fit::fit_to_work_area(&handle);
        if let Err(error) = handle.show() {
            log::warn!("Could not show the main window: {error}");
            return;
        }
        let _ = handle.emit("main-window-visibility-changed", ());
        let _ = handle.set_focus();
        let Ok(ptr) = handle.ns_window() else { return };
        let window_id = ptr as usize;
        if update_phase(window_id, Phase::ExitThenReopen) == Some(Phase::Hidden) {
            clear(window_id);
            if let Err(error) = handle.set_fullscreen(true) {
                log::warn!("Could not restore fullscreen after reopening: {error}");
            }
        }
    }) {
        log::warn!("Could not schedule showing the main window: {error}");
    }
}

struct WakeObserver {
    token: Retained<ProtocolObject<dyn NSObjectProtocol>>,
}

impl Drop for WakeObserver {
    fn drop(&mut self) {
        let center = NSWorkspace::sharedWorkspace().notificationCenter();
        // SAFETY: `self.token` was returned by `NSWorkspace::sharedWorkspace().notificationCenter()`.
        unsafe {
            center.removeObserver(self.token.as_ref());
        }
    }
}

thread_local! {
    static WAKE_OBSERVER: RefCell<Option<WakeObserver>> = const { RefCell::new(None) };
}

fn install_wake_observer_on_main_thread(app: AppHandle) {
    let already_registered = WAKE_OBSERVER.with_borrow(|slot| slot.is_some());
    if already_registered {
        return;
    }
    let app_for_block = app.clone();
    let wake_block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
        // Non-blocking: schedules debounced pool/proxy/domain refresh on the async runtime
        // so the AppKit main queue never blocks or deadlocks.
        crate::proxy::http_client::trigger_network_change_refresh(Some(app_for_block.clone()));
    });
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: `NSWorkspaceDidWakeNotification` is a static AppKit `NSNotificationName`;
    // `wake_block` only captures a Send + Sync `AppHandle` and dispatches non-blocking work.
    let token = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceDidWakeNotification),
            None,
            Some(&NSOperationQueue::mainQueue()),
            &wake_block,
        )
    };
    let previous = WAKE_OBSERVER.with_borrow_mut(|slot| slot.replace(WakeObserver { token }));
    drop(previous);
}

/// Register a process-lifetime macOS `NSWorkspaceDidWakeNotification` observer so wake
/// events immediately trigger debounced network/proxy/domain self-healing.
#[cfg(target_os = "macos")]
pub(crate) fn register_macos_wake_observer(app: tauri::AppHandle) {
    if MainThreadMarker::new().is_some() {
        install_wake_observer_on_main_thread(app);
        return;
    }
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        install_wake_observer_on_main_thread(handle);
    }) {
        log::warn!("Could not schedule macOS wake observer registration on main thread: {error}");
    }
}
