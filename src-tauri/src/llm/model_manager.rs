// ============================================================
// 本地模型管理器：模型下载、校验、路径管理
// ============================================================
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// 打印日志到控制台（Android 上可通过 logcat 查看）
fn log_info(tag: &str, msg: &str) {
    println!("[{}] {}", tag, msg);
}

fn log_error(tag: &str, msg: &str) {
    eprintln!("[{} ERROR] {}", tag, msg);
}

fn log_warn(msg: &str) {
    eprintln!("[Download WARN] {}", msg);
}

/// 递归格式化错误链，便于定位 reqwest/hyper 底层失败原因
fn format_error_chain(e: &dyn std::error::Error) -> String {
    let mut parts = vec![e.to_string()];
    let mut source = e.source();
    while let Some(s) = source {
        parts.push(format!("caused by: {}", s));
        source = s.source();
    }
    parts.join(" | ")
}

/// 构建全局复用的 reqwest 客户端
/// - 显式启用 rustls（纯 Rust TLS，不依赖系统 OpenSSL）
/// - 设置超时，避免 Android 上无限等待
fn build_http_client() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .use_rustls_tls()
        .connect_timeout(std::time::Duration::from_secs(30))
        .timeout(std::time::Duration::from_secs(600))
        .build()
}

/// 设置数据根目录（应在应用启动时调用一次，桌面端传 Tauri app_data_dir）
pub fn set_models_dir(base: PathBuf) {
    let data_dir = base.join("novel-proofreader");
    log_info("ModelManager", &format!("设置数据目录: {}", data_dir.display()));
    crate::paths::set_data_dir(data_dir);
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    /// 任务类型标签（general 通用 / correction 纠错专用）
    pub model_type: String,
    /// 所属模型家族（qwen / gemma / glm / deepseek / minicpm / yi / llama / correction / imported）
    pub family: String,
    pub filename: String,
    pub url: String,
    pub size_mb: u64,
    pub sha256: String,
    pub description: String,
    pub recommended: bool,
}

/// 按文件名推断导入模型类型（仅识别常见纠错模型命名，其余按通用模型处理）
pub fn infer_imported_model_type(filename: &str) -> String {
    let lower = filename.to_ascii_lowercase();
    if lower.contains("correction") || lower.contains("errorcorrector") || filename.contains("纠错") {
        "correction".to_string()
    } else {
        "general".to_string()
    }
}

/// 预置模型列表（按模型家族归类，家族内按体积从小到大排列）
pub fn get_preset_models() -> Vec<ModelInfo> {
    vec![
        // ── Qwen 家族（阿里通义千问）────────────────────────────
        ModelInfo {
            id: "qwen3-0.6b-q8_0".to_string(),
            name: "Qwen3 0.6B (Q8_0)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "Qwen3-0.6B-Q8_0.gguf".to_string(),
            url: "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q8_0.gguf".to_string(),
            size_mb: 610,
            sha256: "".to_string(),
            description: "Qwen3 极轻量版，低配设备快速查错".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "qwen2.5-0.5b-q8_0".to_string(),
            name: "Qwen 2.5 0.5B (Q8_0)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "qwen2.5-0.5b-instruct-q8_0.gguf".to_string(),
            url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q8_0.gguf".to_string(),
            size_mb: 644,
            sha256: "".to_string(),
            description: "极限轻量，适合低配设备快速查错".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "qwen3-1.7b-q4_k_m".to_string(),
            name: "Qwen3 1.7B (Q4_K_M)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "Qwen3-1.7B-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf".to_string(),
            size_mb: 1056,
            sha256: "".to_string(),
            description: "Qwen3 轻量版，速度与质量平衡".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "qwen2.5-1.5b-q8_0".to_string(),
            name: "Qwen 2.5 1.5B (Q8_0)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "qwen2.5-1.5b-instruct-q8_0.gguf".to_string(),
            url: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q8_0.gguf".to_string(),
            size_mb: 1807,
            sha256: "".to_string(),
            description: "轻量快速，适合简单错别字检测".to_string(),
            recommended: true,
        },
        ModelInfo {
            id: "qwen2.5-3b-instruct-q4_k_m".to_string(),
            name: "Qwen 2.5 3B (Q4_K_M)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "qwen2.5-3b-instruct-q4_k_m.gguf".to_string(),
            url: "https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf".to_string(),
            size_mb: 2007,
            sha256: "".to_string(),
            description: "轻量通用，校对与角色分析兼顾".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "qwen3-4b-instruct-2507-q4_k_m".to_string(),
            name: "Qwen3 4B Instruct 2507 (Q4_K_M)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf".to_string(),
            size_mb: 2382,
            sha256: "".to_string(),
            description: "Qwen3 4B 非思考版，语义理解更强，适合综合校对".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "qwen3.8-4b-distill-q6_k".to_string(),
            name: "Qwen3.8 4B Distill (Q6_K)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "Qwen3.8-4B-Q6_K.gguf".to_string(),
            url: "https://huggingface.co/empero-ai/Qwen3.8-4B-Distill-GGUF/resolve/main/Qwen3.8-4B-Q6_K.gguf".to_string(),
            size_mb: 3398,
            sha256: "".to_string(),
            description: "Qwen3.8 蒸馏版 4B 模型，通用能力强，适合综合校对".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "qwen2.5-7b-instruct-q3_k_m".to_string(),
            name: "Qwen 2.5 7B (Q3_K_M)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "qwen2.5-7b-instruct-q3_k_m.gguf".to_string(),
            url: "https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/main/qwen2.5-7b-instruct-q3_k_m.gguf".to_string(),
            size_mb: 3632,
            sha256: "".to_string(),
            description: "中文校对首选，平衡性能与精度".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "qwen3-8b-q4_k_m".to_string(),
            name: "Qwen3 8B (Q4_K_M)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "Qwen3-8B-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/unsloth/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf".to_string(),
            size_mb: 4795,
            sha256: "".to_string(),
            description: "Qwen3 8B 通用版，长文本与角色分析更稳".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "qwen3-14b-q4_k_m".to_string(),
            name: "Qwen3 14B (Q4_K_M)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "Qwen3-14B-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/unsloth/Qwen3-14B-GGUF/resolve/main/Qwen3-14B-Q4_K_M.gguf".to_string(),
            size_mb: 8585,
            sha256: "".to_string(),
            description: "高质量通用版，建议 16GB 以上内存，适合整本长篇分析".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "qwen2.5-14b-instruct-q4_k_m".to_string(),
            name: "Qwen 2.5 14B (Q4_K_M)".to_string(),
            family: "qwen".to_string(),
            model_type: "general".to_string(),
            filename: "Qwen2.5-14B-Instruct-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/bartowski/Qwen2.5-14B-Instruct-GGUF/resolve/main/Qwen2.5-14B-Instruct-Q4_K_M.gguf".to_string(),
            size_mb: 8572,
            sha256: "".to_string(),
            description: "更高质量，适合整本分析与复杂推理".to_string(),
            recommended: false,
        },
        // ── Gemma 家族（Google）────────────────────────────────
        ModelInfo {
            id: "gemma-3-1b-it-q4_k_m".to_string(),
            name: "Gemma 3 1B (Q4_K_M)".to_string(),
            family: "gemma".to_string(),
            model_type: "general".to_string(),
            filename: "gemma-3-1b-it-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/unsloth/gemma-3-1b-it-GGUF/resolve/main/gemma-3-1b-it-Q4_K_M.gguf".to_string(),
            size_mb: 769,
            sha256: "".to_string(),
            description: "谷歌 Gemma 3 1B，多语言轻量通用".to_string(),
            recommended: false,
        },
        ModelInfo {
            id: "gemma-3-4b-it-q4_k_m".to_string(),
            name: "Gemma 3 4B (Q4_K_M)".to_string(),
            family: "gemma".to_string(),
            model_type: "general".to_string(),
            filename: "gemma-3-4b-it-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/unsloth/gemma-3-4b-it-GGUF/resolve/main/gemma-3-4b-it-Q4_K_M.gguf".to_string(),
            size_mb: 2375,
            sha256: "".to_string(),
            description: "谷歌 Gemma 3 4B，多语言理解与生成".to_string(),
            recommended: false,
        },
        // ── GLM 家族（智谱 AI）────────────────────────────────
        ModelInfo {
            id: "glm-4-9b-0414-q4_k_m".to_string(),
            name: "GLM-4 9B 0414 (Q4_K_M)".to_string(),
            family: "glm".to_string(),
            model_type: "general".to_string(),
            filename: "GLM-4-9B-0414-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/unsloth/GLM-4-9B-0414-GGUF/resolve/main/GLM-4-9B-0414-Q4_K_M.gguf".to_string(),
            size_mb: 5881,
            sha256: "".to_string(),
            description: "智谱 GLM-4 9B，中文长文理解优秀".to_string(),
            recommended: false,
        },
        // ── DeepSeek 家族（深度求索）──────────────────────────
        ModelInfo {
            id: "deepseek-r1-distill-qwen-7b-q4_k_m".to_string(),
            name: "DeepSeek R1 Distill Qwen 7B (Q4_K_M)".to_string(),
            family: "deepseek".to_string(),
            model_type: "general".to_string(),
            filename: "DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/unsloth/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf".to_string(),
            size_mb: 4466,
            sha256: "".to_string(),
            description: "蒸馏推理模型，适合复杂语义分析，输出速度较慢".to_string(),
            recommended: false,
        },
        // ── MiniCPM 家族（面壁智能）───────────────────────────
        ModelInfo {
            id: "minicpm4-8b-q4_k_m".to_string(),
            name: "MiniCPM4 8B (Q4_K_M)".to_string(),
            family: "minicpm".to_string(),
            model_type: "general".to_string(),
            filename: "MiniCPM4-8B-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/openbmb/MiniCPM4-8B-GGUF/resolve/main/MiniCPM4-8B-Q4_K_M.gguf".to_string(),
            size_mb: 4735,
            sha256: "".to_string(),
            description: "面壁 MiniCPM4 8B，端侧高效中文模型".to_string(),
            recommended: false,
        },
        // ── Yi 家族（零一万物）────────────────────────────────
        ModelInfo {
            id: "yi-1.5-6b-chat-q4_k_m".to_string(),
            name: "Yi-1.5 6B Chat (Q4_K_M)".to_string(),
            family: "yi".to_string(),
            model_type: "general".to_string(),
            filename: "Yi-1.5-6B-Chat-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/bartowski/Yi-1.5-6B-Chat-GGUF/resolve/main/Yi-1.5-6B-Chat-Q4_K_M.gguf".to_string(),
            size_mb: 3504,
            sha256: "".to_string(),
            description: "零一万物 Yi-1.5 6B，中文语感自然".to_string(),
            recommended: false,
        },
        // ── Llama 家族（Meta）────────────────────────────────
        ModelInfo {
            id: "llama-3.1-8b-instruct-q4_k_m".to_string(),
            name: "Llama 3.1 8B Instruct (Q4_K_M)".to_string(),
            family: "llama".to_string(),
            model_type: "general".to_string(),
            filename: "Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/bartowski/Meta-Llama-3.1-8B-Instruct-GGUF/resolve/main/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf".to_string(),
            size_mb: 4693,
            sha256: "".to_string(),
            description: "Meta Llama 3.1 8B，通用多语言模型，中文能力一般".to_string(),
            recommended: false,
        },
        // ── 中文纠错专用 ──────────────────────────────────────
        ModelInfo {
            id: "chinese-text-correction-1.5b-q4_k_m".to_string(),
            name: "Chinese Text Correction 1.5B (Q4_K_M)".to_string(),
            family: "correction".to_string(),
            model_type: "correction".to_string(),
            filename: "chinese-text-correction-1.5b.Q4_K_M.gguf".to_string(),
            url: "https://huggingface.co/QuantFactory/chinese-text-correction-1.5b-GGUF/resolve/main/chinese-text-correction-1.5b.Q4_K_M.gguf".to_string(),
            size_mb: 940,
            sha256: "".to_string(),
            description: "中文文本纠错专用模型，擅长语法和语义纠错".to_string(),
            recommended: true,
        },
    ]
}

/// 获取模型存储目录
/// 由 [`crate::paths`] 统一解析（桌面端 app_data_dir，Web 端 PROOFREADER_DATA_DIR）
pub fn get_models_dir() -> PathBuf {
    crate::paths::models_dir()
}

/// 检查模型是否已下载
pub fn is_model_downloaded(model: &ModelInfo) -> bool {
    let path = get_models_dir().join(&model.filename);
    if !path.exists() {
        return false;
    }

    // 若配置了 SHA256 则校验
    if !model.sha256.is_empty() {
        if let Ok(hash) = compute_sha256(&path) {
            return hash == model.sha256;
        }
        return false;
    }

    true
}

/// 获取已下载的模型路径
pub fn get_model_path(model: &ModelInfo) -> Option<PathBuf> {
    let path = get_models_dir().join(&model.filename);
    if path.exists() {
        Some(path)
    } else {
        None
    }
}

/// 计算文件 SHA256
fn compute_sha256(path: &PathBuf) -> Result<String, std::io::Error> {
    use sha2::{Sha256, Digest};
    use std::io::Read;

    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 8192];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 { break; }
        hasher.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 确保模型目录存在
pub fn ensure_models_dir() -> Result<PathBuf, String> {
    let dir = get_models_dir();
    log_info("ModelManager", &format!("确保模型目录存在: {}", dir.display()));
    if let Err(e) = std::fs::create_dir_all(&dir) {
        log_error("ModelManager", &format!("创建模型目录失败: {} (路径: {})", e, dir.display()));
        return Err(format!("创建模型目录失败: {}", e));
    }
    log_info("ModelManager", "模型目录已就绪");
    Ok(dir)
}

/// 获取所有已下载的模型
pub fn get_downloaded_models() -> Vec<ModelInfo> {
    get_preset_models()
        .into_iter()
        .filter(|m| is_model_downloaded(m))
        .collect()
}

/// 扫描模型目录中所有 .gguf 文件，返回可用模型列表（含预置 + 用户导入）
pub fn scan_available_models() -> Vec<ModelInfo> {
    let dir = get_models_dir();
    let presets: Vec<ModelInfo> = get_preset_models();
    let mut models: Vec<ModelInfo> = Vec::new();

    // 先加入已下载的预置模型
    for p in &presets {
        if is_model_downloaded(p) {
            models.push(p.clone());
        }
    }

    // 扫描目录中所有 .gguf 文件，将非预置的文件作为用户导入模型
    let preset_filenames: std::collections::HashSet<&str> =
        presets.iter().map(|m| m.filename.as_str()).collect();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if let Some(filename) = path.file_name().and_then(|s| s.to_str()) {
                if filename.ends_with(".gguf") && !preset_filenames.contains(filename) {
                    // 忽略临时下载文件
                    if filename.ends_with(".download") {
                        continue;
                    }
                    let size_mb = match std::fs::metadata(&path) {
                        Ok(meta) => meta.len() / 1024 / 1024,
                        Err(_) => 0,
                    };
                    models.push(ModelInfo {
                        id: format!("user-imported-{}", filename),
                        name: filename.replace(".gguf", "").replace('_', " "),
                        model_type: infer_imported_model_type(filename),
                        family: "imported".to_string(),
                        filename: filename.to_string(),
                        url: String::new(),
                        size_mb,
                        sha256: String::new(),
                        description: "用户导入模型".to_string(),
                        recommended: false,
                    });
                }
            }
        }
    }

    models
}

/// 校验并规范化导入文件名：拒绝路径分隔符，扩展名统一为小写 `.gguf`
fn normalize_import_filename(filename: &str) -> Result<String, String> {
    if filename.is_empty()
        || filename == "."
        || filename == ".."
        || filename.contains(['/', '\\', '\0'])
    {
        log_error("Import", &format!("无效的模型文件名: {}", filename));
        return Err("无效的模型文件名".to_string());
    }
    if filename.len() <= ".gguf".len() || !filename.to_ascii_lowercase().ends_with(".gguf") {
        log_error("Import", &format!("文件格式不支持: {}", filename));
        return Err("仅支持导入 .gguf 格式的模型文件".to_string());
    }
    Ok(format!(
        "{}.gguf",
        &filename[..filename.len() - ".gguf".len()]
    ))
}

/// 百分号解码（Android SAF 返回的 content:// URI 可能对路径进行编码）
fn percent_decode(input: &str) -> String {
    fn hex_value(byte: u8) -> Option<u8> {
        match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            b'A'..=b'F' => Some(byte - b'A' + 10),
            _ => None,
        }
    }

    let bytes = input.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex_value(bytes[i + 1]), hex_value(bytes[i + 2])) {
                decoded.push(high * 16 + low);
                i += 3;
                continue;
            }
        }
        decoded.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

/// 从 Android content:// URI 中解析模型文件名。
///
/// 兼容 `.../document/primary%3ADownload%2Fmodel.gguf` 这类编码路径，
/// 以及 URI 末尾附带 query / fragment 的情况。
pub fn filename_from_content_uri(uri: &str) -> Option<String> {
    let path = uri.split(['?', '#']).next().unwrap_or(uri);
    let segment = path.rsplit('/').next()?;
    let decoded = percent_decode(segment);
    let name = decoded.rsplit(['/', '\\']).next()?.trim();
    (!name.is_empty()).then(|| name.to_string())
}

/// 从调用方已经打开的数据流导入 GGUF 模型到指定目录。
///
/// Android 的 content:// URI 不能按普通文件路径打开，调用方需先经
/// tauri-plugin-fs 取得文件流再传入；复制使用 `io::copy` 流式进行，
/// 不会把整个模型读入内存。
pub fn import_model_from_reader<R: std::io::Read>(
    mut reader: R,
    filename: &str,
    dir: &std::path::Path,
) -> Result<ModelInfo, String> {
    let filename = normalize_import_filename(filename)?;
    log_info("Import", &format!("开始导入模型: {}", filename));

    std::fs::create_dir_all(dir).map_err(|e| format!("创建模型目录失败: {}", e))?;

    // 先写入模型目录下的临时文件，成功后再原子重命名；
    // 避免中途失败时留下一个会被 scan_available_models 扫到的半截 .gguf。
    let mut temp =
        tempfile::NamedTempFile::new_in(dir).map_err(|e| format!("创建模型临时文件失败: {}", e))?;
    let copied =
        std::io::copy(&mut reader, &mut temp).map_err(|e| format!("复制模型文件失败: {}", e))?;
    if copied == 0 {
        log_error("Import", "模型文件为空");
        return Err("模型文件为空".to_string());
    }
    {
        use std::io::Write;
        temp.flush()
            .map_err(|e| format!("写入模型文件失败: {}", e))?;
    }

    // 若已存在同名文件则加数字后缀，最多尝试 999 次
    let stem = std::path::Path::new(&filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("model")
        .to_string();
    let mut final_dest = None;
    for i in 0..=999 {
        let candidate = if i == 0 {
            dir.join(&filename)
        } else {
            dir.join(format!("{}_{}.gguf", stem, i))
        };
        match temp.persist_noclobber(&candidate) {
            Ok(_) => {
                final_dest = Some(candidate);
                break;
            }
            Err(err) if err.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = err.file;
            }
            Err(err) => {
                log_error(
                    "Import",
                    &format!("保存模型文件失败: {} ({})", err.error, candidate.display()),
                );
                return Err(format!("保存模型文件失败: {}", err.error));
            }
        }
    }
    let final_dest = final_dest.ok_or_else(|| {
        log_error("Import", "文件名冲突过多");
        "文件名冲突过多".to_string()
    })?;

    let size_mb = copied / 1024 / 1024;
    let final_filename = final_dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&filename)
        .to_string();

    log_info(
        "Import",
        &format!("导入成功: {} ({} MB)", final_filename, size_mb),
    );

    Ok(ModelInfo {
        id: format!("user-imported-{}", final_filename),
        name: final_filename.replace(".gguf", "").replace('_', " "),
        model_type: infer_imported_model_type(&final_filename),
        family: "imported".to_string(),
        filename: final_filename,
        url: String::new(),
        size_mb,
        sha256: String::new(),
        description: "用户导入模型".to_string(),
        recommended: false,
    })
}

/// 导入外部 GGUF 模型文件到模型目录
pub fn import_model(src_path: &std::path::Path) -> Result<ModelInfo, String> {
    log_info("Import", &format!("开始导入模型: {}", src_path.display()));

    if !src_path.exists() {
        log_error("Import", &format!("源文件不存在: {}", src_path.display()));
        return Err("源文件不存在".to_string());
    }
    let filename = src_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("无效的文件路径")?;
    log_info("Import", &format!("文件名: {}", filename));
    if !filename.to_ascii_lowercase().ends_with(".gguf") {
        log_error("Import", &format!("文件格式不支持: {}", filename));
        return Err("仅支持导入 .gguf 格式的模型文件".to_string());
    }

    let dir = ensure_models_dir()?;
    let file = std::fs::File::open(src_path)
        .map_err(|e| format!("打开模型文件失败: {} ({})", e, src_path.display()))?;
    import_model_from_reader(file, filename, &dir)
}

/// 按 id 查找可用模型（优先预置列表，再扫描目录）
pub fn find_model_by_id(model_id: &str) -> Option<ModelInfo> {
    get_preset_models()
        .into_iter()
        .find(|m| m.id == model_id)
        .or_else(|| scan_available_models().into_iter().find(|m| m.id == model_id))
}

/// 获取模型文件的完整路径（支持预置和用户导入）
pub fn get_model_path_by_id(model_id: &str) -> Option<PathBuf> {
    if let Some(m) = find_model_by_id(model_id) {
        get_model_path(&m)
    } else {
        None
    }
}

/// 下载进度回调
pub type ProgressFn = dyn Fn(u64, u64) + Send + Sync;

/// 尝试下载指定 URL 的内容到 tmp_path，返回 HTTP 响应
/// 供 download_model 内部使用，支持多 URL 重试
async fn download_from_url(
    client: &reqwest::Client,
    url: &str,
    tmp_path: &std::path::Path,
    expected_size: u64,
    progress: &ProgressFn,
) -> Result<u64, String> {
    use futures_util::StreamExt;

    log_info("Download", &format!("尝试下载 URL: {}", url));
    let resp = match client.get(url).send().await {
        Ok(r) => {
            log_info("Download", &format!("HTTP 响应状态: {}", r.status()));
            r
        }
        Err(e) => {
            log_error("Download", &format!("请求失败: {} (URL: {})", format_error_chain(&e), url));
            return Err(format!("下载请求失败: {}", e));
        }
    };
    if !resp.status().is_success() {
        log_error("Download", &format!("下载失败: HTTP {} (URL: {})", resp.status(), url));
        return Err(format!("下载失败: HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(expected_size);
    log_info("Download", &format!("文件总大小: {} bytes", total));

    let mut file = match std::fs::File::create(tmp_path) {
        Ok(f) => f,
        Err(e) => {
            log_error("Download", &format!("创建临时文件失败: {} (路径: {})", e, tmp_path.display()));
            return Err(format!("创建临时文件失败: {}", e));
        }
    };
    let mut downloaded: u64 = 0;
    let mut stream = resp.bytes_stream();

    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(e) => {
                log_error("Download", &format!("下载中断: {}", format_error_chain(&e)));
                return Err(format!("下载中断: {}", e));
            }
        };
        if let Err(e) = std::io::Write::write_all(&mut file, &chunk) {
            log_error("Download", &format!("写入文件失败: {} (已下载: {} bytes)", e, downloaded));
            return Err(format!("写入文件失败: {}", e));
        }
        downloaded += chunk.len() as u64;
        progress(downloaded, total);
    }
    drop(file);
    log_info("Download", &format!("下载完成，共 {} bytes", downloaded));
    Ok(downloaded)
}

/// 下载模型到模型目录（流式写入，progress 回调 (已下载字节, 总字节)）
/// 支持 HuggingFace 镜像站回退：主站失败时自动尝试 hf-mirror.com
pub async fn download_model(model: &ModelInfo, progress: &ProgressFn) -> Result<PathBuf, String> {
    log_info("Download", &format!("开始下载模型: {} -> {}", model.name, model.url));

    let dir = ensure_models_dir()?;
    let final_path = dir.join(&model.filename);
    // 下载到临时文件，完成后原子重命名，避免半成品被误认为已下载
    let tmp_path = dir.join(format!("{}.download", model.filename));

    log_info("Download", &format!("临时文件路径: {}", tmp_path.display()));

    let client = match build_http_client() {
        Ok(c) => c,
        Err(e) => {
            log_error("Download", &format!("构建 HTTP 客户端失败: {}", format_error_chain(&e)));
            return Err(format!("构建 HTTP 客户端失败: {}", e));
        }
    };

    // 构建候选 URL 列表：主 URL + 镜像回退
    let mut urls = vec![model.url.clone()];
    if model.url.contains("huggingface.co") {
        let mirror_url = model.url.replace("huggingface.co", "hf-mirror.com");
        urls.push(mirror_url);
    }

    let expected_size = model.size_mb * 1024 * 1024;
    let mut last_error = String::new();

    for url in &urls {
        // 清理上次失败的临时文件
        let _ = std::fs::remove_file(&tmp_path);

        match download_from_url(&client, url, &tmp_path, expected_size, progress).await {
            Ok(downloaded) => {
                // 完整性校验：配置 SHA256 时校验，否则至少校验文件非空
                if !model.sha256.is_empty() {
                    log_info("Download", "校验 SHA256...");
                    let hash = match compute_sha256(&tmp_path) {
                        Ok(h) => h,
                        Err(e) => {
                            log_error("Download", &format!("校验失败: {}", e));
                            last_error = format!("校验失败: {}", e);
                            continue;
                        }
                    };
                    if hash != model.sha256 {
                        let _ = std::fs::remove_file(&tmp_path);
                        log_error("Download", "SHA256 校验不匹配");
                        last_error = "模型文件校验失败（SHA256 不匹配）".to_string();
                        continue;
                    }
                    log_info("Download", "SHA256 校验通过");
                } else if downloaded == 0 {
                    let _ = std::fs::remove_file(&tmp_path);
                    log_error("Download", "下载内容为空");
                    last_error = "下载内容为空".to_string();
                    continue;
                }

                if let Err(e) = std::fs::rename(&tmp_path, &final_path) {
                    log_error("Download", &format!("保存模型文件失败: {} ({} -> {})", e, tmp_path.display(), final_path.display()));
                    return Err(format!("保存模型文件失败: {}", e));
                }
                log_info("Download", &format!("模型已保存: {}", final_path.display()));
                return Ok(final_path);
            }
            Err(e) => {
                last_error = e.clone();
                log_warn(&format!("该 URL 下载失败，尝试下一个候选 URL（如有）: {}", e));
                continue;
            }
        }
    }

    // 所有 URL 均失败
    let _ = std::fs::remove_file(&tmp_path);
    log_error("Download", &format!("所有下载源均失败，最后错误: {}", last_error));
    Err(format!("下载失败: {}", last_error))
}

/// 删除已下载的模型文件
pub fn delete_model(model: &ModelInfo) -> Result<(), String> {
    let path = get_models_dir().join(&model.filename);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("删除模型失败: {}", e))?;
    }
    // 同时清理可能残留的临时下载文件
    let tmp = get_models_dir().join(format!("{}.download", model.filename));
    if tmp.exists() {
        let _ = std::fs::remove_file(&tmp);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_model_path_generation() {
        let dir = get_models_dir();
        assert!(dir.to_string_lossy().contains("novel-proofreader"));
        assert!(dir.to_string_lossy().contains("models"));
    }

    #[test]
    fn test_preset_models_not_empty() {
        let models = get_preset_models();
        assert!(!models.is_empty());
        for m in &models {
            assert!(!m.id.is_empty());
            assert!(!m.family.is_empty(), "模型必须归属到某个家族: {}", m.id);
            assert!(
                m.model_type == "general" || m.model_type == "correction",
                "模型类型标签非法: {} -> {}",
                m.id,
                m.model_type
            );
            assert!(m.filename.ends_with(".gguf"));
            assert!(m.url.starts_with("https://"));
            assert!(m.size_mb > 0);
        }
        let correction = models
            .iter()
            .find(|m| m.id == "chinese-text-correction-1.5b-q4_k_m")
            .expect("必须存在纠错专用预置模型");
        assert_eq!(correction.model_type, "correction");
    }

    #[test]
    fn test_infer_imported_model_type() {
        assert_eq!(
            infer_imported_model_type("chinese-text-correction-1.5b.Q4_K_M.gguf"),
            "correction"
        );
        assert_eq!(infer_imported_model_type("中文纠错模型.gguf"), "correction");
        assert_eq!(infer_imported_model_type("Qwen3-14B-Q4_K_M.gguf"), "general");
    }

    #[test]
    fn test_preset_model_ids_unique() {
        let models = get_preset_models();
        let mut ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), models.len(), "预置模型 id 必须唯一");
    }

    #[test]
    fn test_undownloaded_model_not_detected() {
        let ghost = ModelInfo {
            id: "ghost".to_string(),
            name: "不存在的模型".to_string(),
            model_type: "general".to_string(),
            family: "imported".to_string(),
            filename: "__ghost_model_never_exists__.gguf".to_string(),
            url: "https://example.com/x.gguf".to_string(),
            size_mb: 1,
            sha256: String::new(),
            description: String::new(),
            recommended: false,
        };
        assert!(!is_model_downloaded(&ghost));
        assert!(get_model_path(&ghost).is_none());
    }

    #[test]
    fn filename_from_content_uri_handles_android_shapes() {
        assert_eq!(
            filename_from_content_uri(
                "content://com.android.fileexplorer.myprovider/external_files/Download/LLMs/Qwen3-4B-TripleX-Heretic-Uncensored-Q8_0.gguf"
            )
            .as_deref(),
            Some("Qwen3-4B-TripleX-Heretic-Uncensored-Q8_0.gguf")
        );
        assert_eq!(
            filename_from_content_uri(
                "content://com.android.externalstorage.documents/document/primary%3ADownload%2FLLMs%2Fqwen.gguf?foo=1"
            )
            .as_deref(),
            Some("qwen.gguf")
        );
        assert_eq!(
            filename_from_content_uri("content://provider/tree/download").as_deref(),
            Some("download")
        );
        assert_eq!(filename_from_content_uri("content://provider/"), None);
        assert_eq!(filename_from_content_uri("content://provider/%2F"), None);
    }

    #[test]
    fn import_model_from_reader_writes_file_and_renames_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let data = b"GGUF-DEMO-MODEL-CONTENT";

        let first = import_model_from_reader(
            std::io::Cursor::new(&data[..]),
            "Qwen3-4B-Test.gguf",
            dir.path(),
        )
        .unwrap();
        assert_eq!(first.filename, "Qwen3-4B-Test.gguf");
        assert_eq!(first.id, "user-imported-Qwen3-4B-Test.gguf");
        assert_eq!(
            std::fs::read(dir.path().join("Qwen3-4B-Test.gguf")).unwrap(),
            data
        );

        let second = import_model_from_reader(
            std::io::Cursor::new(&data[..]),
            "Qwen3-4B-Test.gguf",
            dir.path(),
        )
        .unwrap();
        assert_eq!(second.filename, "Qwen3-4B-Test_1.gguf");
        assert!(dir.path().join("Qwen3-4B-Test_1.gguf").exists());
    }

    #[test]
    fn import_model_from_reader_normalizes_extension_and_rejects_bad_names() {
        let dir = tempfile::tempdir().unwrap();

        let imported =
            import_model_from_reader(std::io::Cursor::new(b"data"), "Model.GGUF", dir.path())
                .unwrap();
        assert_eq!(imported.filename, "Model.gguf");

        for bad in ["model.bin", "", "..", "../escape.gguf", "a/b.gguf", "a\\b.gguf"] {
            assert!(
                import_model_from_reader(std::io::Cursor::new(b"data"), bad, dir.path()).is_err(),
                "应拒绝非法文件名: {bad:?}"
            );
        }
    }

    #[test]
    fn import_model_from_reader_rejects_empty_file_without_leaving_artifacts() {
        let dir = tempfile::tempdir().unwrap();
        let result = import_model_from_reader(
            std::io::Cursor::new(Vec::<u8>::new()),
            "empty.gguf",
            dir.path(),
        );
        assert!(result.is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}
