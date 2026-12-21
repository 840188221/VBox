//! 窗口外观：Windows 原生亚克力 / 模糊背景
//!
//! 主窗口本身是 `transparent: true`（内嵌 libmpv 需要），这里在此基础上叠加
//! 系统级 Acrylic 毛玻璃，让自定义标题栏 / 侧栏能透出桌面（类似微信 4.0）。
//! 内容区仍由前端 CSS 保持半透明，只在 html.acrylic-on 时让外壳透出玻璃。
//!
//! 关键：不走 window-vibrancy 在 Win11 上默认使用的 `DWMWA_SYSTEMBACKDROP_TYPE`
//! （那条路径在新版 WebView2 / Edge 138+ 上经常失效，表现为"开关开了却不透明"）。
//! 这里直接调用 user32 未公开 API `SetWindowCompositionAttribute` 的
//! `ACCENT_ENABLE_ACRYLICBLURBEHIND`，它是真正的亚克力：带 tint、跨 Win10/11 稳定、
//! 能透出桌面。window-vibrancy 只作为兜底（SWCA 不可用时的 blur / mica）。
//!
//! 失败（旧系统 / 远程桌面 / 非 Windows）时静默回退，前端查询 `window_backdrop`
//! 得到 false，前端据此把开关归位并给出提示，保持原来的不透明外观。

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
///
/// 策略：
/// 1. Win10/11 优先用 SWCA `AcrylicBlurBehind`（真亚克力，能透出桌面）；
/// 2. 失败则用 window-vibrancy 的 apply_acrylic（Win11 系统 backdrop / 老系统 SWCA）；
/// 3. 再失败退回普通 blur；都不行才保持不透明。
pub fn apply(window: &tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "windows")]
    {
        // 深色中性底 + 较低不透明度，让桌面能透出来；前端再按主题叠一层半透明主题色。
        // alpha=100（约 39%）在亮色主题下既能透出桌面又不至于过花。
        let tint = (18u8, 18u8, 18u8, 100u8);

        // 1) 首选：真亚克力（SWCA）。
        if swca::apply_acrylic(window, tint) {
            eprintln!("[vbox] 窗口毛玻璃已启用：SWCA acrylic");
            return true;
        }

        // 2) 兜底：window-vibrancy（0.8 会真实返回 DWM API 的错误）。
        if window_vibrancy::apply_acrylic(window, Some(tint)).is_ok() {
            eprintln!("[vbox] 窗口毛玻璃已启用：acrylic (window-vibrancy)");
            return true;
        }
        if window_vibrancy::apply_blur(window, Some(tint)).is_ok() {
            eprintln!("[vbox] 窗口毛玻璃已启用：blur（无 acrylic 支持）");
            return true;
        }

        eprintln!("[vbox] 窗口毛玻璃不可用：保持不透明外壳");
        false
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
        // SWCA 与 window-vibrancy 两条路径都清一遍，避免互相残留。
        swca::clear(window);
        let _ = window_vibrancy::clear_acrylic(window);
        let _ = window_vibrancy::clear_blur(window);
        let _ = window_vibrancy::clear_mica(window);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
    }
}

// ============================================================================
// Windows：直接调用 user32 未公开 API SetWindowCompositionAttribute
// ============================================================================
#[cfg(target_os = "windows")]
mod swca {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryA};

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }

    #[repr(C)]
    struct WindowCompositionAttribData {
        attrib: u32,
        pv_data: *mut c_void,
        cb_data: usize,
    }

    // ACCENT_STATE
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;
    const ACCENT_DISABLED: u32 = 0;
    // WINDOWCOMPOSITIONATTRIB: WCA_ACCENT_POLICY
    const WCA_ACCENT_POLICY: u32 = 0x13;

    type SetWindowCompositionAttributeFn =
        unsafe extern "system" fn(HWND, *mut WindowCompositionAttribData) -> i32;

    /// 动态加载 user32!SetWindowCompositionAttribute（未公开 API，无 import lib）。
    fn api() -> Option<SetWindowCompositionAttributeFn> {
        unsafe {
            // PCSTR 是 *const u8，用字节串并显式带 NUL 结尾。
            let module = LoadLibraryA(b"user32.dll\0".as_ptr());
            if module.is_null() {
                return None;
            }
            let proc = GetProcAddress(module, b"SetWindowCompositionAttribute\0".as_ptr())?;
            Some(std::mem::transmute::<
                unsafe extern "system" fn() -> isize,
                SetWindowCompositionAttributeFn,
            >(proc))
        }
    }

    fn set_accent(hwnd: HWND, state: u32, color: (u8, u8, u8, u8)) -> bool {
        let Some(func) = api() else {
            return false;
        };
        let (r, g, b, a) = color;
        // GradientColor 布局是 0xAABBGGRR（小端下按 R,G,B,A 拼字节）。
        let gradient = (r as u32) | ((g as u32) << 8) | ((b as u32) << 16) | ((a as u32) << 24);
        let mut policy = AccentPolicy {
            accent_state: state,
            // Acrylic 的 AccentFlags 必须为 0；否则退化为普通 blur。
            accent_flags: 0,
            gradient_color: gradient,
            animation_id: 0,
        };
        let mut data = WindowCompositionAttribData {
            attrib: WCA_ACCENT_POLICY,
            pv_data: &mut policy as *mut _ as *mut c_void,
            cb_data: std::mem::size_of_val(&policy),
        };
        // SAFETY: hwnd 来自 Tauri 窗口；data 内指针指向栈上有效的 policy，cb_data 正确。
        unsafe { func(hwnd, &mut data) != 0 }
    }

    /// 应用真正的 AcrylicBlurBehind。返回 false 表示 API 不可用或调用失败。
    pub fn apply_acrylic(window: &tauri::WebviewWindow, color: (u8, u8, u8, u8)) -> bool {
        let Ok(hwnd) = window.hwnd() else {
            return false;
        };
        // windows crate 的 HWND 与 windows-sys 的 HWND 都是 *mut c_void 的 newtype，
        // 底层是同一个句柄值，直接转原始指针再构造。
        let hwnd = hwnd.0 as HWND;
        set_accent(hwnd, ACCENT_ENABLE_ACRYLICBLURBEHIND, color)
    }

    /// 清除 SWCA 设置的 accent 策略。
    pub fn clear(window: &tauri::WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = hwnd.0 as HWND;
        let _ = set_accent(hwnd, ACCENT_DISABLED, (0, 0, 0, 0));
    }
}
