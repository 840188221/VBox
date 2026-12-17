//! 窗口外观：Windows 原生亚克力 / 模糊背景
//!
//! 主窗口本身是 `transparent: true`（内嵌 libmpv 需要），这里在此基础上叠加
//! 系统级 Acrylic 毛玻璃，让自定义标题栏 / 侧栏能透出桌面（类似微信 4.0）。
//! 内容区仍由前端 CSS 保持不透明，只在 html.acrylic-on 时让外壳半透明。
//!
//! 失败（旧系统 / 远程桌面 / 非 Windows）时静默回退，前端查询 `window_backdrop`
//! 得到 false，保持原来的不透明外观。

use std::sync::atomic::{AtomicBool, Ordering};

/// 窗口原生毛玻璃是否成功应用（由 setup / 设置开关写入）。
pub struct WindowBackdrop {
    pub acrylic: AtomicBool,
}

impl WindowBackdrop {
    pub fn new(acrylic: bool) -> Self {
        Self {
            acrylic: AtomicBool::new(acrylic),
        }
    }
}

/// 查询窗口毛玻璃是否生效（浏览器预览 / 非 Windows 恒为 false）。
#[tauri::command]
pub fn window_backdrop(state: tauri::State<'_, WindowBackdrop>) -> bool {
    state.acrylic.load(Ordering::SeqCst)
}

/// 运行时开关原生毛玻璃：设置页切换亚克力时立即重设 DWM 属性。
///
/// 启动时若亚克力关闭，窗口初始一直是不透明背景；只靠前端切换 CSS 类在部分
/// Windows 11 / WebView2 组合下不会重新触发系统 backdrop，表现为整页蒙一层灰。
/// 这里显式 apply / clear 一次，并返回是否实际生效。
#[tauri::command]
pub fn window_set_acrylic(
    app: tauri::AppHandle,
    state: tauri::State<'_, WindowBackdrop>,
    enabled: bool,
) -> bool {
    use tauri::Manager;
    let applied = if enabled {
        if let Some(window) = app.get_webview_window("main") {
            // 先清后设：强制 DWM 重新评估 backdrop，避免启动时关闭过导致不刷新。
            clear(&window);
            apply(&window)
        } else {
            false
        }
    } else {
        if let Some(window) = app.get_webview_window("main") {
            clear(&window);
        }
        false
    };
    state.acrylic.store(applied, Ordering::SeqCst);
    applied
}

/// 尝试给窗口应用原生毛玻璃，返回是否成功。
pub fn apply(window: &tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "windows")]
    {
        // 深色中性底，前端再按主题叠一层半透明主题色，浅色主题也不会发黑。
        let tint = Some((18, 18, 18, 100));
        if window_vibrancy::apply_acrylic(window, tint).is_ok() {
            eprintln!("[vbox] 窗口毛玻璃已启用：acrylic");
            return true;
        }
        // Win7 / 某些 Win10 版本没有 Acrylic，退回普通 blur。
        let blurred = window_vibrancy::apply_blur(window, tint).is_ok();
        if blurred {
            eprintln!("[vbox] 窗口毛玻璃已启用：blur（无 acrylic 支持）");
        } else {
            eprintln!("[vbox] 窗口毛玻璃不可用：保持不透明外壳");
        }
        blurred
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        false
    }
}

/// 清除原生毛玻璃（关闭亚克力开关时调用；失败静默忽略）。
pub fn clear(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        let _ = window_vibrancy::clear_acrylic(window);
        let _ = window_vibrancy::clear_blur(window);
        let _ = window_vibrancy::clear_mica(window);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
    }
}
