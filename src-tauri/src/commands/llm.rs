//! 本地 LLM Tauri 命令层：仅做参数装配，业务实现见 [`crate::llm::service`]

use crate::events::TauriSink;
use crate::llm::service::{self, LLMStatus};
use crate::llm::{memory, model_manager};
use std::str::FromStr;
use std::sync::Arc;
use tauri::command;
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

/// 获取本地 LLM 状态
#[command]
pub fn llm_get_status() -> Result<LLMStatus, String> {
    service::get_status()
}

/// 扫描模型目录中所有可用模型（含预置 + 用户导入）
#[command]
pub fn llm_scan_models() -> Vec<model_manager::ModelInfo> {
    service::scan_models()
}

/// 导入外部 GGUF 模型文件
///
/// Android 文件选择器返回的是 content:// URI，不能按普通文件路径判断/打开。
/// 这里经 tauri-plugin-fs 的 SAF 通道取得文件流，再流式复制到模型目录；
/// 导入可能写入数 GB 文件，放到阻塞线程执行以免卡住主线程。
#[command]
pub async fn llm_import_model(
    app: tauri::AppHandle,
    path: String,
) -> Result<model_manager::ModelInfo, String> {
    tokio::task::spawn_blocking(move || import_selected_model(&app, &path))
        .await
        .map_err(|e| format!("模型导入任务失败: {e}"))?
}

fn import_selected_model(
    app: &tauri::AppHandle,
    path: &str,
) -> Result<model_manager::ModelInfo, String> {
    let Some(uri) = crate::backup::normalized_content_uri(path) else {
        return service::import_model(path.to_string());
    };

    let filename = model_manager::filename_from_content_uri(uri)
        .filter(|name| name.to_ascii_lowercase().ends_with(".gguf"))
        .unwrap_or_else(|| {
            println!(
                "[Import] content URI 未包含 .gguf 文件名，使用默认文件名: {}",
                uri
            );
            "imported-model.gguf".to_string()
        });

    let file_path = FilePath::from_str(uri).expect("FilePath 接受任意字符串");
    let mut options = OpenOptions::new();
    options.read(true);
    let file = app
        .fs()
        .open(file_path, options)
        .map_err(|e| format!("打开所选模型文件失败: {e}"))?;

    let dir = model_manager::ensure_models_dir()?;
    model_manager::import_model_from_reader(file, &filename, &dir)
}

/// 加载本地模型（支持预置和用户导入）
///
/// 同步 Tauri 命令会在主线程执行，模型加载可能耗时数十秒，必须放到阻塞线程，避免 Android 端 ANR
#[command]
pub async fn llm_load_model(
    model_id: String,
    context_size: Option<u32>,
    gpu_layers: Option<i32>,
    silent_llama_logs: Option<bool>,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        service::load_model(model_id, context_size, gpu_layers, silent_llama_logs)
    })
    .await
    .map_err(|e| format!("模型加载任务失败: {e}"))?
}

/// 卸载本地模型
#[command]
pub async fn llm_unload_model() -> Result<(), String> {
    tokio::task::spawn_blocking(service::unload_model)
        .await
        .map_err(|e| format!("模型卸载任务失败: {e}"))?
}

/// 非流式推理
///
/// 推理耗时较长（移动端 CPU 更明显），同步命令会阻塞 UI 主线程触发 ANR，故放到阻塞线程执行
#[command]
pub async fn llm_inference(prompt: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || service::inference(prompt))
        .await
        .map_err(|e| format!("推理任务失败: {e}"))?
}

/// 流式推理（通过 llm-stream-token 事件推送文本片段）
#[command]
pub async fn llm_inference_stream(app: tauri::AppHandle, prompt: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || service::inference_stream(&prompt, &TauriSink::new(app)))
        .await
        .map_err(|e| format!("流式推理任务失败: {e}"))?
}

/// 下载预置模型（通过 llm-download-progress 事件推送进度）
#[command]
pub async fn llm_download_model(app: tauri::AppHandle, model_id: String) -> Result<(), String> {
    service::download_model(model_id, Arc::new(TauriSink::new(app))).await
}

/// 删除已下载的模型（支持预置和用户导入）
#[command]
pub fn llm_delete_model(model_id: String) -> Result<(), String> {
    service::delete_model(model_id)
}

/// 获取系统资源信息（内存 / 磁盘空间 / 推荐模型）
#[command]
pub fn llm_get_system_info() -> memory::SystemInfo {
    service::get_system_info()
}

/// 在系统文件管理器中打开模型存储目录
#[command]
pub fn llm_open_models_dir() -> Result<(), String> {
    let dir = service::models_dir();
    let path = dir.to_string_lossy().to_string();
    println!("[LLM] 打开模型目录: {}", path);

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开目录失败: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开目录失败: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开目录失败: {}", e))?;
    }

    // Android 端无法直接调用系统文件管理器，返回路径由前端 Toast 展示
    #[cfg(target_os = "android")]
    {
        return Err(format!("Android 端请手动前往: {}", path));
    }

    #[cfg(not(target_os = "android"))]
    Ok(())
}

/// 调试日志命令：输出关键路径和环境信息到控制台（Android 可通过 logcat 查看）
#[command]
pub fn llm_debug_log() -> String {
    service::debug_log()
}
