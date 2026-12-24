//! 弹幕：按播放地址 / 标题拉取 B 站弹幕并返回原始条目，由前端 danmaku 库叠加层渲染。
//!
//! 前端在播放开始 / 切集（且弹幕开关为开）时调用 `danmaku_fetch`，拿到条目列表后
//! 交给宿主弹幕叠加层（原生播放器与插件 SDK 共用）。缓存目录与在线字幕同根
//! （`<cache>/danmaku`），便于统一清理。

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// 返回给前端的弹幕条目（camelCase，与 DanmakuOverlayItem 转换对齐）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuPayloadItem {
    pub time_ms: i64,
    pub mode: i64,
    pub color: u32,
    pub text: String,
}

/// 弹幕缓存有效期：同一集 7 天内直接复用，不发网络请求。
const DANMAKU_TTL: Duration = Duration::from_secs(7 * 24 * 3600);
/// 负缓存（没找到 / 拉取失败）有效期：避免每次切窗口都重试并弹同样的错误。
const DANMAKU_MISS_TTL: Duration = Duration::from_secs(10 * 60);

/// 拉取弹幕条目（None = 当前视频没有找到弹幕）。
#[tauri::command]
pub async fn danmaku_fetch(
    app: AppHandle,
    url: Option<String>,
    title: Option<String>,
) -> Result<Option<Vec<DanmakuPayloadItem>>, String> {
    let dir = danmaku_cache_dir(&app);
    let page_url = url.unwrap_or_default();
    let title = title.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<Vec<DanmakuPayloadItem>>, String> {
        // 本地播放：视频旁有随下载保存的 `<集名>.danmaku.json` 时优先直接读取，
        // 不再拿本地 URL 去匹配 B 站 / 写负缓存。
        if let Some(media_path) = local_media_path_from_url(&page_url) {
            return Ok(load_sidecar_danmaku(&media_path));
        }

        let key = cache_key(&page_url, &title);
        let data_path = dir.join(format!("danmaku-{key}.json"));
        let miss_path = dir.join(format!("danmaku-{key}.miss"));

        // 1) 命中缓存：独立窗口 / 收回内嵌 / 切集回来都不再重复拉取。
        if is_fresh(&data_path, DANMAKU_TTL) {
            if let Ok(text) = std::fs::read_to_string(&data_path) {
                if let Ok(items) = serde_json::from_str::<Vec<DanmakuPayloadItem>>(&text) {
                    return Ok(Some(items));
                }
            }
        }
        if is_fresh(&miss_path, DANMAKU_MISS_TTL) {
            return Ok(None);
        }

        let fetched = vbox_core::danmaku::fetch_bilibili(&page_url);
        let mut items = match fetched {
            Ok(items) => items,
            Err(err) => {
                // 网络/风控失败：写负缓存，短时间内部不再重试、不再重复弹错误。
                mark_miss(&miss_path);
                return Err(err.to_string());
            }
        };
        if items.is_empty() && !title.trim().is_empty() {
            match vbox_core::danmaku::fetch_by_title(&title) {
                Ok(found) => items = found,
                Err(err) => {
                    mark_miss(&miss_path);
                    return Err(err.to_string());
                }
            }
        }
        if items.is_empty() {
            mark_miss(&miss_path);
            return Ok(None);
        }
        let payload: Vec<DanmakuPayloadItem> = items
            .into_iter()
            .map(|item| DanmakuPayloadItem {
                time_ms: item.time_ms.max(0),
                mode: item.mode,
                color: item.color & 0x00FF_FFFF,
                text: item.text,
            })
            .collect();
        std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
        let json = serde_json::to_string(&payload).map_err(|err| err.to_string())?;
        std::fs::write(&data_path, json).map_err(|err| err.to_string())?;
        let _ = std::fs::remove_file(&miss_path);
        Ok(Some(payload))
    })
    .await
    .map_err(|err| format!("弹幕任务失败: {err}"))?
}

/// 下载时随视频一起落盘的弹幕文件路径：`<视频同目录>/<文件主干>.danmaku.json`。
pub fn sidecar_path_for_media(media_path: &Path) -> Option<PathBuf> {
    let parent = media_path.parent()?;
    let stem = media_path.file_stem()?;
    let mut name = stem.to_os_string();
    name.push(".danmaku.json");
    Some(parent.join(name))
}

/// 读取本地视频旁的弹幕边车文件；不存在 / 为空 / 损坏都按「没有弹幕」处理。
fn load_sidecar_danmaku(media_path: &Path) -> Option<Vec<DanmakuPayloadItem>> {
    let sidecar = sidecar_path_for_media(media_path)?;
    let text = std::fs::read_to_string(&sidecar).ok()?;
    let items = serde_json::from_str::<Vec<DanmakuPayloadItem>>(&text).ok()?;
    (!items.is_empty()).then_some(items)
}

/// 从本地媒体 URL（`http://127.0.0.1:<port>/file/<percent-encoded path>`）还原磁盘路径。
fn local_media_path_from_url(url: &str) -> Option<PathBuf> {
    let rest = url
        .strip_prefix("http://127.0.0.1:")
        .or_else(|| url.strip_prefix("http://localhost:"))?;
    let (_, encoded) = rest.split_once("/file/")?;
    let encoded = encoded.split(['?', '#']).next().unwrap_or(encoded);
    let decoded = percent_encoding::percent_decode_str(encoded).decode_utf8().ok()?;
    if decoded.trim().is_empty() {
        return None;
    }
    Some(PathBuf::from(decoded.as_ref()))
}

/// 缓存文件是否在有效期内（不存在 / 读取失败都视为未命中）。
fn is_fresh(path: &std::path::Path, ttl: Duration) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    let Ok(modified) = meta.modified() else {
        return false;
    };
    SystemTime::now()
        .duration_since(modified)
        .map(|age| age <= ttl)
        .unwrap_or(false)
}

/// 写负缓存标记（失败忽略：不影响本次返回）。
fn mark_miss(path: &std::path::Path) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, b"");
}

/// 弹幕缓存目录：`<下载目录>/cache/danmaku`（与在线字幕同根）。
fn danmaku_cache_dir(app: &AppHandle) -> PathBuf {
    if let Some(store) = app.try_state::<crate::download::DownloadStore>() {
        return store.cache_dir().join("danmaku");
    }
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("danmaku"))
        .unwrap_or_else(|_| std::env::temp_dir().join("vbox-danmaku"))
}

/// 用「标题」生成稳定的缓存文件名。
///
/// 不能带播放地址：HLS 走本地代理后地址每次会话都不同，用它做键会导致
/// 每次弹窗 / 小窗 / 收回内嵌都重新拉一遍弹幕（还会重复弹出同一错误）。
fn cache_key(url: &str, title: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    let trimmed = title.trim();
    if trimmed.is_empty() {
        url.hash(&mut hasher);
    } else {
        "title:".hash(&mut hasher);
        trimmed.hash(&mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_media_path_and_sidecar_name() {
        let url = "http://127.0.0.1:12345/file/E%3A%5CWork%5CVBox%5C%E7%AC%AC1%E9%9B%86.mp4";
        let path = local_media_path_from_url(url).expect("本地媒体 URL 应还原为路径");
        assert_eq!(path, PathBuf::from("E:\\Work\\VBox\\第1集.mp4"));
        let sidecar = sidecar_path_for_media(&path).unwrap();
        assert_eq!(sidecar, PathBuf::from("E:\\Work\\VBox\\第1集.danmaku.json"));
        assert!(local_media_path_from_url("http://127.0.0.1:12345/hls/abc/index.m3u8").is_none());
        assert!(local_media_path_from_url("https://example.com/a.mp4").is_none());
    }
}
