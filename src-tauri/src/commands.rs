use tauri::command;

/// Android 侧 Kotlin 插件句柄，用于调用 ProofreadPlugin
#[cfg(target_os = "android")]
pub struct ProofreadPluginHandle(pub tauri::plugin::PluginHandle<tauri::Wry>);

#[command]
pub async fn start_tts_service(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = app.state::<ProofreadPluginHandle>().0.clone();
        handle
            .run_mobile_plugin_async::<()>("startTts", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(())
    }
}

#[command]
pub async fn stop_tts_service(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = app.state::<ProofreadPluginHandle>().0.clone();
        handle
            .run_mobile_plugin_async::<()>("stopTts", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(())
    }
}

#[command]
pub async fn update_tts_notification(
    app: tauri::AppHandle,
    title: String,
    is_playing: bool,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = app.state::<ProofreadPluginHandle>().0.clone();
        handle
            .run_mobile_plugin_async::<()>(
                "updateTtsNotification",
                serde_json::json!({ "title": title, "isPlaying": is_playing }),
            )
            .await
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, title, is_playing);
        Ok(())
    }
}

#[cfg(not(target_os = "android"))]
fn open_in_system_browser(target: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(target).spawn();
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("cmd")
        .args(["/C", "start", "", target])
        .spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(target).spawn();
    result
        .map(|_| ())
        .map_err(|error| format!("打开浏览器失败: {error}"))
}

/// 在系统浏览器中打开外部链接（Android 走原生 Intent，避免 target="_blank" 占用应用 WebView）
#[command]
pub async fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let parsed = reqwest::Url::parse(&url).map_err(|error| format!("地址无效: {error}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持 http/https 地址".to_string());
    }
    let target = parsed.as_str().to_string();

    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = app.state::<ProofreadPluginHandle>().0.clone();
        handle
            .run_mobile_plugin_async::<()>("openExternalUrl", serde_json::json!({ "url": target }))
            .await
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        open_in_system_browser(&target)
    }
}

/// 打开 macOS「隐私与安全性 → 完全磁盘访问权限」设置面板
/// 注意：macOS 不允许应用自动授予该权限，只能引导用户手动开启。
#[command]
pub fn macos_open_full_disk_access_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
            .spawn()
            .map_err(|e| format!("打开系统设置失败: {}", e))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("仅 macOS 支持完全磁盘访问权限设置".to_string())
    }
}

/// 检测是否已获得「完全磁盘访问权限」
/// 依据：能打开用户 TCC 数据库即代表已授权，反之会被系统拒绝（EPERM）
#[command]
pub fn macos_check_full_disk_access() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME").map_err(|_| "无法获取用户主目录".to_string())?;
        let tcc = std::path::Path::new(&home)
            .join("Library")
            .join("Application Support")
            .join("com.apple.TCC")
            .join("TCC.db");
        Ok(std::fs::File::open(tcc).is_ok())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(false)
    }
}

#[command]
pub async fn start_proofread_service(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = app.state::<ProofreadPluginHandle>().0.clone();
        handle
            .run_mobile_plugin_async::<()>("start", ())
            .await
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(())
    }
}

#[command]
pub async fn stop_proofread_service(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let handle = app.state::<ProofreadPluginHandle>().0.clone();
        handle
            .run_mobile_plugin_async::<()>("stop", ())
            .await
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(())
    }
}

/// 本地 LLM 命令模块（实现见 commands/llm.rs）
pub mod llm;
