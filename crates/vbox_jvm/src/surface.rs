//! 依赖面审计：扫 jar 里的 DEX，统计它引用了哪些 Android/TVBox/第三方 API。
//!
//! 用途有两个：
//! 1. 给兼容层排缺口优先级（哪些库/前缀被引用得最多）；
//! 2. 作为「B 线：DEX-only 运行时」是否值得做的判定门——如果绝大多数 jar 都依赖
//!    okhttp3 / javax.net.ssl / javax.crypto，那么不走真 JRE 的代价会非常高。
//!
//! 只读类型表（type_ids），不执行、不解压 class；输出只有计数与前缀，不含站点配置。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::errors::{JvmError, Result};

/// 一类依赖的统计口径。
const BUCKETS: &[(&str, &str)] = &[
    ("okhttp3", "Lokhttp3/"),
    ("gson", "Lcom/google/gson/"),
    ("jsoup", "Lorg/jsoup/"),
    ("org.json", "Lorg/json/"),
    ("ssl", "Ljavax/net/ssl/"),
    ("crypto", "Ljavax/crypto/"),
    ("security", "Ljava/security/"),
    ("kotlin", "Lkotlin/"),
    ("coroutines", "Lkotlinx/coroutines/"),
    ("androidx", "Landroidx/"),
    ("media3", "Landroidx/media3/"),
    ("webkit", "Landroid/webkit/"),
    ("catvod", "Lcom/github/catvod/"),
    ("android.app", "Landroid/app/"),
    ("android.graphics", "Landroid/graphics/"),
    ("gms", "Lcom/google/android/gms/"),
];

/// 单只 jar 的依赖面（只含计数，不含 URL/配置）。
#[derive(Debug, Clone, Serialize)]
pub struct SurfaceReport {
    pub jar: String,
    pub bytes: u64,
    pub dex_count: usize,
    /// DEX 头里的 class_defs 总数（定义了多少个类）。
    pub classes: u32,
    /// 所有 DEX 的 type_ids 总数（引用面大小，含重复）。
    pub type_refs: u32,
    /// 按前缀统计的类型引用数（只列命中过的桶）。
    pub refs: BTreeMap<String, u64>,
    /// jar 里的 `.so` 条目。
    pub native_libs: Vec<String>,
    /// 加固壳指纹家族（来自 `shell_family::fingerprint`）。
    pub shell: Option<String>,
    /// 各 DEX 的版本字符串（`035` / `037` …）。
    pub dex_versions: Vec<String>,
    /// DEX 头/校验和是否全部通过。
    pub ok: bool,
    /// 每个 DEX 的结构诊断（版本、声明大小、checksum、问题列表）。
    pub dex: Vec<DexCheck>,
}

/// 单个 DEX 的结构诊断结果（不含任何类名/字符串内容）。
#[derive(Debug, Clone, Serialize)]
pub struct DexCheck {
    pub version: String,
    pub declared_size: u32,
    pub actual_size: usize,
    pub classes: u32,
    pub type_refs: u32,
    pub checksum_ok: bool,
    pub header_ok: bool,
    pub problems: Vec<String>,
}

impl SurfaceReport {
    /// 是否依赖真 JRE 才能补齐的底座（HTTPS / 对称加密 / JRE 反射与并发）。
    pub fn needs_jre_base(&self) -> bool {
        ["ssl", "crypto", "security", "okhttp3", "jsoup", "gson"]
            .iter()
            .any(|k| self.refs.get(*k).copied().unwrap_or(0) > 0)
    }
}

fn bucket_of(descriptor: &str) -> Option<&'static str> {
    BUCKETS
        .iter()
        .find(|(_, prefix)| descriptor.starts_with(prefix))
        .map(|(name, _)| *name)
}

fn u32_at(bytes: &[u8], off: usize) -> Option<u32> {
    let end = off.checked_add(4)?;
    let slice = bytes.get(off..end)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn uleb128(bytes: &[u8], mut off: usize) -> Option<(u32, usize)> {
    let mut value = 0u32;
    let mut shift = 0u32;
    loop {
        let byte = *bytes.get(off)?;
        off += 1;
        value |= ((byte & 0x7f) as u32) << shift;
        if byte & 0x80 == 0 {
            return Some((value, off));
        }
        shift = shift.checked_add(7)?;
        if shift > 28 {
            return None;
        }
    }
}

/// 读取 DEX 类型表里的描述符（只取前缀判断所需的开头部分）。
fn dex_type_descriptors(bytes: &[u8]) -> Option<Vec<String>> {
    if bytes.len() < 0x70 {
        return None;
    }
    if &bytes[0..4] != b"dex\n" && &bytes[0..4] != b"dey\n" {
        return None;
    }
    let string_ids_size = u32_at(bytes, 0x38)? as usize;
    let string_ids_off = u32_at(bytes, 0x3C)? as usize;
    let type_ids_size = u32_at(bytes, 0x40)? as usize;
    let type_ids_off = u32_at(bytes, 0x44)? as usize;
    if string_ids_size > 2_000_000 || type_ids_size > 2_000_000 {
        return None;
    }
    let mut out = Vec::with_capacity(type_ids_size);
    for i in 0..type_ids_size {
        let idx = u32_at(bytes, type_ids_off.checked_add(i.checked_mul(4)?)?)? as usize;
        if idx >= string_ids_size {
            return None;
        }
        let data_off = u32_at(bytes, string_ids_off.checked_add(idx.checked_mul(4)?)?)? as usize;
        let (len, text_off) = uleb128(bytes, data_off)?;
        let end = text_off.checked_add((len as usize).min(512))?;
        let raw = bytes.get(text_off..end)?;
        let text = raw.split(|b| *b == 0).next().unwrap_or(raw);
        out.push(String::from_utf8_lossy(text).into_owned());
    }
    Some(out)
}

fn read_zip_entry(file: &Path, bytes: &[u8], entry: &crate::dex::ZipEntry) -> Result<Vec<u8>> {
    let end = entry
        .data_off
        .checked_add(entry.comp_size)
        .ok_or_else(|| JvmError::Protocol {
            line: format!("zip 条目越界：{}", file.display()),
        })?;
    let raw = bytes
        .get(entry.data_off..end)
        .ok_or_else(|| JvmError::Protocol {
            line: format!("zip 条目越界：{}", file.display()),
        })?;
    match entry.method {
        0 => Ok(raw.to_vec()),
        8 => {
            use std::io::Read;
            let mut out = Vec::new();
            flate2::read::DeflateDecoder::new(raw)
                .read_to_end(&mut out)
                .map_err(|e| JvmError::Protocol {
                    line: format!("dex 解压失败：{}（{}）", file.display(), e),
                })?;
            Ok(out)
        }
        other => Err(JvmError::Protocol {
            line: format!("不支持的 zip 压缩方式 {other}：{}", file.display()),
        }),
    }
}

/// 审计一只 jar（DEX 层；转换后的 class jar 返回 0 个 dex）。
pub fn audit_jar(path: &Path) -> Result<SurfaceReport> {
    let bytes = fs::read(path).map_err(JvmError::Io)?;
    let entries = crate::dex::entries(path).unwrap_or_default();
    let mut report = SurfaceReport {
        jar: path.display().to_string(),
        bytes: bytes.len() as u64,
        dex_count: 0,
        classes: 0,
        type_refs: 0,
        refs: BTreeMap::new(),
        native_libs: Vec::new(),
        shell: crate::shell_fingerprint(path).ok().map(|fp| fp.family),
        dex_versions: Vec::new(),
        ok: true,
        dex: Vec::new(),
    };
    for entry in &entries {
        let name = entry.name.as_str();
        if name.ends_with(".so") {
            report.native_libs.push(name.to_string());
            continue;
        }
        let is_dex = name == "classes.dex"
            || (name.starts_with("classes") && name.ends_with(".dex"))
            || name.ends_with(".dex");
        if !is_dex {
            continue;
        }
        let dex = match read_zip_entry(path, &bytes, entry) {
            Ok(dex) => dex,
            Err(_) => continue,
        };
        absorb_dex(&mut report, &dex);
    }
    if report.dex_count == 0 {
        absorb_dex(&mut report, &bytes);
    }
    Ok(report)
}

fn adler32(bytes: &[u8]) -> u32 {
    const MOD: u32 = 65521;
    let mut a = 1u32;
    let mut b = 0u32;
    for &byte in bytes {
        a = (a + u32::from(byte)) % MOD;
        b = (b + a) % MOD;
    }
    (b << 16) | a
}

fn absorb_dex(report: &mut SurfaceReport, dex: &[u8]) {
    if dex.len() < 0x70 || (&dex[0..4] != b"dex\n" && &dex[0..4] != b"dey\n") {
        return;
    }
    report.dex_count += 1;
    let version = String::from_utf8_lossy(&dex[4..7]).into_owned();
    report.dex_versions.push(version.clone());

    let declared_size = u32_at(dex, 0x20).unwrap_or(0);
    let header_size = u32_at(dex, 0x24).unwrap_or(0);
    let stored_checksum = u32_at(dex, 0x08).unwrap_or(0);
    let checksum_ok = adler32(&dex[12..]) == stored_checksum;
    let classes = u32_at(dex, 0x60).unwrap_or(0);
    let type_refs = u32_at(dex, 0x40).unwrap_or(0);

    let mut problems = Vec::new();
    if declared_size as usize != dex.len() {
        problems.push(format!(
            "file_size={} 实际={}（可能截断/尾部多余字节）",
            declared_size,
            dex.len()
        ));
    }
    if header_size != 0x70 {
        problems.push(format!("header_size={header_size}（期望 0x70）"));
    }
    if !checksum_ok {
        problems.push("Adler-32 校验和不匹配".to_string());
    }
    for (label, size_off, off_off, item_size) in [
        ("string_ids", 0x38usize, 0x3Cusize, 4usize),
        ("type_ids", 0x40, 0x44, 4),
        ("class_defs", 0x60, 0x64, 32),
    ] {
        let size = u32_at(dex, size_off).unwrap_or(0) as usize;
        let off = u32_at(dex, off_off).unwrap_or(0) as usize;
        let end = off.saturating_add(size.saturating_mul(item_size));
        if end > dex.len() {
            problems.push(format!("{label} 越界：off={off} size={size}"));
        }
    }
    let header_ok = problems.is_empty();

    report.classes = report.classes.saturating_add(classes);
    report.type_refs = report.type_refs.saturating_add(type_refs);
    if !header_ok {
        report.ok = false;
    }
    if let Some(descriptors) = dex_type_descriptors(dex) {
        for desc in descriptors {
            if let Some(bucket) = bucket_of(&desc) {
                *report.refs.entry(bucket.to_string()).or_insert(0) += 1;
            }
        }
    }
    report.dex.push(DexCheck {
        version,
        declared_size,
        actual_size: dex.len(),
        classes,
        type_refs,
        checksum_ok,
        header_ok,
        problems,
    });
}

/// 审计文件或目录（目录递归收集 `.jar` / `.dex`，按路径排序）。
pub fn audit_path(path: &Path) -> Result<Vec<SurfaceReport>> {
    let mut files = Vec::new();
    collect(path, &mut files)?;
    files.sort();
    files.iter().map(|p| audit_jar(p)).collect()
}

fn collect(path: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    if path.is_file() {
        out.push(path.to_path_buf());
        return Ok(());
    }
    let entries = fs::read_dir(path).map_err(JvmError::Io)?;
    for entry in entries {
        let entry = entry.map_err(JvmError::Io)?;
        let path = entry.path();
        if path.is_dir() {
            collect(&path, out)?;
        } else {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase());
            if matches!(ext.as_deref(), Some("jar") | Some("dex")) {
                out.push(path);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buckets_match_prefixes() {
        assert_eq!(bucket_of("Lokhttp3/OkHttpClient;"), Some("okhttp3"));
        assert_eq!(bucket_of("Ljavax/net/ssl/SSLContext;"), Some("ssl"));
        assert_eq!(bucket_of("Ljavax/crypto/Cipher;"), Some("crypto"));
        assert_eq!(bucket_of("Landroid/webkit/WebView;"), Some("webkit"));
        assert_eq!(bucket_of("Ljava/lang/String;"), None);
    }

    #[test]
    fn parses_type_descriptors_from_minimal_dex() {
        let descriptor = b"Lokhttp3/Test;";
        let mut buf = vec![0u8; 0x78 + 1 + descriptor.len() + 1];
        buf[0..4].copy_from_slice(b"dex\n");
        buf[4..7].copy_from_slice(b"035");
        // string_ids_size=1 / off=0x70；type_ids_size=1 / off=0x74
        buf[0x38..0x3C].copy_from_slice(&1u32.to_le_bytes());
        buf[0x3C..0x40].copy_from_slice(&0x70u32.to_le_bytes());
        buf[0x40..0x44].copy_from_slice(&1u32.to_le_bytes());
        buf[0x44..0x48].copy_from_slice(&0x74u32.to_le_bytes());
        buf[0x70..0x74].copy_from_slice(&0x78u32.to_le_bytes());
        buf[0x74..0x78].copy_from_slice(&0u32.to_le_bytes());
        buf[0x78] = descriptor.len() as u8;
        buf[0x79..0x79 + descriptor.len()].copy_from_slice(descriptor);
        let types = dex_type_descriptors(&buf).expect("合法 DEX");
        assert_eq!(types, vec!["Lokhttp3/Test;".to_string()]);
        assert_eq!(bucket_of(&types[0]), Some("okhttp3"));
    }

    #[test]
    fn jre_base_detection() {
        let mut r = SurfaceReport {
            jar: "x".into(),
            bytes: 0,
            dex_count: 1,
            classes: 1,
            type_refs: 1,
            refs: BTreeMap::new(),
            native_libs: vec![],
            shell: None,
            dex_versions: vec!["035".into()],
            ok: true,
            dex: vec![],
        };
        assert!(!r.needs_jre_base());
        r.refs.insert("ssl".into(), 1);
        assert!(r.needs_jre_base());
    }

    #[test]
    fn adler32_known_vector() {
        assert_eq!(adler32(b""), 1);
        assert_eq!(adler32(b"abc"), 0x024d_0127);
    }

    #[test]
    fn rejects_non_dex_bytes() {
        assert!(dex_type_descriptors(b"not a dex").is_none());
        let mut buf = vec![0u8; 0x80];
        buf[0..4].copy_from_slice(b"dex\n");
        // 空类型表是合法 DEX；这里造一个越界的 type_ids_off，应判定为损坏。
        buf[0x40..0x44].copy_from_slice(&1u32.to_le_bytes());
        buf[0x44..0x48].copy_from_slice(&0x1000u32.to_le_bytes());
        assert!(dex_type_descriptors(&buf).is_none());
    }
}
