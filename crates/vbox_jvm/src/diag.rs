//! 缺失原语诊断：把宿主返回的兼容层错误汇总成「缺哪些类 / 方法 / 字段 / native」清单。
//!
//! 兼容层的覆盖是逐个样本暴露出来的。以前只统计 `ClassNotFoundException`，但真正卡住
//! 蜘蛛的往往是链接期错误：`NoSuchMethodError`（缺方法）、`NoSuchFieldError`（缺字段）、
//! `AbstractMethodError`（类在但方法没实现）、`UnsatisfiedLinkError`（要跑 native）。
//! 这里把它们统一成「原语」计数，`jvm_status` 与设置页直接展示，补兼容层时按热度从上往下加。
//!
//! 借鉴 winedroid 的 missing-primitive 注册表：记录命中次数与首个上下文，只保留类/方法键，
//! 不含站点配置、URL、ext 等用户数据。

use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};

/// 缺失原语的种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum PrimitiveKind {
    /// 缺类（`ClassNotFoundException` / `NoClassDefFoundError`）。
    Class,
    /// 缺方法（`NoSuchMethodError` / `NoSuchMethodException` / `AbstractMethodError`）。
    Method,
    /// 缺字段（`NoSuchFieldError` / `NoSuchFieldException`）。
    Field,
    /// 缺 native 实现（`UnsatisfiedLinkError` / `dlopen failed`）。
    Native,
}

impl PrimitiveKind {
    pub fn as_str(self) -> &'static str {
        match self {
            PrimitiveKind::Class => "class",
            PrimitiveKind::Method => "method",
            PrimitiveKind::Field => "field",
            PrimitiveKind::Native => "native",
        }
    }

    fn from_code(code: &str) -> Option<Self> {
        match code {
            "class_not_found" => Some(PrimitiveKind::Class),
            "method_missing" => Some(PrimitiveKind::Method),
            "field_missing" => Some(PrimitiveKind::Field),
            "native_missing" | "shell_unsupported" => Some(PrimitiveKind::Native),
            _ => None,
        }
    }
}

/// 一条缺失原语记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MissingPrimitive {
    pub kind: PrimitiveKind,
    /// 稳定键：类名 / `owner.name(proto)` / `owner.field:type` / native 细节。
    pub key: String,
    /// 累计命中次数。
    pub hits: u64,
    /// 首次出现时的上下文（已脱敏、截断）。
    pub sample: String,
}

/// 缺类记录（兼容旧接口：`jvm_status` 的 `missingClasses`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MissingClass {
    /// 全限定类名，如 `android.util.LruCache`。
    pub class: String,
    /// 累计命中次数。
    pub hits: u64,
}

#[derive(Debug, Clone)]
struct Entry {
    hits: u64,
    sample: String,
}

fn registry() -> &'static Mutex<BTreeMap<(PrimitiveKind, String), Entry>> {
    static REGISTRY: OnceLock<Mutex<BTreeMap<(PrimitiveKind, String), Entry>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn first_line(detail: &str) -> &str {
    detail.lines().next().unwrap_or("").trim()
}

/// 去掉尾部噪声（`at ...`、栈帧、标点）并截断。
fn tidy(token: &str, limit: usize) -> String {
    let mut out = token.trim();
    for sep in ["\n", "\r", "\tat ", " at ", " in class "] {
        if let Some(pos) = out.find(sep) {
            out = &out[..pos];
        }
    }
    let out = out.trim();
    out.chars().take(limit).collect()
}

/// 规范化方法键：`owner/name` → `owner.name`，描述符保持原样。
fn normalize_method_key(raw: &str) -> Option<String> {
    let raw = tidy(raw, 240);
    let open = raw.find('(')?;
    let dot = raw[..open].rfind('.')?;
    let owner = raw[..dot].replace('/', ".");
    let member = &raw[dot + 1..];
    if owner.is_empty() || member.is_empty() {
        return None;
    }
    Some(format!("{owner}.{member}"))
}

/// 从 `ClassNotFoundException` / `NoClassDefFoundError` 里抽类名。
///
/// 认这几种形态：
/// - `java.lang.ClassNotFoundException: android.util.LruCache`
/// - `java.lang.NoClassDefFoundError: android/util/LruCache`
/// - `java.lang.NoClassDefFoundError: Could not initialize class android.util.LruCache`
///
/// 「Could not initialize class X」是初始化失败，不是缺类，返回 `None`。
pub fn extract_missing_class(detail: &str) -> Option<String> {
    for marker in [
        "java.lang.ClassNotFoundException: ",
        "ClassNotFoundException: ",
        "java.lang.NoClassDefFoundError: ",
        "NoClassDefFoundError: ",
    ] {
        if let Some(pos) = detail.find(marker) {
            let rest = &detail[pos + marker.len()..];
            if rest.starts_with("Could not initialize class ") {
                return None;
            }
            let token = rest
                .trim_start()
                .split(|c: char| c.is_whitespace() || c == '\r' || c == '\n' || c == ';')
                .next()
                .unwrap_or("");
            let class = token.trim().replace('/', ".");
            if class.is_empty() || !class.contains('.') {
                return None;
            }
            let class = class
                .split(|c: char| c == '(' || c == ')')
                .next()
                .unwrap_or("")
                .to_string();
            if class.is_empty() {
                return None;
            }
            return Some(class);
        }
    }
    None
}

fn after_marker<'a>(detail: &'a str, markers: &[&str]) -> Option<&'a str> {
    let line = first_line(detail);
    for marker in markers {
        if let Some(pos) = line.find(marker) {
            return Some(line[pos + marker.len()..].trim_start());
        }
    }
    None
}

/// 抽方法键。
///
/// 认这几种形态：
/// - `java.lang.NoSuchMethodError: android.os.Handler.obtainMessage()Landroid/os/Message;`
/// - `No virtual method getMainLooper()Landroid/os/Looper; in class Landroid/os/Looper;`
/// - `java.lang.NoSuchMethodException: android.content.Context.getExternalFilesDir`
/// - `AbstractMethodError: abstract method "void com.foo.Bar.run()"`
fn extract_missing_method(detail: &str) -> Option<String> {
    let line = first_line(detail);
    // ART 运行时的 "No virtual/static/interface method X in class LY;" 形态。
    if let Some(pos) = line.find(" method ") {
        let rest = &line[pos + " method ".len()..];
        if let Some(in_class) = rest.find(" in class ") {
            let sig = tidy(&rest[..in_class], 240);
            let owner = tidy(&rest[in_class + " in class ".len()..], 240);
            let owner = owner
                .strip_prefix('L')
                .unwrap_or(&owner)
                .trim_end_matches(';')
                .replace('/', ".");
            if owner.contains('.') && sig.contains('(') {
                return Some(format!("{owner}.{sig}"));
            }
        }
    }
    // 反射的 AbstractMethodError 会把签名包在引号里。
    let raw = after_marker(
        detail,
        &[
            "java.lang.NoSuchMethodError: ",
            "NoSuchMethodError: ",
            "java.lang.NoSuchMethodException: ",
            "NoSuchMethodException: ",
            "AbstractMethodError: ",
            "AbstractMethodError: abstract method \"",
            "compat missing: ",
        ],
    )?;
    let raw = raw
        .trim_start_matches("abstract method \"")
        .trim_end_matches('"');
    // AbstractMethodError 的形态是「返回类型 类.方法(参数)」，先去掉返回类型。
    let raw = [
        "void ", "boolean ", "byte ", "char ", "short ", "int ", "long ", "float ", "double ",
    ]
    .iter()
    .find_map(|prefix| raw.strip_prefix(prefix))
    .unwrap_or(raw);
    // 反射异常有时只给「类.方法」没有描述符；仍保留为可定位的键。
    if !raw.contains('(') {
        let key = tidy(raw, 240);
        return (!key.is_empty()).then_some(key);
    }
    normalize_method_key(raw)
}

fn extract_missing_field(detail: &str) -> Option<String> {
    let line = first_line(detail);
    // ART: "No field SDK_INT:I in class Landroid/os/Build$VERSION;"
    if let Some(pos) = line.find(" field ") {
        let rest = &line[pos + " field ".len()..];
        if let Some(in_class) = rest.find(" in class ") {
            let field = tidy(&rest[..in_class], 240);
            let owner = tidy(&rest[in_class + " in class ".len()..], 240);
            let owner = owner
                .strip_prefix('L')
                .unwrap_or(&owner)
                .trim_end_matches(';')
                .replace('/', ".");
            if owner.contains('.') && !field.is_empty() {
                return Some(format!("{owner}.{field}"));
            }
        }
    }
    let raw = after_marker(
        detail,
        &[
            "java.lang.NoSuchFieldError: ",
            "NoSuchFieldError: ",
            "java.lang.NoSuchFieldException: ",
            "NoSuchFieldException: ",
        ],
    )?;
    let key = tidy(raw, 240).replace('/', ".");
    (!key.is_empty()).then_some(key)
}

fn extract_missing_native(detail: &str) -> Option<String> {
    let line = first_line(detail);
    if let Some(open) = line.find("denied for library \"") {
        let rest = &line[open + "denied for library \"".len()..];
        if let Some(close) = rest.find('"') {
            return Some(format!("dlopen: {}", &rest[..close]));
        }
    }
    if let Some(open) = line.find("library \"") {
        let rest = &line[open + "library \"".len()..];
        if let Some(close) = rest.find('"') {
            return Some(format!("dlopen: {}", &rest[..close]));
        }
    }
    let raw = after_marker(
        detail,
        &["java.lang.UnsatisfiedLinkError: ", "UnsatisfiedLinkError: "],
    )?;
    let key = tidy(raw, 240);
    (!key.is_empty()).then_some(key)
}

/// 根据错误码 / 详情判定原语种类。
fn detect_kind(code: &str, detail: &str) -> Option<PrimitiveKind> {
    if let Some(kind) = PrimitiveKind::from_code(code) {
        return Some(kind);
    }
    // 旧宿主/第三方包装可能把链接错误归到 spider_threw：按详情兜底。
    if detail.contains("NoSuchMethodError")
        || detail.contains("NoSuchMethodException")
        || detail.contains("AbstractMethodError")
    {
        return Some(PrimitiveKind::Method);
    }
    if detail.contains("NoSuchFieldError") || detail.contains("NoSuchFieldException") {
        return Some(PrimitiveKind::Field);
    }
    if detail.contains("UnsatisfiedLinkError") {
        return Some(PrimitiveKind::Native);
    }
    if detail.contains("ClassNotFoundException") || detail.contains("NoClassDefFoundError") {
        return Some(PrimitiveKind::Class);
    }
    None
}

/// 从错误码 + 详情里抽一条原语键。
pub fn extract_missing_primitive(code: &str, detail: &str) -> Option<(PrimitiveKind, String)> {
    let kind = detect_kind(code, detail)?;
    let key = match kind {
        PrimitiveKind::Class => extract_missing_class(detail),
        PrimitiveKind::Method => extract_missing_method(detail),
        PrimitiveKind::Field => extract_missing_field(detail),
        PrimitiveKind::Native => extract_missing_native(detail),
    }?;
    if key.is_empty() {
        return None;
    }
    Some((kind, key))
}

/// 记一次失败：能抽出原语入库，返回归一化后的 `(kind, key)` 供遥测关联 jar。
pub fn note_failure(code: &str, detail: &str) -> Option<(PrimitiveKind, String)> {
    let (kind, key) = extract_missing_primitive(code, detail)?;
    let sample = crate::telemetry::sanitize(detail, 240).trim().to_string();
    let mut map = registry().lock().unwrap_or_else(|e| e.into_inner());
    let entry = map.entry((kind, key.clone())).or_insert_with(|| Entry {
        hits: 0,
        sample: sample.clone(),
    });
    entry.hits += 1;
    if entry.sample.is_empty() {
        entry.sample = sample;
    }
    Some((kind, key))
}

/// `note_failure` 的公开别名（vbox_core 用这个名字调用，语义更直白）。
pub fn note_missing_primitive(code: &str, detail: &str) -> Option<(PrimitiveKind, String)> {
    note_failure(code, detail)
}

/// 旧接口：只记缺类。保留给尚未迁移的调用方。
pub fn note_missing_class(code: &str, detail: &str) {
    let _ = note_failure(code, detail);
}

/// 旧接口：`jvm_status` 的 `missingClasses`（只返回缺类）。
pub fn missing_classes() -> Vec<MissingClass> {
    let map = registry().lock().unwrap_or_else(|e| e.into_inner());
    let mut rows: Vec<MissingClass> = map
        .iter()
        .filter(|((kind, _), _)| *kind == PrimitiveKind::Class)
        .map(|((_, key), entry)| MissingClass {
            class: key.clone(),
            hits: entry.hits,
        })
        .collect();
    rows.sort_by(|a, b| b.hits.cmp(&a.hits).then_with(|| a.class.cmp(&b.class)));
    rows
}

/// 当前全部缺失原语，按命中次数降序（同次数按 kind/key 升序）。
pub fn missing_primitives() -> Vec<MissingPrimitive> {
    let map = registry().lock().unwrap_or_else(|e| e.into_inner());
    let mut rows: Vec<MissingPrimitive> = map
        .iter()
        .map(|((kind, key), entry)| MissingPrimitive {
            kind: *kind,
            key: key.clone(),
            hits: entry.hits,
            sample: entry.sample.clone(),
        })
        .collect();
    rows.sort_by(|a, b| {
        b.hits
            .cmp(&a.hits)
            .then_with(|| a.kind.cmp(&b.kind))
            .then_with(|| a.key.cmp(&b.key))
    });
    rows
}

/// 按种类汇总的命中次数（给 `jvm_status` 的兼容摘要用）。
pub fn primitive_counts() -> BTreeMap<&'static str, u64> {
    let map = registry().lock().unwrap_or_else(|e| e.into_inner());
    let mut out: BTreeMap<&'static str, u64> = BTreeMap::new();
    for ((kind, _), entry) in map.iter() {
        *out.entry(kind.as_str()).or_insert(0) += entry.hits;
    }
    out
}

/// 清空（测试用；产品里没有入口）。
pub fn reset() {
    let mut map = registry().lock().unwrap_or_else(|e| e.into_inner());
    map.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 诊断注册表是进程级全局状态；并行测试会互相清空，涉及计数的用例串行执行。
    fn test_guard() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
        LOCK.get_or_init(|| std::sync::Mutex::new(()))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn extracts_dotted_and_slashed_class_names() {
        assert_eq!(
            extract_missing_class("java.lang.ClassNotFoundException: android.util.LruCache")
                .as_deref(),
            Some("android.util.LruCache")
        );
        assert_eq!(
            extract_missing_class("java.lang.NoClassDefFoundError: android/util/Base64").as_deref(),
            Some("android.util.Base64")
        );
        assert_eq!(
            extract_missing_class("java.lang.ClassNotFoundException: com.foo.Bar\n\tat x.y.Z")
                .as_deref(),
            Some("com.foo.Bar")
        );
    }

    #[test]
    fn ignores_initialization_failures_and_other_errors() {
        assert_eq!(
            extract_missing_class(
                "java.lang.NoClassDefFoundError: Could not initialize class com.foo.Bar"
            ),
            None
        );
        assert_eq!(
            extract_missing_class("java.lang.NullPointerException"),
            None
        );
    }

    #[test]
    fn extracts_method_keys_from_linkage_errors() {
        assert_eq!(
            extract_missing_method(
                "java.lang.NoSuchMethodError: android.os.Handler.obtainMessage()Landroid/os/Message;"
            )
            .as_deref(),
            Some("android.os.Handler.obtainMessage()Landroid/os/Message;")
        );
        assert_eq!(
            extract_missing_method(
                "No virtual method getMainLooper()Landroid/os/Looper; in class Landroid/os/Looper;"
            )
            .as_deref(),
            Some("android.os.Looper.getMainLooper()Landroid/os/Looper;")
        );
        assert_eq!(
            extract_missing_method(
                "java.lang.NoSuchMethodException: android.content.Context.getExternalFilesDir"
            )
            .as_deref(),
            Some("android.content.Context.getExternalFilesDir")
        );
        assert_eq!(
            extract_missing_method(
                "java.lang.UnsupportedOperationException: compat missing: android.os.Handler.foo()V"
            )
            .as_deref(),
            Some("android.os.Handler.foo()V")
        );
        assert_eq!(
            extract_missing_method(
                "AbstractMethodError: abstract method \"void com.foo.Bar.run()\""
            )
            .as_deref(),
            Some("com.foo.Bar.run()")
        );
    }

    #[test]
    fn extracts_field_and_native_keys() {
        assert_eq!(
            extract_missing_field("No field SDK_INT:I in class Landroid/os/Build$VERSION;")
                .as_deref(),
            Some("android.os.Build$VERSION.SDK_INT:I")
        );
        assert_eq!(
            extract_missing_field("java.lang.NoSuchFieldError: com.foo.Bar.flag").as_deref(),
            Some("com.foo.Bar.flag")
        );
        assert_eq!(
            extract_missing_native("java.lang.UnsatisfiedLinkError: com.foo.MyCrypto.extDe([B)[B")
                .as_deref(),
            Some("com.foo.MyCrypto.extDe([B)[B")
        );
        assert_eq!(
            extract_missing_native(
                "java.lang.UnsatisfiedLinkError: dlopen failed: library \"libawenc-v7.so\" not found"
            )
            .as_deref(),
            Some("dlopen: libawenc-v7.so")
        );
    }

    #[test]
    fn counts_kinds_separately_and_records_samples() {
        let _guard = test_guard();
        reset();
        note_failure(
            "class_not_found",
            "java.lang.ClassNotFoundException: android.util.LruCache",
        );
        note_failure(
            "method_missing",
            "java.lang.NoSuchMethodError: android.os.Handler.obtainMessage()Landroid/os/Message;",
        );
        note_failure(
            "method_missing",
            "java.lang.NoSuchMethodError: android.os.Handler.obtainMessage()Landroid/os/Message;",
        );
        note_failure(
            "field_missing",
            "java.lang.NoSuchFieldError: android.os.Build.TIME",
        );
        note_failure(
            "native_missing",
            "java.lang.UnsatisfiedLinkError: com.foo.Native.decode([B)[B",
        );

        let rows = missing_primitives();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0].kind, PrimitiveKind::Method);
        assert_eq!(rows[0].hits, 2);
        assert!(rows[0].sample.contains("obtainMessage"));

        let classes = missing_classes();
        assert_eq!(classes.len(), 1);
        assert_eq!(classes[0].class, "android.util.LruCache");

        let counts = primitive_counts();
        assert_eq!(counts.get("method"), Some(&2));
        assert_eq!(counts.get("class"), Some(&1));
        reset();
    }

    #[test]
    fn captures_linkage_errors_mislabeled_as_spider_threw() {
        let _guard = test_guard();
        reset();
        note_failure(
            "spider_threw",
            "java.lang.NoClassDefFoundError: android/util/LruCache",
        );
        assert_eq!(missing_classes().len(), 1);
        reset();
    }
}
