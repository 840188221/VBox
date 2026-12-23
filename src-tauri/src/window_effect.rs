//! 窗口外观：Windows 原生亚克力 / 模糊 / Mica 背景
//!
//! 主窗口本身是 `transparent: true`（内嵌 libmpv 需要），这里在此基础上叠加
//! 系统级背景材质，让自定义标题栏 / 侧栏能透出桌面。内容区仍由前端 CSS 在
//! `html.glass-on` 时保持半透明。
//!
//! 关键：Acrylic 不走 window-vibrancy 在 Win11 上默认使用的
//! `DWMWA_SYSTEMBACKDROP_TYPE`（那条路径在新版 WebView2 / Edge 138+ 上经常失效，
//! 表现为"开关开了却不透明"）。这里直接调用 user32 未公开 API
//! `SetWindowCompositionAttribute` 的 `ACCENT_ENABLE_ACRYLICBLURBEHIND`，
//! 它是真正的亚克力：带 tint、跨 Win10/11 稳定、能透出桌面。
//! window-vibrancy 只作为兜底（SWCA 不可用时的 blur / mica）。
//!
//! 偏好持久化到 `<app_data_dir>/window_effect.json`：启动时在窗口创建后、显示前
//! 只应用一次选中的材质；前端切换效果会保存偏好并重启应用，避免运行中反复
//! clear/apply 引发的 DWM 不刷新问题。

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

const PREFS_FILE: &str = "window_effect.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BackdropMode {
    Off,
    Acrylic,
    Mica,
    MicaArt,
}

impl BackdropMode {
    pub fn default_windows() -> Self {
        if cfg!(target_os = "windows") {
            Self::Acrylic
        } else {
            Self::Off
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('_', "-").as_str() {
            "off" | "none" => Some(Self::Off),
            "acrylic" => Some(Self::Acrylic),
            "mica" => Some(Self::Mica),
            "mica-art" | "mica-alt" | "micaart" | "micaalt" => Some(Self::MicaArt),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Acrylic => "acrylic",
            Self::Mica => "mica",
            Self::MicaArt => "mica-art",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct BackdropPrefs {
    mode: Option<BackdropMode>,
    dark: Option<bool>,
}

/// 窗口原生背景材质状态（由 setup / 设置开关写入）。
pub struct WindowBackdrop {
    prefs: Mutex<BackdropPrefs>,
    applied: AtomicBool,
    prefs_path: PathBuf,
}

impl WindowBackdrop {
    pub fn load(data_dir: &Path) -> Self {
        let prefs_path = data_dir.join(PREFS_FILE);
        let prefs = fs::read_to_string(&prefs_path)
            .ok()
            .and_then(|text| serde_json::from_str::<BackdropPrefs>(&text).ok())
            .unwrap_or_default();
        Self {
            prefs: Mutex::new(prefs),
            applied: AtomicBool::new(false),
            prefs_path,
        }
    }

    pub fn mode(&self) -> BackdropMode {
        self.lock_prefs().mode.unwrap_or_else(BackdropMode::default_windows)
    }

    pub fn dark(&self) -> Option<bool> {
        self.lock_prefs().dark
    }

    pub fn set_applied(&self, applied: bool) {
        self.applied.store(applied, Ordering::SeqCst);
    }

    fn lock_prefs(&self) -> std::sync::MutexGuard<'_, BackdropPrefs> {
        self.prefs.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn record(&self, mode: BackdropMode, dark: Option<bool>, applied: bool) {
        let prefs = BackdropPrefs {
            mode: Some(mode),
            dark,
        };
        *self.lock_prefs() = prefs;
        self.applied.store(applied, Ordering::SeqCst);
        self.save_prefs(prefs);
    }

    fn save_prefs(&self, prefs: BackdropPrefs) {
        if let Some(parent) = self.prefs_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(text) = serde_json::to_string_pretty(&prefs) {
            if let Err(err) = fs::write(&self.prefs_path, text) {
                eprintln!("[vbox] 保存窗口效果偏好失败：{err}");
            }
        }
    }
}

/// 查询窗口原生背景材质是否生效（关闭 / 不支持 / 非 Windows 恒为 false）。
#[tauri::command]
pub fn window_backdrop(state: tauri::State<'_, WindowBackdrop>) -> bool {
    state.applied.load(Ordering::SeqCst)
}

/// 查询当前持久化的窗口背景模式（供前端启动时核对是否需要同步）。
#[tauri::command]
pub fn window_backdrop_mode(state: tauri::State<'_, WindowBackdrop>) -> String {
    state.mode().as_str().to_string()
}

/// 保存窗口背景模式但不立即应用（由前端在重启前调用，重启后 setup 统一应用）。
#[tauri::command]
pub fn window_save_backdrop(
    state: tauri::State<'_, WindowBackdrop>,
    mode: String,
    dark: Option<bool>,
) -> bool {
    let Some(parsed) = BackdropMode::parse(&mode) else {
        return false;
    };
    let applied = state.applied.load(Ordering::SeqCst);
    state.record(parsed, dark, applied);
    true
}

/// 运行时应用窗口背景模式并持久化（用于启动后同步旧偏好 / 迁移兼容）。
#[tauri::command]
pub fn window_set_backdrop(
    app: tauri::AppHandle,
    state: tauri::State<'_, WindowBackdrop>,
    mode: String,
    dark: Option<bool>,
) -> bool {
    use tauri::Manager;
    let Some(parsed) = BackdropMode::parse(&mode) else {
        return false;
    };
    let dark = dark.or_else(|| state.dark());
    let applied = match app.get_webview_window("main") {
        Some(window) => {
            if parsed != BackdropMode::Off {
                clear(&window);
            }
            apply(&window, parsed, dark)
        }
        None => false,
    };
    state.record(parsed, dark, applied);
    applied
}

/// 同步主题明暗到 Mica / Mica Art 的 DWM 深色属性（不重新应用 backdrop）。
#[tauri::command]
pub fn window_set_backdrop_dark(
    app: tauri::AppHandle,
    state: tauri::State<'_, WindowBackdrop>,
    dark: bool,
) -> bool {
    use tauri::Manager;
    let mode = state.mode();
    let applied = state.applied.load(Ordering::SeqCst);
    state.record(mode, Some(dark), applied);
    if let Some(window) = app.get_webview_window("main") {
        if matches!(mode, BackdropMode::Mica | BackdropMode::MicaArt) {
            apply_dark_mode(&window, dark);
        } else if mode == BackdropMode::Acrylic {
            update_acrylic_tint(&window, dark);
        }
    }
    applied
}

/// 重启应用（用于切换原生窗口背景后重新创建窗口，确保 DWM 材质稳定生效）。
#[tauri::command]
pub fn window_restart_app(app: tauri::AppHandle) {
    app.restart();
}

/// 尝试给窗口应用指定原生背景材质，返回是否成功。调用方负责在切换时先 clear。
///
/// 策略：
/// - Acrylic：优先 SWCA `AcrylicBlurBehind`（真亚克力，能透出桌面），
///   失败则用 window-vibrancy 的 apply_acrylic，再退回普通 blur；
/// - Mica：window-vibrancy `DWMSBT_MAINWINDOW`；
/// - Mica Art：window-vibrancy `DWMSBT_TABBEDWINDOW`（Mica Alt）；
/// - Off：清除全部效果。
pub fn apply(window: &tauri::WebviewWindow, mode: BackdropMode, dark: Option<bool>) -> bool {
    match mode {
        BackdropMode::Off => {
            clear(window);
            false
        }
        BackdropMode::Acrylic => apply_acrylic(window, dark.unwrap_or(false)),
        BackdropMode::Mica => apply_mica(window, dark, false),
        BackdropMode::MicaArt => apply_mica(window, dark, true),
    }
}

/// Acrylic 的 tint 必须跟随主题明暗：亮色主题若沿用深色 tint 会整体发灰发黑。
fn acrylic_tint(dark: bool) -> (u8, u8, u8, u8) {
    if dark {
        // 深色主题：深色中性底 + 约 39% 不透明度。
        (18, 18, 18, 100)
    } else {
        // 亮色主题：浅色中性底，避免 SWCA 亚克力带出深色蒙层。
        (248, 249, 251, 100)
    }
}

fn apply_acrylic(window: &tauri::WebviewWindow, dark: bool) -> bool {
    #[cfg(target_os = "windows")]
    {
        let tint = acrylic_tint(dark);

        // 1) 首选：真亚克力（SWCA）。
        if swca::apply_acrylic(window, tint) {
            eprintln!(
                "[vbox] 窗口毛玻璃已启用：SWCA acrylic（{}）",
                if dark { "暗色" } else { "亮色" }
            );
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
        let _ = (window, dark);
        false
    }
}

/// 主题明暗切换时原地更新 Acrylic 的 tint（不 clear/重新创建窗口）。
fn update_acrylic_tint(window: &tauri::WebviewWindow, dark: bool) {
    #[cfg(target_os = "windows")]
    {
        let tint = acrylic_tint(dark);
        if swca::apply_acrylic(window, tint) {
            return;
        }
        let _ = window_vibrancy::apply_acrylic(window, Some(tint));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, dark);
    }
}

fn apply_mica(window: &tauri::WebviewWindow, dark: Option<bool>, alt: bool) -> bool {
    #[cfg(target_os = "windows")]
    {
        let result = if alt {
            window_vibrancy::apply_tabbed(window, dark)
        } else {
            window_vibrancy::apply_mica(window, dark)
        };
        match result {
            Ok(()) => {
                eprintln!(
                    "[vbox] 窗口背景已启用：{}",
                    if alt { "Mica Art（Tabbed）" } else { "Mica" }
                );
                true
            }
            Err(err) => {
                eprintln!(
                    "[vbox] {} 不可用（需要 Windows 11）：{err}",
                    if alt { "Mica Art" } else { "Mica" }
                );
                false
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, dark, alt);
        false
    }
}

fn apply_dark_mode(window: &tauri::WebviewWindow, dark: bool) {
    #[cfg(target_os = "windows")]
    {
        dwm::set_immersive_dark_mode(window, dark);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, dark);
    }
}

/// 清除原生背景效果（关闭 / 切换效果时调用；失败静默忽略）。
pub fn clear(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        // SWCA 与 window-vibrancy 各条路径都清一遍，避免互相残留。
        swca::clear(window);
        let _ = window_vibrancy::clear_acrylic(window);
        let _ = window_vibrancy::clear_blur(window);
        let _ = window_vibrancy::clear_mica(window);
        let _ = window_vibrancy::clear_tabbed(window);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
    }
}

#[cfg(target_os = "windows")]
mod dwm {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;

    // DWMWA_USE_IMMERSIVE_DARK_MODE（Win10 20H1+ 为 20，旧版为 19；Win11 使用 20）
    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;

    pub fn set_immersive_dark_mode(window: &tauri::WebviewWindow, dark: bool) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = hwnd.0 as HWND;
        let value: i32 = if dark { 1 } else { 0 };
        // SAFETY: hwnd 来自 Tauri 窗口；参数指针指向栈上有效的 i32 并传入正确字节数。
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &value as *const i32 as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
        }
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
