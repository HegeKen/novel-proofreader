pub mod backup;
pub mod avatar;
pub mod commands;
pub mod emotion;
pub mod events;
pub mod external_tts;
pub mod llm;
pub mod local_tts;
pub mod paths;
pub mod sfx;
pub mod sync;
pub mod voice_design;

#[cfg(feature = "web-server")]
pub mod web;

#[cfg(target_os = "android")]
use tauri::plugin::{Builder, TauriPlugin};
use tauri::Manager;

/// 注册 Android 侧校对前台服务插件，用于桥接 Kotlin 的 ProofreadSyncService
#[cfg(target_os = "android")]
fn proofread_service_plugin() -> TauriPlugin<tauri::Wry> {
    Builder::new("proofread-service")
        .setup(|app, api| {
            let handle = api.register_android_plugin("cn.helilab.proofreader", "ProofreadPlugin")?;
            app.manage(commands::ProofreadPluginHandle(handle));
            Ok(())
        })
        .build()
}

/// 注册全局 panic 钩子：默认钩子只输出到 stderr，桌面 GUI 启动下无法留存；
/// 追加写入 panic 日志并保留原钩子行为，便于线上崩溃归因。
fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "未知 panic 载荷".to_string()
        };
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "未知位置".to_string());
        let backtrace = std::backtrace::Backtrace::force_capture();
        let entry = format!("[panic] {payload}\n  at {location}\n{backtrace}\n");
        // 日志写入失败不能反过来触发 panic
        let dir = paths::logs_dir();
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("panic.log"))
        {
            use std::io::Write;
            let _ = writeln!(f, "{entry}");
        }
        default_hook(info);
    }));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_panic_hook();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init());

    #[cfg(target_os = "android")]
    let builder = builder.plugin(proofread_service_plugin());

    builder
        .setup(|app| {
            // 初始化模型存储目录：Android 上使用 Tauri app_data_dir（可写），桌面端回退到 dirs::data_dir
            if let Ok(app_data) = app.path().app_data_dir() {
                llm::model_manager::set_models_dir(app_data);
            }
            // 分块导出会话状态（大文件经 IPC 分块写入）
            app.manage(std::sync::Arc::new(sfx::ExportSessions::new()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::start_tts_service,
            commands::stop_tts_service,
            commands::update_tts_notification,
            commands::start_proofread_service,
            commands::stop_proofread_service,
            commands::open_external_url,
            commands::macos_open_full_disk_access_settings,
            commands::macos_check_full_disk_access,
            // 全量备份与恢复
            backup::app_backup_export,
            backup::app_backup_import,
            // 多端同步（局域网直连）
            sync::sync_stage_begin,
            sync::sync_stage_clear,
            sync::sync_stage_reference_audio,
            sync::sync_stage_manifest,
            sync::sync_host_start,
            sync::sync_host_info,
            sync::sync_host_stop,
            sync::sync_pull,
            sync::sync_export_zip,
            sync::sync_import_zip,
            sync::sync_install_reference_audio,
            sync::sync_inbox_clear,
            // 本地 LLM 命令
            commands::llm::llm_get_status,
            commands::llm::llm_load_model,
            commands::llm::llm_unload_model,
            commands::llm::llm_inference,
            commands::llm::llm_inference_stream,
            commands::llm::llm_download_model,
            commands::llm::llm_delete_model,
            commands::llm::llm_get_system_info,
            commands::llm::llm_open_models_dir,
            commands::llm::llm_scan_models,
            commands::llm::llm_import_model,
            commands::llm::llm_debug_log,
            // 本地 TTS（Qwen3-TTS GGUF）命令
            local_tts::tts_local_status,
            local_tts::tts_local_start_server,
            local_tts::tts_local_stop_server,
            local_tts::tts_local_synthesize,
            local_tts::tts_local_download_model,
            local_tts::tts_local_download_mmproj,
            local_tts::tts_local_install_runtime,
            // 本地 TTS：Qwen3-TTS VoiceDesign（CrispASR）命令
            voice_design::tts_voice_design_status,
            voice_design::tts_voice_design_start_server,
            voice_design::tts_voice_design_stop_server,
            voice_design::tts_voice_design_synthesize,
            voice_design::tts_voice_design_save_character_reference,
            voice_design::tts_voice_design_download_model,
            voice_design::tts_voice_design_install_runtime,
            // 外部 OpenAI 兼容 TTS（Rust 侧请求，绕过 WebView CORS）
            external_tts::tts_external_synthesize,
            // 角色头像生成服务代理（ComfyUI / LocalDream，绕过 WebView CORS）
            avatar::avatar_http_request,
            avatar::avatar_http_stream,
            // 本地情感分析（RoBERTa 多标签，离线）
            emotion::emotion_local_status,
            emotion::emotion_local_download,
            emotion::emotion_local_import_dir,
            emotion::emotion_local_analyze,
            emotion::emotion_local_unload,
            // 有声书音效代理（Rust 侧请求 sounddino，绕过 WebView CORS）
            sfx::audiobook_fetch_sfx,
            sfx::sfx_cache_list,
            sfx::export_file_open,
            sfx::export_file_write,
            sfx::export_file_close,
            // 本地音效库（用户点击后按需抓取并保存到本地数据目录）
            sfx::sfx_library_status,
            sfx::sfx_library_read,
            sfx::sfx_library_sync,
            sfx::sfx_library_clear,
            // 多来源音效：Freesound 检索、外部站点搜索页、本地音频导入
            sfx::sfx_remote_search,
            sfx::sfx_open_source_page,
            sfx::sfx_local_import,
            sfx::sfx_local_list,
            sfx::sfx_local_remove,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            // 应用退出时结束 llama-server 子进程，避免残留占用内存/端口
            if let tauri::RunEvent::Exit = event {
                local_tts::shutdown();
                voice_design::shutdown();
            }
        });
}
