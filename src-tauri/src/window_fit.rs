//! 恢复主窗口的可用尺寸，并收回显示器工作区内。
//!
//! window-state 插件恢复位置时只检查窗口是否和某个显示器的整块区域有交集，
//! 不看任务栏 / Dock 占掉的部分。窗口底部若曾被拖到任务栏下面，每次启动都会
//! 恢复到同一位置，底部按钮（例如更新弹窗的按钮）一直被挡住。
//! 插件也会原样恢复异常小的非零尺寸（#9496），不能只依赖系统的最小尺寸限制。

use tauri::utils::config::WindowConfig;
use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow, Window};

/// 物理像素下的矩形。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Rect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

/// Wayland 等环境可读取尺寸，但窗口位置由合成器管理。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WindowGeometry {
    position: Option<PhysicalPosition<i32>>,
    size: PhysicalSize<u32>,
}

/// 将默认内容区尺寸转换为物理外框尺寸。
fn outer_size(
    logical: LogicalSize<f64>,
    scale: f64,
    frame: PhysicalSize<u32>,
) -> PhysicalSize<u32> {
    let inner = logical.to_physical::<u32>(scale);
    PhysicalSize::new(
        inner.width.saturating_add(frame.width),
        inner.height.saturating_add(frame.height),
    )
}

/// 判定下限不加外框，恢复目标仍按默认内容区尺寸加外框。
fn size_bounds(
    config: &WindowConfig,
    scale: f64,
    frame: PhysicalSize<u32>,
) -> (PhysicalSize<u32>, PhysicalSize<u32>) {
    // Windows 无边框窗口的系统最小尺寸约束整窗，阴影 inset 不能再加到阈值上。
    // macOS / Linux 的最小内容区外还可能有边框，用这个保守下限也不会误判。
    let minimum = LogicalSize::new(
        config.min_width.unwrap_or(0.0),
        config.min_height.unwrap_or(0.0),
    )
    .to_physical(scale);
    let default = outer_size(LogicalSize::new(config.width, config.height), scale, frame);
    (minimum, default)
}

/// 过小的维度恢复默认值，过大的缩到工作区，再把位置夹到工作区内。
/// 正常尺寸保持不变；小屏幕以工作区为限，避免每次显示都重复修正。
fn fit_into(
    window: WindowGeometry,
    work: Rect,
    minimum: PhysicalSize<u32>,
    default: PhysicalSize<u32>,
) -> Option<WindowGeometry> {
    if work.width == 0 || work.height == 0 {
        return None;
    }
    let fit_dimension = |current: u32, minimum: u32, default: u32, available: u32| {
        if current < minimum.min(available) {
            default.max(minimum).min(available)
        } else {
            current.min(available)
        }
    };
    let width = fit_dimension(window.size.width, minimum.width, default.width, work.width);
    let height = fit_dimension(
        window.size.height,
        minimum.height,
        default.height,
        work.height,
    );
    let max_x = work.x.saturating_add((work.width - width) as i32);
    let max_y = work.y.saturating_add((work.height - height) as i32);
    let fitted = WindowGeometry {
        position: window.position.map(|position| {
            PhysicalPosition::new(
                position.x.clamp(work.x, max_x),
                position.y.clamp(work.y, max_y),
            )
        }),
        size: PhysicalSize::new(width, height),
    };
    (fitted != window).then_some(fitted)
}

/// LuchiKey 版：Windows 上带系统边框的窗口，系统报的外框（GetWindowRect）左、右、下各比看得见
/// 的部分多出一圈缩放边，上边没有（在标题栏里）。窗口贴边或贴靠（Win+←）时这一圈本来就落在
/// 工作区外面：按这一圈把工作区放宽，贴好的窗口才不会被当成越界、下次打开时被挪开几个像素。
///
/// 这一圈有多宽：外框比内容区每边宽出来的部分，去掉紧贴内容区、看得见的那条边线。边线的
/// 粗细是缩放比例的整数部分（至少 1 像素）：
///
/// - 200% 在真机上量过：每边宽出 13 像素，其中 2 像素是边线，11 像素看不见；
/// - 100% 是常见的文档值 8、1、7；
/// - 125% / 150% / 175% / 225% / 250% / 300% 没有实测。按这条规则，用 Windows 报的每边宽度
///   （9 / 11 / 12 / 14 / 16 / 18，`GetSystemMetricsForDpi` 的 SM_CXSIZEFRAME 加
///   SM_CXPADDEDBORDER，在这台机器上读的）算出看不见的部分是 8 / 10 / 11 / 12 / 14 / 15，和
///   Qt 5.15 按实测值拟合的公式（qwindowswindow.cpp 的 `invisibleMargins`）给的数一样。
///
/// 算少了无害（贴好的窗口被挪开一两个像素）；算多了，看得见的边框会有一两个像素压到任务栏
/// 下面，内容区不会。
fn widen_by_hidden_border(work: Rect, frame: PhysicalSize<u32>, scale: f64) -> Rect {
    if work.width == 0 || work.height == 0 {
        // 读不到工作区：保持为空，`fit_into` 据此不动窗口
        return work;
    }
    let edge_line = if scale.is_finite() && scale >= 1.0 {
        scale.floor() as u32
    } else {
        1
    };
    let border = (frame.width / 2).saturating_sub(edge_line);
    Rect {
        x: work.x.saturating_sub_unsigned(border),
        y: work.y,
        width: work.width.saturating_add(border.saturating_mul(2)),
        height: work.height.saturating_add(border),
    }
}

/// 窗口状态恢复后、首次显示或从托盘唤回时调用。
#[cfg(not(target_os = "linux"))]
pub fn fit_to_work_area<R: Runtime>(window: &WebviewWindow<R>) {
    // LuchiKey 版：读窗口几何、算修正、应用修正这几步挪进了 `fit_window`，和控制台窗口共用
    // （`fit_to_work_area_with`）；这里只剩「大小从窗口配置里取」。合并上游对这个函数的改动
    // 时，把改动落到 `fit_window` 里。
    let Some(config) = window
        .app_handle()
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == window.label())
    else {
        return;
    };
    fit_window(&window.as_ref().window(), None, |scale, frame| {
        size_bounds(config, scale, frame)
    });
}

/// Linux 下 WebKitGTK 的字号 DPI 缩放（`layout_scale`）会叠加在 GTK surface 缩放之上，
/// 逻辑配置尺寸需乘以二者乘积后才能与物理外框做边界比较。
#[cfg(any(target_os = "linux", test))]
fn effective_linux_bounds_scale(surface_scale: f64, layout_scale: f64) -> f64 {
    if layout_scale.is_finite() && layout_scale > 0.0 {
        surface_scale * layout_scale
    } else {
        surface_scale
    }
}

/// 窗口未命中 `current_monitor()` 而回退到 `primary_monitor()` 时，目标工作区属于主屏，
/// 应优先采用目标显示器的缩放比例而非旧屏/未初始化的窗口缩放比例。
fn resolve_fit_scale(
    window_scale: Option<f64>,
    monitor_scale: f64,
    used_primary_fallback: bool,
) -> Option<f64> {
    let valid = |s: f64| s.is_finite() && s > 0.0;
    let valid_window = window_scale.filter(|s| valid(*s));
    let valid_monitor = valid(monitor_scale).then_some(monitor_scale);
    if used_primary_fallback {
        valid_monitor.or(valid_window)
    } else {
        valid_window.or(valid_monitor)
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn fit_linux_window<R: Runtime>(
    window: &Window<R>,
    gtk_window: &gtk::ApplicationWindow,
) {
    use gtk::prelude::{GtkWindowExt, WidgetExt};

    let Some(surface) = gtk_window.window() else {
        return;
    };
    let Some(config) = window
        .app_handle()
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == window.label())
    else {
        return;
    };
    // Tao's cached outer size is initially populated from the window origin.
    // Read both sizes from the mapped GTK surface before its first configure.
    let scale = gtk_window.scale_factor() as f64;
    if !scale.is_finite() || scale <= 0.0 {
        return;
    }
    let layout_scale = crate::linux_window_geometry::layout_scale(gtk_window);
    let (width, height) = gtk_window.size();
    let frame = surface.frame_extents();
    let outer =
        LogicalSize::new(frame.width().max(width), frame.height().max(height)).to_physical(scale);
    let inner = LogicalSize::new(width, height).to_physical(scale);
    fit_window(window, Some((outer, inner)), |s, f| {
        size_bounds(config, effective_linux_bounds_scale(s, layout_scale), f)
    });
}

/// LuchiKey 版：给不在 `tauri.conf.json` 里的窗口（代码里建的控制台窗口）做同样的修正，最小
/// 和默认的内容区大小由调用方给。
pub fn fit_to_work_area_with<R: Runtime>(
    window: &WebviewWindow<R>,
    minimum: LogicalSize<f64>,
    default: LogicalSize<f64>,
) {
    fit_window(&window.as_ref().window(), None, |scale, frame| {
        let minimum: PhysicalSize<u32> = minimum.to_physical(scale);
        (minimum, outer_size(default, scale, frame))
    });
}

/// 读窗口几何、算出修正、应用修正。`bounds` 按窗口的缩放比例和外框大小给出（最小内容区
/// 大小，默认外框大小），都是物理像素。
fn fit_window<R: Runtime>(
    window: &Window<R>,
    native_sizes: Option<(PhysicalSize<u32>, PhysicalSize<u32>)>,
    bounds: impl FnOnce(f64, PhysicalSize<u32>) -> (PhysicalSize<u32>, PhysicalSize<u32>),
) {
    // 不把最小化的临时尺寸当成损坏；最大化 / 全屏窗口由系统负责。
    if window.is_minimized().unwrap_or(false)
        || window.is_maximized().unwrap_or(false)
        || window.is_fullscreen().unwrap_or(false)
    {
        return;
    }
    let (size, inner) = if let Some(sizes) = native_sizes {
        sizes
    } else {
        let (Ok(outer), Ok(inner)) = (window.outer_size(), window.inner_size()) else {
            return;
        };
        (outer, inner)
    };
    let (monitor, used_primary_fallback) = match window.current_monitor().ok().flatten() {
        Some(monitor) => (monitor, false),
        None => match window.primary_monitor().ok().flatten() {
            Some(monitor) => (monitor, true),
            None => return,
        },
    };
    let work = monitor.work_area();
    let current = WindowGeometry {
        // 位置不可用只跳过位置修正，仍恢复异常尺寸。
        position: window.outer_position().ok(),
        size,
    };
    let work = Rect {
        x: work.position.x,
        y: work.position.y,
        width: work.size.width,
        height: work.size.height,
    };
    let Some(scale) = resolve_fit_scale(
        window.scale_factor().ok(),
        monitor.scale_factor(),
        used_primary_fallback,
    ) else {
        return;
    };
    let frame = PhysicalSize::new(
        size.width.saturating_sub(inner.width),
        size.height.saturating_sub(inner.height),
    );
    // LuchiKey 版：带系统边框的窗口（控制台窗口；Windows 上主窗口没有系统边框，不走这里）
    // 按外框里看不见的那一圈放宽工作区，见 `widen_by_hidden_border`。
    let allowed = if cfg!(windows) && window.is_decorated().unwrap_or(false) {
        widen_by_hidden_border(work, frame, scale)
    } else {
        work
    };
    let (minimum, default) = bounds(scale, frame);
    let Some(fitted) = fit_into(current, allowed, minimum, default) else {
        return;
    };
    if fitted.size != current.size {
        // set_size 接收内容区尺寸；同时支持放大和缩小，避免无符号减法下溢。
        if let Err(error) = window.set_size(PhysicalSize::new(
            fitted.size.width.saturating_sub(frame.width).max(1),
            fitted.size.height.saturating_sub(frame.height).max(1),
        )) {
            log::warn!("修正窗口 {} 的尺寸失败: {error}", window.label());
            return;
        }
    }
    if let Some(position) = fitted.position {
        if let Err(error) = window.set_position(position) {
            log::warn!("修正窗口 {} 的位置失败: {error}", window.label());
            return;
        }
    }
    log::info!(
        "已请求修正窗口 {}: {current:?} -> {fitted:?} (工作区 {work:?}, 放宽后 {allowed:?}, 缩放 {scale})",
        window.label()
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn rect(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    const fn geometry(x: i32, y: i32, width: u32, height: u32) -> WindowGeometry {
        WindowGeometry {
            position: Some(PhysicalPosition::new(x, y)),
            size: PhysicalSize::new(width, height),
        }
    }

    // 1920×1080 显示器，底部 48px 任务栏
    const WORK: Rect = rect(0, 0, 1920, 1032);
    const MINIMUM: PhysicalSize<u32> = PhysicalSize::new(1000, 560);
    const DEFAULT: PhysicalSize<u32> = PhysicalSize::new(1100, 650);

    fn windows_size_bounds(
        scale: f64,
        frame: PhysicalSize<u32>,
    ) -> (PhysicalSize<u32>, PhysicalSize<u32>) {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
        let window = serde_json::from_value(config["app"]["windows"][0].clone()).unwrap();
        size_bounds(&window, scale, frame)
    }

    #[test]
    fn system_minimum_window_with_shadow_insets_is_left_alone() {
        let work = rect(0, 0, 3840, 2160);
        for (scale, frame_width, frame_height) in
            [(1.0, 16, 9), (1.25, 20, 11), (1.5, 24, 14), (2.0, 32, 18)]
        {
            let frame = PhysicalSize::new(frame_width, frame_height);
            let (minimum, default) = windows_size_bounds(scale, frame);
            // Windows 的无边框最小整窗不包含 WM_NCCALCSIZE 扣掉的阴影 inset。
            let system_minimum = LogicalSize::new(1000.0, 560.0).to_physical::<u32>(scale);
            for size in [
                system_minimum,
                PhysicalSize::new(system_minimum.width, default.height),
                PhysicalSize::new(default.width, system_minimum.height),
                PhysicalSize::new(
                    system_minimum.width + frame.width,
                    system_minimum.height + frame.height,
                ),
            ] {
                for position in [Some(PhysicalPosition::new(100, 100)), None] {
                    assert_eq!(
                        fit_into(WindowGeometry { position, size }, work, minimum, default),
                        None,
                        "normal minimum window changed at scale {scale}, size {size:?}",
                    );
                }
            }
        }
    }

    /// #10369：最小尺寸超过工作区时，一拖边框窗口就被系统撑出屏幕，再也缩不回来。
    #[test]
    fn windows_minimum_fits_small_scaled_screens() {
        // 去掉 48 逻辑像素任务栏后的工作区：1080p 的 175%、768p 笔记本的 125%
        for (scale, width, height) in [(1.75, 1920, 996), (1.25, 1366, 708)] {
            let (minimum, _) = windows_size_bounds(scale, PhysicalSize::new(0, 0));
            assert!(
                minimum.width <= width && minimum.height <= height,
                "minimum {minimum:?} exceeds {width}x{height} at scale {scale}",
            );
        }
    }

    #[test]
    fn undersized_dimensions_with_shadow_insets_still_recover() {
        let (minimum, default) = windows_size_bounds(1.25, PhysicalSize::new(20, 11));
        assert_eq!(default, PhysicalSize::new(1395, 824));
        for (width, height, expected_width, expected_height) in [
            (180, 30, 1395, 824),
            (0, 0, 1395, 824),
            (1249, 900, 1395, 900),
            (1500, 699, 1500, 824),
        ] {
            for position in [Some(PhysicalPosition::new(100, 100)), None] {
                assert_eq!(
                    fit_into(
                        WindowGeometry {
                            position,
                            size: PhysicalSize::new(width, height),
                        },
                        WORK,
                        minimum,
                        default,
                    ),
                    Some(WindowGeometry {
                        position,
                        size: PhysicalSize::new(expected_width, expected_height),
                    }),
                );
            }
        }
    }

    #[test]
    fn corrupted_saved_strip_recovers_to_default_size() {
        // #9496: a nonzero strip inside the work area must not survive restoration.
        for (width, height) in [(180, 30), (0, 0), (1, 1)] {
            assert_eq!(
                fit_into(geometry(100, 100, width, height), WORK, MINIMUM, DEFAULT),
                Some(geometry(100, 100, 1100, 650))
            );
        }
    }

    #[test]
    fn unavailable_position_does_not_block_size_recovery() {
        for (width, height, expected_width, expected_height) in [
            (180, 30, 1100, 650),
            (0, 0, 1100, 650),
            (1400, 30, 1400, 650),
            (30, 800, 1100, 800),
            (2400, 1400, 1920, 1032),
        ] {
            let current = WindowGeometry {
                position: None,
                size: PhysicalSize::new(width, height),
            };
            assert_eq!(
                fit_into(current, WORK, MINIMUM, DEFAULT),
                Some(WindowGeometry {
                    position: None,
                    size: PhysicalSize::new(expected_width, expected_height),
                }),
            );
        }
    }

    #[test]
    fn normal_size_without_position_is_left_alone() {
        let current = WindowGeometry {
            position: None,
            size: PhysicalSize::new(1400, 800),
        };
        assert_eq!(fit_into(current, WORK, MINIMUM, DEFAULT), None);
    }

    #[test]
    fn small_work_area_without_position_is_stable_after_recovery() {
        let work = rect(-800, 100, 800, 500);
        let current = WindowGeometry {
            position: None,
            size: PhysicalSize::new(180, 30),
        };
        let recovered = fit_into(current, work, MINIMUM, DEFAULT).unwrap();
        assert_eq!(
            recovered,
            WindowGeometry {
                position: None,
                size: PhysicalSize::new(800, 500),
            },
        );
        assert_eq!(fit_into(recovered, work, MINIMUM, DEFAULT), None);
    }

    #[test]
    fn unavailable_work_area_without_position_does_not_collapse_the_window() {
        let current = WindowGeometry {
            position: None,
            size: PhysicalSize::new(180, 30),
        };
        for work in [rect(0, 0, 0, 1032), rect(0, 0, 1920, 0)] {
            assert_eq!(fit_into(current, work, MINIMUM, DEFAULT), None);
        }
    }

    #[test]
    fn window_inside_the_work_area_is_left_alone() {
        assert_eq!(
            fit_into(geometry(100, 100, 1000, 650), WORK, MINIMUM, DEFAULT),
            None
        );
        assert_eq!(
            fit_into(geometry(0, 0, 1920, 1032), WORK, MINIMUM, DEFAULT),
            None
        );
    }

    #[test]
    fn window_is_fitted_into_the_work_area() {
        for (case, window, expected) in [
            // #9206：窗口底部压在任务栏下 100px
            (
                "window_under_the_taskbar_moves_up",
                geometry(300, 482, 1000, 650),
                geometry(300, 382, 1000, 650),
            ),
            (
                "window_past_the_left_and_top_edges_moves_in",
                geometry(-200, -40, 1000, 650),
                geometry(0, 0, 1000, 650),
            ),
            // 在更大的显示器上保存了尺寸，之后换成小屏
            (
                "window_larger_than_the_work_area_shrinks_to_it",
                geometry(50, 50, 2400, 1400),
                geometry(0, 0, 1920, 1032),
            ),
            (
                "recovered_window_near_screen_edge_moves_back_into_work_area",
                geometry(1700, 950, 180, 30),
                geometry(820, 382, 1100, 650),
            ),
        ] {
            assert_eq!(
                fit_into(window, WORK, MINIMUM, DEFAULT),
                Some(expected),
                "{case}"
            );
        }
    }

    #[test]
    fn secondary_monitor_with_negative_coordinates() {
        // 主屏左侧的副屏，任务栏在左边 60px
        let work = rect(-1860, 0, 1860, 1080);
        assert_eq!(
            fit_into(geometry(-1950, 200, 1000, 650), work, MINIMUM, DEFAULT),
            Some(geometry(-1860, 200, 1000, 650))
        );
        assert_eq!(
            fit_into(geometry(-1500, 200, 1000, 650), work, MINIMUM, DEFAULT),
            None
        );
    }

    #[test]
    fn only_the_corrupted_dimension_is_reset() {
        assert_eq!(
            fit_into(geometry(100, 100, 1400, 30), WORK, MINIMUM, DEFAULT),
            Some(geometry(100, 100, 1400, 650))
        );
        assert_eq!(
            fit_into(geometry(100, 100, 30, 800), WORK, MINIMUM, DEFAULT),
            Some(geometry(100, 100, 1100, 800))
        );
    }

    #[test]
    fn logical_bounds_account_for_dpi_and_window_frame() {
        let frame = PhysicalSize::new(16, 39);
        let (minimum, default) = windows_size_bounds(1.5, frame);
        assert_eq!(minimum, PhysicalSize::new(1500, 840));
        assert_eq!(default, PhysicalSize::new(1666, 1014));
        assert_eq!(
            fit_into(geometry(100, 100, 180, 30), WORK, minimum, default),
            Some(geometry(100, 18, 1666, 1014))
        );
        assert_eq!(
            fit_into(geometry(100, 18, 1666, 1014), WORK, minimum, default),
            None
        );
    }

    #[test]
    fn work_area_smaller_than_minimum_is_stable_after_recovery() {
        let work = rect(0, 0, 800, 500);
        let recovered = fit_into(geometry(100, 100, 180, 30), work, MINIMUM, DEFAULT).unwrap();
        assert_eq!(recovered, geometry(0, 0, 800, 500));
        assert_eq!(fit_into(recovered, work, MINIMUM, DEFAULT), None);
    }

    #[test]
    fn unavailable_work_area_does_not_collapse_the_window() {
        for work in [rect(0, 0, 0, 1032), rect(0, 0, 1920, 0)] {
            assert_eq!(
                fit_into(geometry(100, 100, 1100, 650), work, MINIMUM, DEFAULT),
                None
            );
        }
    }

    // LuchiKey 版：2026-11-23 在真机上遇到的那一次。旧版本记下的控制台窗口大小（内容区
    // 2400×1559，加上边框是 2426×1630）被恢复到 2560×1504 的工作区里（缩放 2），窗口底部伸到
    // 任务栏下面。最小 820×560、默认 1200×820 是控制台窗口的大小（逻辑像素）。
    #[test]
    fn restored_console_window_taller_than_the_work_area_is_pulled_back() {
        let scale = 2.0;
        let frame = PhysicalSize::new(26, 71);
        // 每边宽出 13 像素，其中 2 像素是看得见的边线：工作区左、右、下各放宽 11
        let work = widen_by_hidden_border(rect(0, 0, 2560, 1504), frame, scale);
        assert_eq!(work, rect(-11, 0, 2582, 1515));
        let minimum: PhysicalSize<u32> = LogicalSize::new(820.0, 560.0).to_physical(scale);
        let default = outer_size(LogicalSize::new(1200.0, 820.0), scale, frame);
        let fitted = fit_into(geometry(49, 0, 2426, 1630), work, minimum, default)
            .expect("the window must be corrected");
        // 宽度放得下，不动；高度收到看得见的下边缘正好落在任务栏上沿（外框下面看不见的那
        // 11 像素在任务栏后面）；位置已经在工作区里，留在原处
        assert_eq!(fitted, geometry(49, 0, 2426, 1515));
        // 再修一次不会再变
        assert_eq!(fit_into(fitted, work, minimum, default), None);
    }

    // LuchiKey 版：贴靠在左半屏、右半屏的控制台窗口。系统摆的位置就是外框左边在屏幕外面、
    // 底边比工作区多出一圈，不是越界。
    #[test]
    fn snapped_window_with_a_system_frame_is_left_alone() {
        // (缩放, 边框, 工作区, 贴左, 贴右)
        let cases = [
            (
                1.0,
                PhysicalSize::new(16, 39),
                rect(0, 0, 1920, 1040),
                geometry(-7, 0, 974, 1047),
                geometry(953, 0, 974, 1047),
            ),
            (
                2.0,
                PhysicalSize::new(26, 71),
                rect(0, 0, 3840, 2064),
                geometry(-11, 0, 1942, 2075),
                geometry(1909, 0, 1942, 2075),
            ),
        ];
        for (scale, frame, work, left, right) in cases {
            let widened = widen_by_hidden_border(work, frame, scale);
            let minimum: PhysicalSize<u32> = LogicalSize::new(820.0, 560.0).to_physical(scale);
            let default = outer_size(LogicalSize::new(1200.0, 820.0), scale, frame);
            for snapped in [left, right] {
                assert_eq!(fit_into(snapped, widened, minimum, default), None);
                // 不放宽的话，贴好的窗口会被当成越界挪开
                assert!(fit_into(snapped, work, minimum, default).is_some());
            }
        }
    }

    // LuchiKey 版：边线按缩放比例的整数部分算。每边宽度是 Windows 在各缩放比例下报的
    // SM_CXSIZEFRAME + SM_CXPADDEDBORDER，算出来看不见的部分和 Qt 按实测值拟合的数一样（200%
    // 的 11 在真机上量过）。四舍五入的话 150% / 175% / 250% 会各少算 1。
    #[test]
    fn hidden_border_follows_the_scale() {
        let work = rect(0, 0, 1000, 1000);
        for (scale, side, hidden) in [
            (1.0, 8, 7),
            (1.25, 9, 8),
            (1.5, 11, 10),
            (1.75, 12, 11),
            (2.0, 13, 11),
            (2.25, 14, 12),
            (2.5, 16, 14),
            (3.0, 18, 15),
        ] {
            let frame = PhysicalSize::new(side * 2, 40);
            assert_eq!(
                widen_by_hidden_border(work, frame, scale),
                rect(-(hidden as i32), 0, 1000 + 2 * hidden, 1000 + hidden),
                "scale {scale}"
            );
        }
    }

    #[test]
    fn work_area_is_only_widened_when_there_is_one_and_a_frame() {
        let frame = PhysicalSize::new(16, 39);
        assert_eq!(
            widen_by_hidden_border(rect(0, 0, 1920, 1040), frame, 1.0),
            rect(-7, 0, 1934, 1047)
        );
        // 读不到工作区：保持为空，窗口不动
        for work in [rect(0, 0, 0, 1032), rect(0, 0, 1920, 0)] {
            assert_eq!(widen_by_hidden_border(work, frame, 1.0), work);
        }
        // 外框和内容区一样宽（没有这一圈）：不放宽
        let no_side_frame = PhysicalSize::new(0, 31);
        assert_eq!(widen_by_hidden_border(WORK, no_side_frame, 1.0), WORK);
        // 缩放比例读得不正常时，边线按 1 像素算
        assert_eq!(
            widen_by_hidden_border(rect(0, 0, 1920, 1040), frame, f64::NAN),
            rect(-7, 0, 1934, 1047)
        );
        // 主屏左侧的副屏：坐标是负的也一样
        assert_eq!(
            widen_by_hidden_border(rect(-1860, 0, 1860, 1080), frame, 1.0),
            rect(-1867, 0, 1874, 1087)
        );
    }

    #[test]
    fn linux_bounds_scale_applies_fractional_layout_scale() {
        assert!((effective_linux_bounds_scale(1.0, 1.25) - 1.25).abs() < 1e-9);
        assert!((effective_linux_bounds_scale(2.0, 1.25) - 2.5).abs() < 1e-9);
        assert!((effective_linux_bounds_scale(2.0, f64::NAN) - 2.0).abs() < 1e-9);
        assert!((effective_linux_bounds_scale(2.0, 0.0) - 2.0).abs() < 1e-9);
    }

    #[test]
    fn resolve_fit_scale_prefers_monitor_scale_when_falling_back_to_primary() {
        // Window is on its own monitor -> prefer window's scale factor.
        assert_eq!(resolve_fit_scale(Some(1.5), 2.0, false), Some(1.5));
        // Current monitor missing -> fell back to primary monitor; prefer primary monitor's scale.
        assert_eq!(resolve_fit_scale(Some(1.5), 2.0, true), Some(2.0));
        // Invalid monitor scale falls back to valid window scale, and vice versa.
        assert_eq!(resolve_fit_scale(Some(1.5), f64::NAN, true), Some(1.5));
        assert_eq!(resolve_fit_scale(Some(0.0), 1.25, false), Some(1.25));
        assert_eq!(resolve_fit_scale(None, 0.0, true), None);
    }
}
