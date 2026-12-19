// ============================================================
// 应用路径统一入口：数据目录 / 模型目录 / 工具目录 / 日志目录 / TTS 缓存
//
// 桌面模式沿用 Tauri app_data_dir（由 lib.rs 调用 set_data_dir 初始化）；
// Web 模式由环境变量 PROOFREADER_DATA_DIR / PROOFREADER_MODELS_DIR 指定，
// 便于在容器中把数据目录挂载到持久化卷。
// ============================================================

use std::path::PathBuf;
use std::sync::OnceLock;

static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static MODELS_DIR: OnceLock<PathBuf> = OnceLock::new();

/// 平台默认数据目录（与桌面版历史布局保持一致）
fn default_data_dir() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("novel-proofreader")
}

/// 从环境变量初始化路径（Web 入口启动时调用；桌面端不调用）
pub fn init_from_env() {
    if let Ok(value) = std::env::var("PROOFREADER_DATA_DIR") {
        let path = value.trim();
        if !path.is_empty() {
            let _ = DATA_DIR.set(PathBuf::from(path));
        }
    }
    if let Ok(value) = std::env::var("PROOFREADER_MODELS_DIR") {
        let path = value.trim();
        if !path.is_empty() {
            let _ = MODELS_DIR.set(PathBuf::from(path));
        }
    }
}

/// 设置数据目录（桌面端传 Tauri app_data_dir）
pub fn set_data_dir(dir: PathBuf) {
    let _ = DATA_DIR.set(dir);
}

/// 设置模型目录覆盖（Web 端 PROOFREADER_MODELS_DIR）
pub fn set_models_dir_override(dir: PathBuf) {
    let _ = MODELS_DIR.set(dir);
}

/// 数据根目录
pub fn data_dir() -> PathBuf {
    DATA_DIR.get().cloned().unwrap_or_else(default_data_dir)
}

/// 模型目录
pub fn models_dir() -> PathBuf {
    MODELS_DIR
        .get()
        .cloned()
        .unwrap_or_else(|| data_dir().join("models"))
}

/// Android APK 释放原生库的目录（libllama_server.so 与 CrispASR 均位于此处）
#[cfg(target_os = "android")]
pub fn android_native_library_dir() -> Result<PathBuf, String> {
    use jni::objects::{JObject, JString};
    use jni::JavaVM;

    fn query() -> Result<PathBuf, String> {
        let context = ndk_context::android_context();
        let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }
            .map_err(|e| format!("获取 Android JavaVM 失败: {}", e))?;
        let mut env = vm
            .attach_current_thread()
            .map_err(|e| format!("附加 Android JNI 线程失败: {}", e))?;
        // ndk-context 持有全局引用，JObject 仅作只读借用来调用 Context 方法。
        let app = unsafe { JObject::from_raw(context.context().cast()) };
        let info = env
            .call_method(
                &app,
                "getApplicationInfo",
                "()Landroid/content/pm/ApplicationInfo;",
                &[],
            )
            .and_then(|v| v.l())
            .map_err(|e| format!("读取 Android ApplicationInfo 失败: {}", e))?;
        let value = env
            .get_field(info, "nativeLibraryDir", "Ljava/lang/String;")
            .and_then(|v| v.l())
            .map_err(|e| format!("读取 Android nativeLibraryDir 失败: {}", e))?;
        let path = env
            .get_string(&JString::from(value))
            .map_err(|e| format!("转换 Android nativeLibraryDir 失败: {}", e))?
            .to_string_lossy()
            .into_owned();
        if path.is_empty() {
            return Err("Android nativeLibraryDir 为空".to_string());
        }
        Ok(PathBuf::from(path))
    }

    static NATIVE_LIBRARY_DIR: OnceLock<Result<PathBuf, String>> = OnceLock::new();
    NATIVE_LIBRARY_DIR.get_or_init(query).clone()
}

/// 工具目录（llama-server / crispasr 运行时）
pub fn tools_dir() -> PathBuf {
    data_dir().join("tools")
}

/// 日志目录
pub fn logs_dir() -> PathBuf {
    data_dir().join("logs")
}

/// TTS 参考音色缓存目录
pub fn tts_dir() -> PathBuf {
    data_dir().join("tts")
}

/// 校验用户选择的文件路径。
///
/// 桌面端这些导出/导入命令由 WebView 直接调用，参数来自前端，
/// 加一层纵深防御：必须是绝对路径、父目录必须存在、且不落在系统关键目录内，
/// 避免误传路径导致系统文件被覆盖。
pub fn validate_user_file_path(path: &str, purpose: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(format!("{purpose}路径为空"));
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err(format!("{purpose}路径必须是绝对路径: {trimmed}"));
    }
    let normalized = trimmed.replace('\\', "/");
    const DENIED_ROOTS: [&str; 8] = [
        "/etc", "/usr", "/bin", "/sbin", "/boot", "/dev", "/System", "C:/Windows",
    ];
    for root in DENIED_ROOTS {
        let prefix = format!("{root}/");
        if normalized.eq_ignore_ascii_case(root) || normalized.starts_with(&prefix) {
            return Err(format!("{purpose}路径不允许位于系统目录 {root} 下"));
        }
    }
    if let Some(parent) = candidate.parent() {
        if !parent.as_os_str().is_empty() && !parent.is_dir() {
            return Err(format!("{purpose}所在目录不存在: {}", parent.display()));
        }
    }
    Ok(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_paths_are_nested_under_data_dir() {
        // 未显式初始化时应能给出可用的默认路径（不依赖具体平台）
        let data = default_data_dir();
        assert!(data.ends_with("novel-proofreader"));
    }

    #[test]
    fn override_is_returned_by_getters() {
        // 使用独立进程内的 OnceLock，仅在未设置时写入，避免影响其它测试
        let base = std::env::temp_dir().join("proofreader-paths-test");
        let _ = MODELS_DIR.set(base.join("models"));
        assert_eq!(models_dir(), base.join("models"));
    }
}
