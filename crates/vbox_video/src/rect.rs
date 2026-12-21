//! 像素矩形与边距比例换算。
//!
//! 这里的坐标全部是宿主窗口客户区坐标系（原点左上、y 轴向下）。
//! `Margins` 是给 mpv 的 `video-margin-ratio-*` 用的 0.0..=1.0 比例。

/// 以像素为单位的矩形（窗口坐标系，原点左上）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RectPx {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

impl RectPx {
    /// 构造一个矩形。
    pub const fn new(x: i32, y: i32, w: u32, h: u32) -> Self {
        Self { x, y, w, h }
    }

    /// 从左上角 (0, 0) 开始的整块区域。
    pub const fn from_size(w: u32, h: u32) -> Self {
        Self {
            x: 0,
            y: 0,
            w,
            h,
        }
    }
}

/// 视频可见区域相对窗口的四边比例（0.0..=1.0）。
///
/// 对应 mpv 的 `video-margin-ratio-left/top/right/bottom`：
/// 每一侧被留空的宽度占窗口宽/高的比例。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Margins {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl Margins {
    /// 四边都不留（视频铺满整窗）。
    pub const ZERO: Self = Self {
        left: 0.0,
        top: 0.0,
        right: 0.0,
        bottom: 0.0,
    };
}

/// 把矩形裁剪进 `window_w * window_h` 的窗口内。
///
/// - 负坐标归 0（按交集裁剪，宽度随之缩小）；
/// - 超出右/下边界的部分被裁掉；
/// - 结果 `w`/`h` 至少为 1（窗口尺寸为 0 时按 1 处理），
///   这样上层除以窗口尺寸做比例换算时不会出现 0 宽高。
pub fn clamp_rect(r: RectPx, window_w: u32, window_h: u32) -> RectPx {
    let ww = window_w.max(1) as i64;
    let wh = window_h.max(1) as i64;

    let x = r.x as i64;
    let y = r.y as i64;
    // w/h 是 u32，转 i64 不会溢出；x + w 也在 i64 范围内。
    let w = r.w as i64;
    let h = r.h as i64;

    let x0 = x.clamp(0, ww - 1);
    let y0 = y.clamp(0, wh - 1);
    let x1 = (x + w).clamp(0, ww);
    let y1 = (y + h).clamp(0, wh);

    RectPx {
        x: x0 as i32,
        y: y0 as i32,
        w: (x1 - x0).max(1) as u32,
        h: (y1 - y0).max(1) as u32,
    }
}

/// 画面在播放洞里的填充方式。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FitMode {
    /// 完整显示并按比例留黑边（默认）。
    Contain,
    /// 铺满播放洞并裁掉超出部分（超出洞的区域由 WebView 外壳遮住）。
    Cover,
}

impl FitMode {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "contain" => Some(Self::Contain),
            "cover" => Some(Self::Cover),
            _ => None,
        }
    }
}

/// 给 mpv 的视频布局参数。
///
/// 统一用 `video-margin-ratio-*`（兜底）与 `video-align/zoom/pan-*` 表达任意播放洞：
/// 画面先按“完整洞矩形”等比适配，再平移到洞的位置；超出窗口的部分由 mpv 自己裁切，
/// 不会因为洞滚出可视区而缩小画面。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VideoLayout {
    pub margin_left: f64,
    pub margin_top: f64,
    pub margin_right: f64,
    pub margin_bottom: f64,
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub align_x: f64,
    pub align_y: f64,
}

impl VideoLayout {
    /// 全窗口铺满，不缩放/不偏移。
    pub const FULL: Self = Self {
        margin_left: 0.0,
        margin_top: 0.0,
        margin_right: 0.0,
        margin_bottom: 0.0,
        zoom: 0.0,
        pan_x: 0.0,
        pan_y: 0.0,
        align_x: 0.0,
        align_y: 0.0,
    };

    /// 把旧式四边比例包装成完整布局（无 zoom/pan/align）。
    pub fn from_margins(m: Margins) -> Self {
        Self {
            margin_left: m.left,
            margin_top: m.top,
            margin_right: m.right,
            margin_bottom: m.bottom,
            zoom: 0.0,
            pan_x: 0.0,
            pan_y: 0.0,
            align_x: 0.0,
            align_y: 0.0,
        }
    }
}

/// mpv `aspect_calc_panscan` 需要的视频尺寸信息（全部按 mpv 自己的截断规则用）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VideoDims {
    pub src_w: i32,
    pub src_h: i32,
    pub d_w: i32,
    pub d_h: i32,
    pub monitor_par: f64,
}

/// 精确复刻 mpv `aspect_calc_panscan`：按 f32 计算并截断成整数像素。
pub fn mpv_fit_dims(dims: VideoDims, window_w: u32, window_h: u32) -> Option<(i32, i32)> {
    if dims.src_w <= 0
        || dims.src_h <= 0
        || dims.d_w <= 0
        || dims.d_h <= 0
        || !(dims.monitor_par.is_finite() && dims.monitor_par > 0.0)
    {
        return None;
    }
    let ww = window_w.max(1) as i32;
    let wh = window_h.max(1) as i32;
    let par = dims.monitor_par as f32;
    let mut fwidth = ww;
    let mut fheight =
        ((ww as f32 / dims.d_w as f32) * dims.d_h as f32 / par) as i32;
    if fheight > wh || fheight < dims.src_h {
        let tmpw = ((wh as f32 / dims.d_h as f32) * dims.d_w as f32 * par) as i32;
        if tmpw <= ww {
            fheight = wh;
            fwidth = tmpw;
        }
    }
    if fwidth <= 0 || fheight <= 0 {
        return None;
    }
    Some((fwidth, fheight))
}

/// 按 mpv 原生整数适配尺寸计算 zoom/pan 布局（与 margin 路径的像素尺寸一致）。
///
/// 关键点：mpv 缩放后的 `scaled_src_size` 是整数截断，之前用浮点理想宽高算 pan
/// 会因为 0.5px 截断把整幅画面左移/上移几像素并留下黑边；这里全部按 mpv 的
/// 截断后尺寸反推 pan。
pub fn video_layout_for_dims(
    rect: RectPx,
    window_w: u32,
    window_h: u32,
    dims: VideoDims,
) -> Option<VideoLayout> {
    let hole_w = rect.w.max(1);
    let hole_h = rect.h.max(1);
    let (base_w, base_h) = mpv_fit_dims(dims, window_w, window_h)?;
    let (fit_w, fit_h) = mpv_fit_dims(dims, hole_w, hole_h)?;

    // zoom：让 mpv 截断后的显示尺寸正好贴合洞的受限边（宽/高）尺寸，避免误差积累。
    let height_limited = fit_h == hole_h as i32 && fit_w < hole_w as i32;
    let target_scale = if height_limited {
        (fit_h as f64 + 0.25) / base_h as f64
    } else {
        (fit_w as f64 + 0.25) / base_w as f64
    };
    let zoom = target_scale.log2();
    let sw = ((base_w as f32) * 2f32.powf(zoom as f32)) as i64;
    let sh = ((base_h as f32) * 2f32.powf(zoom as f32)) as i64;
    if sw <= 0 || sh <= 0 {
        return None;
    }
    let target_left = rect.x as f64 + (hole_w as f64 - sw as f64) / 2.0;
    let target_top = rect.y as f64 + (hole_h as f64 - sh as f64) / 2.0;
    // mpv: dst_start = (int)(pan * scaled_size)，加 0.25px 偏置保证截断后不偏移。
    let pan_x = (target_left + 0.25) / sw as f64;
    let pan_y = (target_top + 0.25) / sh as f64;
    Some(VideoLayout {
        margin_left: 0.0,
        margin_top: 0.0,
        margin_right: 0.0,
        margin_bottom: 0.0,
        zoom,
        pan_x,
        pan_y,
        align_x: -1.0,
        align_y: -1.0,
    })
}

/// 给定视频显示宽高比，把视频等比适配进 `w × h` 盒子，返回 (宽, 高)。
fn contain(aspect: f64, w: f64, h: f64) -> (f64, f64) {
    if !(aspect.is_finite() && aspect > 0.0) || !(w > 0.0) || !(h > 0.0) {
        return (0.0, 0.0);
    }
    if w / h > aspect {
        // 盒子比视频更宽：高度先满
        (h * aspect, h)
    } else {
        // 宽度先满
        (w, w / aspect)
    }
}

/// 计算一个播放洞（窗口像素坐标，可越出窗口）的视频布局。
///
/// `aspect = 视频显示宽 / 高`。输出始终按 `rect` 的完整宽高决定缩放，
/// 洞移动/滚出窗口只改变平移，不改变画面缩放；窗口外的部分由 mpv 裁掉。
pub fn video_layout_for(
    rect: RectPx,
    window_w: u32,
    window_h: u32,
    aspect: f64,
) -> Option<VideoLayout> {
    video_layout_for_fit(rect, window_w, window_h, aspect, FitMode::Contain)
}

/// 与 [`video_layout_for`] 相同，但可按 [`FitMode`] 选择 contain / cover。
///
/// cover 会计算一个覆盖整个播放洞的等比虚拟视频盒（可能大于洞）并居中；
/// 多出的部分由宿主窗口 / WebView 的洞裁剪隐藏，因此视频像素铺满洞且不拉伸。
pub fn video_layout_for_fit(
    rect: RectPx,
    window_w: u32,
    window_h: u32,
    aspect: f64,
    fit: FitMode,
) -> Option<VideoLayout> {
    if !(aspect.is_finite() && aspect > 0.0) {
        return None;
    }
    let ww = window_w.max(1) as f64;
    let wh = window_h.max(1) as f64;
    let hole_w = rect.w.max(1) as f64;
    let hole_h = rect.h.max(1) as f64;

    // mpv 无 margin 时的“适配整个窗口”尺寸，以及目标洞里的“适配洞”尺寸。
    let (base_w, base_h) = contain(aspect, ww, wh);
    let (fit_w, fit_h) = match fit {
        FitMode::Contain => contain(aspect, hole_w, hole_h),
        FitMode::Cover => cover(aspect, hole_w, hole_h),
    };
    if base_w <= 0.0 || base_h <= 0.0 || fit_w <= 0.0 || fit_h <= 0.0 {
        return None;
    }

    // mpv 的 video-zoom 是 log2 倍率：scaled = base * 2^zoom。
    let scale = fit_w / base_w;
    let zoom = scale.log2();
    // 目标画面在窗口坐标系里的左上角（contain 居中留边；cover 居中并溢出洞）。
    let target_left = rect.x as f64 + (hole_w - fit_w) / 2.0;
    let target_top = rect.y as f64 + (hole_h - fit_h) / 2.0;
    // video-align-x/y = -1 → 对齐基准在 0，`dst = pan * scaled_size`。
    let pan_x = target_left / fit_w;
    let pan_y = target_top / fit_h;

    Some(VideoLayout {
        margin_left: 0.0,
        margin_top: 0.0,
        margin_right: 0.0,
        margin_bottom: 0.0,
        zoom,
        pan_x,
        pan_y,
        align_x: -1.0,
        align_y: -1.0,
    })
}

/// 给定视频显示宽高比，把视频等比铺满 `w × h` 盒子（可能一边溢出），返回 (宽, 高)。
fn cover(aspect: f64, w: f64, h: f64) -> (f64, f64) {
    if !(aspect.is_finite() && aspect > 0.0) || !(w > 0.0) || !(h > 0.0) {
        return (0.0, 0.0);
    }
    if w / h > aspect {
        // 盒子比视频更宽：视频按宽度铺满，高度溢出
        (w, w / aspect)
    } else {
        // 视频按高度铺满，宽度溢出
        (h * aspect, h)
    }
}

/// 给 mpv 用的像素级精确 margin：mpv 会把 `margin_ratio * size` 截断为像素，
/// 直接传 `像素/size` 在浮点误差下可能少 1px；这里统一加 0.25px 偏置保证截断后还是目标像素。
pub fn exact_margins_for(r: RectPx, window_w: u32, window_h: u32) -> Margins {
    let ww = window_w.max(1) as f64;
    let wh = window_h.max(1) as f64;
    let c = clamp_rect(r, window_w, window_h);
    let bias = 0.25;
    let left = (c.x as f64 + bias) / ww;
    let top = (c.y as f64 + bias) / wh;
    let right = ((ww - (c.x as f64 + c.w as f64)) + bias) / ww;
    let bottom = ((wh - (c.y as f64 + c.h as f64)) + bias) / wh;
    Margins {
        left: left.clamp(0.0, 1.0),
        top: top.clamp(0.0, 1.0),
        right: right.clamp(0.0, 1.0),
        bottom: bottom.clamp(0.0, 1.0),
    }
}

/// 先把 `r` 裁剪进窗口，再换算成 mpv 需要的四边比例。
///
/// 仅作为视频参数尚未就绪时的兜底；已知视频宽高比后应使用 `video_layout_for`
/// （由 zoom/pan 实现越界裁切，避免洞离开可视区时把画面缩小）。
pub fn margins_for(r: RectPx, window_w: u32, window_h: u32) -> Margins {
    let ww = window_w.max(1) as f64;
    let wh = window_h.max(1) as f64;
    let c = clamp_rect(r, window_w, window_h);

    let left = c.x as f64 / ww;
    let top = c.y as f64 / wh;
    let right = 1.0 - (c.x as f64 + c.w as f64) / ww;
    let bottom = 1.0 - (c.y as f64 + c.h as f64) / wh;

    Margins {
        left: left.clamp(0.0, 1.0),
        top: top.clamp(0.0, 1.0),
        right: right.clamp(0.0, 1.0),
        bottom: bottom.clamp(0.0, 1.0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    fn assert_margins(m: Margins, l: f64, t: f64, r: f64, b: f64) {
        assert!(
            approx(m.left, l) && approx(m.top, t) && approx(m.right, r) && approx(m.bottom, b),
            "got {m:?}, want left={l} top={t} right={r} bottom={b}"
        );
    }

    #[test]
    fn margins_full_window_is_zero() {
        let r = RectPx::from_size(1000, 500);
        assert_margins(margins_for(r, 1000, 500), 0.0, 0.0, 0.0, 0.0);
    }

    #[test]
    fn margins_offset_100x50() {
        // 100×50 的 hole 位于 (100, 50)：左右留白 0.1 / 0.8，上下 0.1 / 0.8。
        let r = RectPx::new(100, 50, 100, 50);
        assert_margins(margins_for(r, 1000, 500), 0.1, 0.1, 0.8, 0.8);
    }

    #[test]
    fn margins_at_true_top_left_corner() {
        // 真正贴在左上角时左边/上边没有留白。
        let r = RectPx::new(0, 0, 100, 50);
        assert_margins(margins_for(r, 1000, 500), 0.0, 0.0, 0.9, 0.9);
    }

    #[test]
    fn margins_follow_offset() {
        // 居中 400×200 的 hole：左右各 0.3，上下各 0.3。
        let r = RectPx::new(300, 150, 400, 200);
        assert_margins(margins_for(r, 1000, 500), 0.3, 0.3, 0.3, 0.3);
    }

    #[test]
    fn margins_clamp_before_converting() {
        // 超出窗口的 rect 会先被裁剪，比例不会超过 0..=1。
        let r = RectPx::new(-100, -100, 1200, 700);
        let m = margins_for(r, 1000, 500);
        assert_margins(m, 0.0, 0.0, 0.0, 0.0);
    }

    #[test]
    fn clamp_clips_oversize_rect() {
        let r = RectPx::new(900, 450, 500, 500);
        let c = clamp_rect(r, 1000, 500);
        assert_eq!(c, RectPx::new(900, 450, 100, 50));
    }

    #[test]
    fn clamp_negative_origin_to_zero() {
        let r = RectPx::new(-50, -20, 200, 120);
        let c = clamp_rect(r, 1000, 500);
        // 交集 [0,150) × [0,100)。
        assert_eq!(c, RectPx::new(0, 0, 150, 100));
    }

    #[test]
    fn clamp_keeps_min_one_pixel() {
        // 完全在窗口外（右侧/下方）。
        let c = clamp_rect(RectPx::new(5000, 5000, 10, 10), 1000, 500);
        assert_eq!(c, RectPx::new(999, 499, 1, 1));

        // 零尺寸输入。
        let c = clamp_rect(RectPx::new(10, 10, 0, 0), 1000, 500);
        assert_eq!(c, RectPx::new(10, 10, 1, 1));

        // 完全在窗口左侧/上方。
        let c = clamp_rect(RectPx::new(-100, -100, 50, 50), 1000, 500);
        assert_eq!(c, RectPx::new(0, 0, 1, 1));
    }

    #[test]
    fn clamp_zero_window_size_does_not_divide_by_zero() {
        let c = clamp_rect(RectPx::new(0, 0, 100, 100), 0, 0);
        assert_eq!(c, RectPx::new(0, 0, 1, 1));
        assert_margins(margins_for(RectPx::new(0, 0, 100, 100), 0, 0), 0.0, 0.0, 0.0, 0.0);
    }

    /// 按 mpv `mp_get_src_dst_rects` 的数学模拟布局输出的 dst 矩形（未裁剪）。
    fn simulated_dst(layout: VideoLayout, ww: f64, wh: f64, aspect: f64) -> (f64, f64, f64, f64) {
        let (base_w, base_h) = if ww / wh > aspect {
            (wh * aspect, wh)
        } else {
            (ww, ww / aspect)
        };
        let dw = base_w * 2f64.powf(layout.zoom);
        let dh = base_h * 2f64.powf(layout.zoom);
        let ax = (layout.align_x + 1.0) / 2.0;
        let ay = (layout.align_y + 1.0) / 2.0;
        let x = (ww - dw) * ax + layout.pan_x * dw + layout.margin_left * ww;
        let y = (wh - dh) * ay + layout.pan_y * dh + layout.margin_top * wh;
        (x, y, dw, dh)
    }

    fn approx_px(a: f64, b: f64) -> bool {
        (a - b).abs() < 0.01
    }

    #[test]
    fn layout_inside_window_fits_and_centers_in_hole() {
        // 9:16 视频放进 280×480 洞（洞宽高比略宽于视频 → 高度先满）。
        let l = video_layout_for(RectPx::new(100, 50, 280, 480), 1000, 800, 360.0 / 640.0)
            .expect("layout");
        let (x, y, w, h) = simulated_dst(l, 1000.0, 800.0, 360.0 / 640.0);
        let expect_w = 480.0 * 360.0 / 640.0;
        assert!(approx_px(w, expect_w));
        assert!(approx_px(h, 480.0));
        assert!(approx_px(x, 100.0 + (280.0 - expect_w) / 2.0));
        assert!(approx_px(y, 50.0));
    }

    #[test]
    fn layout_crops_without_shrinking_when_hole_leaves_window() {
        let aspect = 360.0 / 640.0;
        let inside = video_layout_for(RectPx::new(100, 100, 280, 500), 1000, 800, aspect).unwrap();
        // 同一个洞向上滚出 300px（只剩 200px 可见）：尺寸必须和完整在窗口内时一致。
        let clipped =
            video_layout_for(RectPx::new(100, -200, 280, 500), 1000, 800, aspect).unwrap();
        let (ix, iy, iw, ih) = simulated_dst(inside, 1000.0, 800.0, aspect);
        let (cx, cy, cw, ch) = simulated_dst(clipped, 1000.0, 800.0, aspect);
        assert!(approx_px(iw, cw), "width changed: {iw} vs {cw}");
        assert!(approx_px(ih, ch), "height changed: {ih} vs {ch}");
        assert!(approx_px(ix, cx));
        assert!(approx_px(iy - 300.0, cy));
    }

    #[test]
    fn layout_fully_offscreen_keeps_scale_and_offsets_out() {
        let aspect = 16.0 / 9.0;
        let l = video_layout_for(RectPx::new(-500, -400, 320, 180), 1280, 720, aspect).unwrap();
        let (x, y, w, h) = simulated_dst(l, 1280.0, 720.0, aspect);
        assert!(approx_px(w, 320.0));
        assert!(approx_px(h, 180.0));
        assert!(approx_px(x, -500.0));
        assert!(approx_px(y, -400.0));
    }

    #[test]
    fn fit_mode_parses_known_values_only() {
        assert_eq!(FitMode::parse("contain"), Some(FitMode::Contain));
        assert_eq!(FitMode::parse(" COVER "), Some(FitMode::Cover));
        assert_eq!(FitMode::parse("fill"), None);
    }

    #[test]
    fn cover_layout_fills_hole_and_centers_overflow() {
        let aspect = 16.0 / 9.0;
        // 横屏 16:9 视频铺满竖屏 280×480 洞：按高度铺满，宽度溢出并居中。
        let l = video_layout_for_fit(
            RectPx::new(100, 50, 280, 480),
            1000,
            800,
            aspect,
            FitMode::Cover,
        )
        .expect("layout");
        let (x, y, w, h) = simulated_dst(l, 1000.0, 800.0, aspect);
        assert!(approx_px(w, 480.0 * aspect));
        assert!(approx_px(h, 480.0));
        assert!(approx_px(x, 100.0 + (280.0 - 480.0 * aspect) / 2.0));
        assert!(approx_px(y, 50.0));

        // 竖屏视频铺满横屏洞：按宽度铺满，高度溢出并居中。
        let vertical = video_layout_for_fit(
            RectPx::new(100, 50, 500, 200),
            1000,
            800,
            9.0 / 16.0,
            FitMode::Cover,
        )
        .expect("layout");
        let (x, y, w, h) = simulated_dst(vertical, 1000.0, 800.0, 9.0 / 16.0);
        assert!(approx_px(w, 500.0));
        assert!(approx_px(h, 500.0 / (9.0 / 16.0)));
        assert!(approx_px(x, 100.0));
        assert!(approx_px(y, 50.0 + (200.0 - 500.0 / (9.0 / 16.0)) / 2.0));
    }

    #[test]
    fn cover_layout_clips_offscreen_hole_without_shrinking() {
        let aspect = 16.0 / 9.0;
        let inside = video_layout_for_fit(
            RectPx::new(100, 100, 320, 180),
            1280,
            720,
            aspect,
            FitMode::Cover,
        )
        .unwrap();
        let offscreen = video_layout_for_fit(
            RectPx::new(100, -50, 320, 180),
            1280,
            720,
            aspect,
            FitMode::Cover,
        )
        .unwrap();
        let (ix, iy, iw, ih) = simulated_dst(inside, 1280.0, 720.0, aspect);
        let (ox, oy, ow, oh) = simulated_dst(offscreen, 1280.0, 720.0, aspect);
        assert!(approx_px(iw, ow));
        assert!(approx_px(ih, oh));
        assert!(approx_px(ix, ox));
        assert!(approx_px(iy - 150.0, oy));
    }
}
