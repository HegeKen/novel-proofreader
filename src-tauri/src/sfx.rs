// ============================================================
// 有声书音效代理：从第三方站点拉取音频并以 base64 回传前端
// 用途：WebView 直接 fetch 第三方音频会被 CORS 拦截，统一走 Rust 侧请求
//
// 另含按需音效库：用户点击后抓取 sounddino 分类目录，保存到本地数据目录
// （sfx/*.json），避免把第三方音效目录随仓库分发。
//
// 音效素材的多个来源：
//   sounddino —— 本地目录库（全量抓取，可离线检索）
//   freesound —— 官方 API（用户自备 Key），结果直接用官方 CDN 试听
//   淘声网 / 爱给网 —— 站内有反爬与播放鉴权，仅用系统浏览器打开搜索页
//   本地文件 —— 用户导入的音频复制到数据目录（sfx-local），用 sfx-local:// 引用
// ============================================================
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::events::EventSink;

/// 允许代理的主机白名单，避免被当作任意 URL 抓取器
const ALLOWED_HOSTS: &[&str] = &[
    "sounddino.com",
    "www.sounddino.com",
    "freesound.org",
    "www.freesound.org",
    "cdn.freesound.org",
];

/// 允许用系统浏览器打开搜索页的外部站点
const EXTERNAL_HOSTS: &[&str] = &[
    "www.tosound.com",
    "tosound.com",
    "www.aigei.com",
    "aigei.com",
    "freesound.org",
    "www.freesound.org",
];

/// 本地导入音效的伪协议前缀，前端当作普通 URL 传给 audiobook_fetch_sfx
const LOCAL_SCHEME: &str = "sfx-local://";

/// 单个音效最大允许体积（20 MB）
const MAX_BYTES: usize = 20 * 1024 * 1024;

/// 音效库进度事件名（桌面走 Tauri 事件、Web 走 SSE）
const LIBRARY_EVENT: &str = "sfx-library-progress";

/// sounddino 站点根地址
const ORIGIN: &str = "https://sounddino.com";

/// 分页接口每页条数
const PAGE_LIMIT: usize = 48;

/// 单分类最多翻页数，防止异常数据导致死循环
const MAX_PAGES: usize = 2000;

const USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";

/// 音效分类（slug → 中文名），与抓取脚本保持一致
const CATEGORIES: &[(&str, &str)] = &[
    ("effects", "效果"),
    ("human", "人类"),
    ("musical-instruments", "乐器"),
    ("stuff", "东西"),
    ("firearms", "枪械"),
    ("transport", "交通"),
    ("construction", "建筑"),
    ("wild-birds", "野生鸟类"),
    ("nature", "自然"),
    ("wild-animals", "野生动物"),
    ("viral", "热门音效"),
    ("sports", "运动"),
    ("scary", "可怕的"),
    ("indoors", "室内"),
    ("electronics", "电子产品"),
    ("cars", "汽车"),
    ("domestic-animals", "家畜之声"),
    ("interior", "户内"),
    ("edible", "食用"),
    ("smartphones", "智能手机"),
    ("games", "游戏素材"),
    ("natural-phenomena", "自然现象"),
    ("cold-weapon", "冷兵器"),
    ("buttons", "按钮音效"),
];

/// 防止并发重复抓取
static SYNCING: AtomicBool = AtomicBool::new(false);

/// 本地音效库状态
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SfxLibraryStatus {
    pub installed: bool,
    pub categories: usize,
    pub total: usize,
    pub updated_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CategoryIndexEntry {
    id: String,
    name: String,
    file: String,
    count: usize,
}

#[derive(Deserialize)]
struct CategoryFile {
    items: Vec<serde_json::Value>,
}

/// 单条音效（序列化为紧凑数组，与前端类型保持一致）
type SfxItem = (String, String, String, u64, u64, u64);

/// 同步守卫：无论成功失败都释放抓取标记
struct SyncGuard;

impl Drop for SyncGuard {
    fn drop(&mut self) {
        SYNCING.store(false, Ordering::SeqCst);
    }
}

/// 本地音效库目录
pub fn library_dir() -> PathBuf {
    crate::paths::data_dir().join("sfx")
}

/// 已下载音效的本地缓存目录
pub fn download_cache_dir() -> PathBuf {
    crate::paths::data_dir().join("sfx-cache")
}

/// 已下载音效的缓存条目：已下载标记与本地存储地址
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SfxCacheEntry {
    pub url: String,
    pub file: String,
    /// 本地存储地址（绝对路径）
    pub path: String,
    pub size: u64,
    pub downloaded_at: u64,
}

fn cache_index_path() -> PathBuf {
    download_cache_dir().join("index.json")
}

fn read_cache_index() -> Vec<SfxCacheEntry> {
    std::fs::read_to_string(cache_index_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_cache_index(entries: &[SfxCacheEntry]) -> Result<(), String> {
    let dir = download_cache_dir();
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建音效缓存目录失败: {error}"))?;
    let content = serde_json::to_string(entries)
        .map_err(|error| format!("序列化音效缓存索引失败: {error}"))?;
    write_atomic(&cache_index_path(), &content)
}

/// 依据 URL 生成稳定的缓存文件名，确保同一地址始终命中同一份本地文件
fn cache_file_for_url(url: &str, ext: &str) -> String {
    let digest = Sha256::digest(url.as_bytes());
    let mut hash = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hash, "{byte:02x}");
    }
    format!("{hash}.{ext}")
}

/// 从 URL 路径推断音频扩展名，无法识别时按 mp3 处理
fn audio_extension_from_url(parsed: &reqwest::Url) -> String {
    let ext = Path::new(parsed.path())
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        ext
    } else {
        "mp3".to_string()
    }
}

fn cached_audio_path(url: &str, parsed: &reqwest::Url) -> PathBuf {
    download_cache_dir().join(cache_file_for_url(url, &audio_extension_from_url(parsed)))
}

fn read_cached_audio(path: &Path) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() as usize > MAX_BYTES {
        return None;
    }
    std::fs::read(path).ok()
}

fn save_cached_audio(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = download_cache_dir();
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建音效缓存目录失败: {error}"))?;
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, bytes).map_err(|error| format!("写入音效缓存失败: {error}"))?;
    std::fs::rename(&temp, path).map_err(|error| format!("保存音效缓存失败: {error}"))
}

/// 写入缓存索引：标记该 URL 已下载并标定本地存储地址
fn mark_downloaded(url: &str, path: &Path, size: u64) -> Result<(), String> {
    let mut entries = read_cache_index();
    let entry = SfxCacheEntry {
        url: url.to_string(),
        file: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default()
            .to_string(),
        path: path.to_string_lossy().to_string(),
        size,
        downloaded_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0),
    };
    if let Some(existing) = entries.iter_mut().find(|item| item.url == url) {
        *existing = entry;
    } else {
        entries.push(entry);
    }
    write_cache_index(&entries)
}

/// 查询已下载音效缓存列表（含已下载标记与本地存储地址）
#[tauri::command]
pub fn sfx_cache_list() -> Vec<SfxCacheEntry> {
    read_cache_index()
}

/// 拉取音效文件，返回 base64 字符串
#[tauri::command]
pub async fn audiobook_fetch_sfx(url: String) -> Result<String, String> {
    // 本地导入的音效：sfx-local://<file>，直接读数据目录，不经过网络
    if let Some(file) = url.strip_prefix(LOCAL_SCHEME) {
        return Ok(BASE64.encode(read_local_bytes(file)?));
    }

    let parsed = reqwest::Url::parse(&url).map_err(|error| format!("音效地址无效: {error}"))?;
    if parsed.scheme() != "https" {
        return Err("仅支持 https 音效地址".to_string());
    }
    let host = parsed.host_str().unwrap_or_default();
    if !ALLOWED_HOSTS.contains(&host) {
        return Err(format!("不支持的音效来源: {host}"));
    }

    // 已下载过的音效直接从本地缓存读取，不再重复请求网络
    let cache_path = cached_audio_path(&url, &parsed);
    if let Some(cached) = read_cached_audio(&cache_path) {
        return Ok(BASE64.encode(cached));
    }

    // 部分站点校验 Referer，按来源补上对应站内页
    let referer = if host.contains("freesound") {
        "https://freesound.org/"
    } else {
        "https://sounddino.com/zh/effects/"
    };

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| format!("创建请求客户端失败: {error}"))?;

    let response = client
        .get(parsed)
        .header("Referer", referer)
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|error| format!("音效下载失败: {error}"))?;

    if !response.status().is_success() {
        return Err(format!("音效下载失败：HTTP {}", response.status()));
    }
    if let Some(length) = response.content_length() {
        if length as usize > MAX_BYTES {
            return Err("音效文件过大".to_string());
        }
    }

    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("读取音效数据失败: {error}"))?;
    if bytes.len() > MAX_BYTES {
        return Err("音效文件过大".to_string());
    }
    if save_cached_audio(&cache_path, &bytes).is_ok() {
        let _ = mark_downloaded(&url, &cache_path, bytes.len() as u64);
    }
    Ok(BASE64.encode(bytes))
}

/// 分块导出会话：前端按小块经 IPC 传 base64，逐块写入同一文件句柄。
/// 避免把整段大 base64 字符串一次性通过 WebView 桥接传到 Java 堆
/// （Android 上 Java String 为 UTF-16，数百 MB 的 base64 会直接 OOM 崩溃）。
pub struct ExportSessions {
    next_id: AtomicU64,
    files: StdMutex<HashMap<u64, std::fs::File>>,
}

impl ExportSessions {
    pub fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            files: StdMutex::new(HashMap::new()),
        }
    }
}

/// 打开导出目标：桌面写普通文件路径（兼容 file:// URL）；
/// Android 保存对话框返回 content:// URI，经 plugin-fs 绕开 scope 走 SAF 打开。
fn open_export_file(app: &tauri::AppHandle, path: &str) -> Result<std::fs::File, String> {
    use std::str::FromStr;
    let candidate = path.strip_prefix('/').unwrap_or(path);
    if candidate.starts_with("content://") {
        use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};
        let file_path = FilePath::from_str(candidate)
            .map_err(|error| format!("导出路径无效: {error}"))?;
        let mut options = OpenOptions::new();
        options.read(false).write(true).truncate(true);
        return app
            .fs()
            .open(file_path, options)
            .map_err(|error| format!("打开文件保存位置失败: {error}"));
    }
    // 桌面端普通路径：先做路径校验，避免误写系统文件
    crate::paths::validate_user_file_path(path, "导出")?;
    let local = tauri_plugin_fs::FilePath::from_str(path)
        .map_err(|error| format!("导出路径无效: {error}"))?
        .into_path()
        .map_err(|error| format!("文件保存路径无效: {error}"))?;
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&local)
        .map_err(|error| format!("打开文件保存位置失败: {error}"))
}

/// 开启一个导出会话，返回会话 id
#[tauri::command]
pub async fn export_file_open(
    app: tauri::AppHandle,
    sessions: tauri::State<'_, Arc<ExportSessions>>,
    path: String,
) -> Result<u64, String> {
    let file = tokio::task::spawn_blocking(move || open_export_file(&app, &path))
        .await
        .map_err(|error| format!("打开导出文件任务失败: {error}"))??;
    let id = sessions.next_id.fetch_add(1, Ordering::Relaxed);
    sessions
        .files
        .lock()
        .map_err(|_| "导出会话状态异常".to_string())?
        .insert(id, file);
    Ok(id)
}

/// 向指定会话追加写入一块 base64 数据
#[tauri::command]
pub async fn export_file_write(
    sessions: tauri::State<'_, Arc<ExportSessions>>,
    id: u64,
    data_base64: String,
) -> Result<(), String> {
    let sessions = Arc::clone(&sessions);
    tokio::task::spawn_blocking(move || {
        let bytes = BASE64
            .decode(data_base64.as_bytes())
            .map_err(|error| format!("导出数据解码失败: {error}"))?;
        if bytes.is_empty() {
            return Err("导出数据为空，无法写入文件".to_string());
        }
        let result = match sessions.files.lock() {
            Ok(mut files) => match files.get_mut(&id) {
                Some(file) => std::io::Write::write_all(file, &bytes)
                    .map_err(|error| format!("写入文件失败: {error}")),
                None => Err("导出会话已失效".to_string()),
            },
            Err(_) => Err("导出会话状态异常".to_string()),
        };
        if result.is_err() {
            // 写入失败时及时释放句柄
            if let Ok(mut files) = sessions.files.lock() {
                files.remove(&id);
            }
        }
        result
    })
    .await
    .map_err(|error| format!("写入导出文件任务失败: {error}"))?
}

/// 结束导出会话并释放文件句柄
#[tauri::command]
pub async fn export_file_close(
    sessions: tauri::State<'_, Arc<ExportSessions>>,
    id: u64,
) -> Result<(), String> {
    let sessions = Arc::clone(&sessions);
    tokio::task::spawn_blocking(move || {
        let file = sessions
            .files
            .lock()
            .map_err(|_| "导出会话状态异常".to_string())?
            .remove(&id);
        match file {
            Some(mut file) => std::io::Write::flush(&mut file)
                .map_err(|error| format!("完成文件写入失败: {error}")),
            None => Err("导出会话已失效".to_string()),
        }
    })
    .await
    .map_err(|error| format!("关闭导出文件任务失败: {error}"))?
}

// ------------------------------------------------------------
// 本地音效库管理（按需获取，不随仓库分发）
// ------------------------------------------------------------

/// 读取本地音效库状态
pub fn library_status() -> SfxLibraryStatus {
    let index_path = library_dir().join("index.json");
    let updated_at = std::fs::metadata(&index_path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs());
    let entries: Vec<CategoryIndexEntry> = std::fs::read_to_string(&index_path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    SfxLibraryStatus {
        installed: !entries.is_empty(),
        categories: entries.len(),
        total: entries.iter().map(|entry| entry.count).sum(),
        updated_at,
    }
}

/// 校验音效库文件名，阻断路径穿越
fn valid_file_name(file: &str) -> bool {
    !file.is_empty()
        && file.len() <= 64
        && file.ends_with(".json")
        && file
            .chars()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-' || ch == '.')
}

/// 读取本地音效库中的单个 JSON 文件
pub fn read_library_file(file: &str) -> Result<String, String> {
    if !valid_file_name(file) {
        return Err("音效库文件名不合法".to_string());
    }
    std::fs::read_to_string(library_dir().join(file))
        .map_err(|_| "音效库尚未获取，请先获取音效库".to_string())
}

/// 清除本地音效库
pub fn clear_library() -> Result<(), String> {
    let dir = library_dir();
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|error| format!("清除音效库失败: {error}"))?;
    }
    Ok(())
}

fn emit_progress(sink: &dyn EventSink, payload: serde_json::Value) {
    sink.emit(LIBRARY_EVENT, payload);
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| format!("创建请求客户端失败: {error}"))
}

async fn fetch_text(client: &reqwest::Client, url: &str) -> Result<String, String> {
    let mut last_error = String::from("未知错误");
    for attempt in 1..=3u32 {
        let result = client
            .get(url)
            .header("Referer", format!("{ORIGIN}/zh/effects/"))
            .header("User-Agent", USER_AGENT)
            .send()
            .await;
        match result {
            Ok(response) => {
                if response.status().is_success() {
                    match response.text().await {
                        Ok(text) => return Ok(text),
                        Err(error) => last_error = format!("读取响应失败: {error}"),
                    }
                } else {
                    last_error = format!("HTTP {}", response.status());
                }
            }
            Err(error) => last_error = format!("{error}"),
        }
        tokio::time::sleep(Duration::from_millis(500 * u64::from(attempt))).await;
    }
    Err(last_error)
}

fn decode_entities(text: &str) -> String {
    text.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
}

fn strip_tags(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut in_tag = false;
    for ch in text.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => output.push(ch),
            _ => {}
        }
    }
    output.trim().to_string()
}

fn extract_attr(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let start = tag.find(&needle)? + needle.len();
    let rest = &tag[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn extract_div_text(html: &str, class_name: &str) -> Option<String> {
    let needle = format!("class=\"{class_name}\">");
    let start = html.find(&needle)? + needle.len();
    let rest = &html[start..];
    let end = rest.find("</div>")?;
    Some(decode_entities(&strip_tags(&rest[..end])))
}

fn extract_number_after(html: &str, marker: &str) -> u64 {
    let Some(pos) = html.find(marker) else {
        return 0;
    };
    let rest = &html[pos + marker.len()..];
    let Some(gt) = rest.find('>') else {
        return 0;
    };
    rest[gt + 1..]
        .trim_start()
        .chars()
        .take_while(|ch| ch.is_ascii_digit())
        .collect::<String>()
        .parse::<u64>()
        .unwrap_or(0)
}

/// 从列表 HTML 中提取音效条目
fn parse_items(html: &str) -> Vec<SfxItem> {
    let mut items = Vec::new();
    for segment in html.split("</li>") {
        let Some(li_pos) = segment.rfind("<li") else {
            continue;
        };
        let tag = &segment[li_pos..];
        let Some(id) = extract_attr(tag, "data-id") else {
            continue;
        };
        let Some(track) = extract_attr(tag, "data-track") else {
            continue;
        };
        let Some(name) = extract_div_text(tag, "name") else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let duration = extract_attr(tag, "data-duration")
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0);
        let bitrate = extract_number_after(tag, "trackMeta__bitrate");
        let downloads = extract_number_after(tag, "trackMeta__downloads");
        items.push((id, name, format!("{ORIGIN}{track}"), duration, bitrate, downloads));
    }
    items
}

fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, content).map_err(|error| format!("写入音效库失败: {error}"))?;
    std::fs::rename(&temp, path).map_err(|error| format!("保存音效库失败: {error}"))?;
    Ok(())
}

/// 抓取单个分类的全部分页
async fn crawl_category(
    client: &reqwest::Client,
    sink: &dyn EventSink,
    slug: &str,
    name: &str,
    index: usize,
    total_categories: usize,
    completed_items: usize,
) -> Result<Vec<SfxItem>, String> {
    let meta_html = fetch_text(client, &format!("{ORIGIN}/zh/effects/{slug}/")).await?;
    let category_id = extract_attr(&meta_html, "data-v3-category")
        .ok_or_else(|| format!("{slug} 未找到 category id"))?;
    let tag = extract_attr(&meta_html, "data-v3-tag").unwrap_or_else(|| slug.to_string());

    let mut by_id: BTreeMap<String, SfxItem> = BTreeMap::new();
    let mut page = 1usize;
    while page <= MAX_PAGES {
        let mut url = reqwest::Url::parse(&format!("{ORIGIN}/index.php"))
            .map_err(|error| format!("分页地址无效: {error}"))?;
        url.query_pairs_mut()
            .append_pair("r", "categoryV3/categoryTracksAjax")
            .append_pair("category_id", &category_id)
            .append_pair("tag", &tag)
            .append_pair("lang", "zh")
            .append_pair("sort", "popular")
            .append_pair("page", &page.to_string())
            .append_pair("limit", &PAGE_LIMIT.to_string());
        let text = fetch_text(client, url.as_str())
            .await
            .map_err(|error| format!("第 {page} 页请求失败: {error}"))?;
        let value: serde_json::Value = serde_json::from_str(&text)
            .map_err(|error| format!("第 {page} 页解析失败: {error}"))?;
        if let Some(html) = value.get("html").and_then(|item| item.as_str()) {
            for item in parse_items(html) {
                by_id.insert(item.0.clone(), item);
            }
        }
        let has_more = value
            .get("hasMore")
            .and_then(|item| item.as_bool())
            .unwrap_or(false);
        if !has_more {
            break;
        }
        let next = value
            .get("nextPage")
            .and_then(|item| item.as_u64())
            .map(|value| value as usize)
            .unwrap_or(page + 1);
        if next <= page {
            break;
        }
        page = next;
        if page % 10 == 0 {
            emit_progress(
                sink,
                serde_json::json!({
                    "phase": "page",
                    "index": index,
                    "total": total_categories,
                    "name": name,
                    "page": page,
                    "count": by_id.len(),
                    "totalItems": completed_items + by_id.len(),
                }),
            );
        }
    }
    Ok(by_id.into_values().collect())
}

/// 抓取全部分类并保存到本地音效库，已存在的分类可跳过（force 为 true 时重新抓取）
pub async fn sync_library(sink: &dyn EventSink, force: bool) -> Result<SfxLibraryStatus, String> {
    if SYNCING.swap(true, Ordering::SeqCst) {
        return Err("音效库正在获取中，请稍候".to_string());
    }
    let _guard = SyncGuard;

    let dir = library_dir();
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建音效库目录失败: {error}"))?;
    let client = build_client()?;
    let total_categories = CATEGORIES.len();
    let mut entries: Vec<CategoryIndexEntry> = Vec::new();
    let mut total_items = 0usize;
    let mut failures: Vec<String> = Vec::new();

    emit_progress(
        sink,
        serde_json::json!({
            "phase": "start",
            "index": 0,
            "total": total_categories,
            "name": "",
            "totalItems": 0,
        }),
    );

    for (position, (slug, name)) in CATEGORIES.iter().enumerate() {
        let file = format!("{slug}.json");
        let path = dir.join(&file);
        // 增量获取：已存在的分类直接复用，失败分类下次点击可补抓
        if !force {
            if let Ok(text) = std::fs::read_to_string(&path) {
                if let Ok(data) = serde_json::from_str::<CategoryFile>(&text) {
                    let count = data.items.len();
                    if count > 0 {
                        entries.push(CategoryIndexEntry {
                            id: (*slug).to_string(),
                            name: (*name).to_string(),
                            file,
                            count,
                        });
                        total_items += count;
                        emit_progress(
                            sink,
                            serde_json::json!({
                                "phase": "skip",
                                "index": position + 1,
                                "total": total_categories,
                                "name": name,
                                "count": count,
                                "totalItems": total_items,
                            }),
                        );
                        continue;
                    }
                }
            }
        }

        emit_progress(
            sink,
            serde_json::json!({
                "phase": "category-start",
                "index": position + 1,
                "total": total_categories,
                "name": name,
                "count": 0,
                "totalItems": total_items,
            }),
        );

        match crawl_category(
            &client,
            sink,
            slug,
            name,
            position + 1,
            total_categories,
            total_items,
        )
        .await
        {
            Ok(items) => {
                if items.is_empty() {
                    failures.push(format!("{name}（未获取到音效）"));
                    continue;
                }
                let count = items.len();
                let content = serde_json::to_string(&serde_json::json!({ "items": items }))
                    .map_err(|error| format!("序列化音效列表失败: {error}"))?;
                write_atomic(&path, &content)?;
                entries.push(CategoryIndexEntry {
                    id: (*slug).to_string(),
                    name: (*name).to_string(),
                    file,
                    count,
                });
                total_items += count;
                emit_progress(
                    sink,
                    serde_json::json!({
                        "phase": "category",
                        "index": position + 1,
                        "total": total_categories,
                        "name": name,
                        "count": count,
                        "totalItems": total_items,
                    }),
                );
            }
            Err(error) => {
                failures.push(format!("{name}（{error}）"));
                emit_progress(
                    sink,
                    serde_json::json!({
                        "phase": "error",
                        "index": position + 1,
                        "total": total_categories,
                        "name": name,
                        "message": error,
                        "totalItems": total_items,
                    }),
                );
            }
        }
    }

    if entries.is_empty() {
        return Err(format!("音效库获取失败：{}", failures.join("；")));
    }

    let index_content = serde_json::to_string(&entries)
        .map_err(|error| format!("序列化音效索引失败: {error}"))?;
    write_atomic(&dir.join("index.json"), &index_content)?;

    let mut status = library_status();
    status.total = total_items;
    emit_progress(
        sink,
        serde_json::json!({
            "phase": "done",
            "index": total_categories,
            "total": total_categories,
            "name": "",
            "totalItems": total_items,
            "failures": failures,
        }),
    );
    Ok(status)
}

/// 查询本地音效库状态
#[tauri::command]
pub fn sfx_library_status() -> SfxLibraryStatus {
    library_status()
}

/// 读取本地音效库 JSON 文件
#[tauri::command]
pub fn sfx_library_read(file: String) -> Result<String, String> {
    read_library_file(&file)
}

/// 抓取并保存本地音效库
#[tauri::command]
pub async fn sfx_library_sync(
    app: tauri::AppHandle,
    force: Option<bool>,
) -> Result<SfxLibraryStatus, String> {
    let sink = crate::events::TauriSink::new(app);
    sync_library(&sink, force.unwrap_or(false)).await
}

/// 清除本地音效库
#[tauri::command]
pub fn sfx_library_clear() -> Result<(), String> {
    clear_library()
}

// ------------------------------------------------------------
// 多来源音效：Freesound 官方 API、外部站点搜索页、本地音频导入
// ------------------------------------------------------------

/// 本地导入音效的目录
pub fn local_dir() -> PathBuf {
    crate::paths::data_dir().join("sfx-local")
}

/// 允许导入的音频扩展名
const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus", "webm"];

/// 单条本地导入音效
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSfxItem {
    pub id: String,
    pub name: String,
    pub file: String,
    pub size: u64,
}

/// 官方 API 检索到的音效（Freesound）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSfxItem {
    pub id: String,
    pub name: String,
    pub url: String,
    pub duration: u64,
    pub bitrate: u64,
    pub downloads: u64,
    pub source: String,
    pub license: String,
    pub author: String,
    pub page_url: String,
}

fn local_index_path() -> PathBuf {
    local_dir().join("index.json")
}

fn read_local_index() -> Vec<LocalSfxItem> {
    std::fs::read_to_string(local_index_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_local_index(items: &[LocalSfxItem]) -> Result<(), String> {
    let dir = local_dir();
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建本地音效目录失败: {error}"))?;
    let content = serde_json::to_string(items)
        .map_err(|error| format!("序列化本地音效索引失败: {error}"))?;
    write_atomic(&local_index_path(), &content)
}

/// 校验本地音效文件名，阻断路径穿越
fn valid_audio_file(file: &str) -> bool {
    !file.is_empty()
        && file.len() <= 96
        && !file.starts_with('.')
        && file
            .chars()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-' || ch == '.' || ch == '_')
}

fn read_local_bytes(file: &str) -> Result<Vec<u8>, String> {
    if !valid_audio_file(file) {
        return Err("本地音效文件名不合法".to_string());
    }
    let path = local_dir().join(file);
    let meta = std::fs::metadata(&path)
        .map_err(|_| "本地音效不存在，可能已被删除，请重新导入".to_string())?;
    if meta.len() as usize > MAX_BYTES {
        return Err("音效文件过大".to_string());
    }
    std::fs::read(&path).map_err(|error| format!("读取本地音效失败: {error}"))
}

/// 导入本地音频文件：复制到数据目录并记录索引
#[tauri::command]
pub fn sfx_local_import(paths: Vec<String>) -> Result<Vec<LocalSfxItem>, String> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let dir = local_dir();
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建本地音效目录失败: {error}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);

    let mut items = read_local_index();
    let mut imported = Vec::new();
    for (position, raw) in paths.iter().enumerate() {
        let source = Path::new(raw);
        let extension = source
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        if !AUDIO_EXTENSIONS.contains(&extension.as_str()) {
            return Err(format!(
                "不支持的音频格式：{raw}（支持 mp3 / wav / ogg / m4a / aac / flac）"
            ));
        }
        let size = std::fs::metadata(source)
            .map_err(|error| format!("读取音频文件失败: {error}"))?
            .len();
        if size as usize > MAX_BYTES {
            return Err("单个音效不能超过 20 MB".to_string());
        }
        let name = source
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or("本地音效")
            .to_string();
        let stem = format!("local-{stamp}-{position}");
        let file = format!("{stem}.{extension}");
        std::fs::copy(source, dir.join(&file)).map_err(|error| format!("导入音效失败: {error}"))?;
        let item = LocalSfxItem {
            id: stem,
            name,
            file,
            size,
        };
        items.push(item.clone());
        imported.push(item);
    }
    write_local_index(&items)?;
    Ok(imported)
}

/// 列出已导入的本地音效（自动剔除已丢失的文件）
#[tauri::command]
pub fn sfx_local_list() -> Vec<LocalSfxItem> {
    let dir = local_dir();
    let mut items = read_local_index();
    let before = items.len();
    items.retain(|item| dir.join(&item.file).exists());
    if items.len() != before {
        let _ = write_local_index(&items);
    }
    items
}

/// 删除已导入的本地音效
#[tauri::command]
pub fn sfx_local_remove(file: String) -> Result<(), String> {
    if !valid_audio_file(&file) {
        return Err("本地音效文件名不合法".to_string());
    }
    let path = local_dir().join(&file);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|error| format!("删除本地音效失败: {error}"))?;
    }
    let items: Vec<LocalSfxItem> = read_local_index()
        .into_iter()
        .filter(|item| item.file != file)
        .collect();
    write_local_index(&items)
}

/// Freesound 许可协议缩写
fn freesound_license(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("commons 0") || lower.contains("zero") || lower.contains("public domain") {
        "CC0".to_string()
    } else if lower.contains("noncommercial") {
        "CC-BY-NC".to_string()
    } else if lower.contains("attribution") {
        "CC-BY".to_string()
    } else {
        "以原站为准".to_string()
    }
}

/// 把 Freesound 单条结果转成统一音效结构
fn map_freesound_item(raw: &serde_json::Value) -> Option<RemoteSfxItem> {
    let id = raw.get("id")?.as_u64()?;
    let previews = raw.get("previews")?;
    // 官方 API 不支持直接下载原文件（需 OAuth），用高清预览 MP3 作试听与铺底
    let url = ["preview-hq-mp3", "preview-lq-mp3", "preview-hq-ogg"]
        .iter()
        .find_map(|key| previews.get(*key).and_then(|value| value.as_str()))?;
    let name = raw
        .get("name")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    Some(RemoteSfxItem {
        id: format!("freesound:{id}"),
        name: if name.is_empty() {
            format!("Freesound #{id}")
        } else {
            name
        },
        url: url.to_string(),
        duration: raw
            .get("duration")
            .and_then(|value| value.as_f64())
            .unwrap_or(0.0)
            .round() as u64,
        bitrate: 0,
        downloads: raw
            .get("download")
            .and_then(|value| value.as_u64())
            .unwrap_or(0),
        source: "freesound".to_string(),
        license: freesound_license(
            raw.get("license").and_then(|value| value.as_str()).unwrap_or(""),
        ),
        author: raw
            .get("username")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string(),
        page_url: format!("https://freesound.org/s/{id}/"),
    })
}

async fn freesound_search(
    token: &str,
    query: &str,
    page: u32,
) -> Result<Vec<RemoteSfxItem>, String> {
    let token = token.trim();
    if token.is_empty() {
        return Err("请先填写 Freesound API Key".to_string());
    }
    let client = build_client()?;
    let mut url = reqwest::Url::parse("https://freesound.org/apiv2/search/text/")
        .map_err(|error| format!("Freesound 地址无效: {error}"))?;
    url.query_pairs_mut()
        .append_pair("query", query)
        .append_pair("fields", "id,name,previews,duration,license,username,download")
        .append_pair("page_size", "30")
        .append_pair("page", &page.max(1).to_string())
        .append_pair("sort", "score")
        .append_pair("token", token);
    let response = client
        .get(url)
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|error| format!("Freesound 搜索失败: {error}"))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(match status.as_u16() {
            401 => "Freesound API Key 无效，请到 freesound.org/apiv2/apply 重新申请".to_string(),
            429 => "Freesound 请求过于频繁，请稍后再试".to_string(),
            _ => format!("Freesound 搜索失败：HTTP {status}"),
        });
    }
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| format!("Freesound 响应解析失败: {error}"))?;
    let results = value
        .get("results")
        .and_then(|items| items.as_array())
        .cloned()
        .unwrap_or_default();
    Ok(results.iter().filter_map(map_freesound_item).collect())
}

/// 检索在线音效来源（目前仅 Freesound 支持站内检索）
#[tauri::command]
pub async fn sfx_remote_search(
    source: String,
    query: String,
    token: Option<String>,
    page: Option<u32>,
) -> Result<Vec<RemoteSfxItem>, String> {
    let keyword = query.trim();
    if keyword.is_empty() {
        return Err("请输入搜索关键词".to_string());
    }
    match source.as_str() {
        "freesound" => {
            freesound_search(token.as_deref().unwrap_or(""), keyword, page.unwrap_or(1)).await
        }
        other => Err(format!("{other} 不支持站内检索，请到站点中搜索")),
    }
}

/// 用系统浏览器打开外部音效站点的搜索页
#[tauri::command]
pub fn sfx_open_source_page(url: String) -> Result<(), String> {
    let parsed = reqwest::Url::parse(&url).map_err(|error| format!("地址无效: {error}"))?;
    if parsed.scheme() != "https" {
        return Err("仅支持 https 地址".to_string());
    }
    let host = parsed.host_str().unwrap_or_default();
    if !EXTERNAL_HOSTS.contains(&host) {
        return Err(format!("不支持打开该站点: {host}"));
    }
    let target = parsed.as_str().to_string();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&target).spawn();
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("cmd")
        .args(["/C", "start", "", &target])
        .spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&target).spawn();
    result
        .map(|_| ())
        .map_err(|error| format!("打开浏览器失败: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_items_extracts_sound_entries() {
        let html = r#"
<li class="track" data-id="23791" data-duration="31" data-track="/mp3/24/telephone.mp3">
  <div class="name">电话、电子<em>呼叫器</em></div>
  <span class="trackMeta__bitrate">192 kb/s</span>
  <span class="trackMeta__downloads">95</span>
</li>
<li class="track" data-id="43102" data-duration="2" data-track="/mp3/44/what.mp3">
  <div class="name">你觉得我现在该怎么办</div>
  <span class="trackMeta__bitrate">64 kb/s</span>
  <span class="trackMeta__downloads">3</span>
</li>"#;
        let items = parse_items(html);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].0, "23791");
        assert_eq!(items[0].1, "电话、电子呼叫器");
        assert_eq!(items[0].2, "https://sounddino.com/mp3/24/telephone.mp3");
        assert_eq!(items[0].3, 31);
        assert_eq!(items[0].4, 192);
        assert_eq!(items[0].5, 95);
    }

    #[test]
    fn file_name_validation_blocks_traversal() {
        assert!(valid_file_name("index.json"));
        assert!(valid_file_name("wild-birds.json"));
        assert!(!valid_file_name("../secret.json"));
        assert!(!valid_file_name("Index.JSON"));
        assert!(!valid_file_name("a/b.json"));
    }

    #[test]
    fn freesound_item_maps_to_unified_sound() {
        let raw = serde_json::json!({
            "id": 123,
            "name": " rain loop ",
            "duration": 12.6,
            "license": "Creative Commons 0",
            "username": "alice",
            "download": 42,
            "previews": { "preview-hq-mp3": "https://cdn.freesound.org/previews/0/123-hq.mp3" }
        });
        let item = map_freesound_item(&raw).expect("应能解析 Freesound 结果");
        assert_eq!(item.id, "freesound:123");
        assert_eq!(item.name, "rain loop");
        assert_eq!(item.url, "https://cdn.freesound.org/previews/0/123-hq.mp3");
        assert_eq!(item.duration, 13);
        assert_eq!(item.license, "CC0");
        assert_eq!(item.author, "alice");
        assert_eq!(item.downloads, 42);
        assert_eq!(item.page_url, "https://freesound.org/s/123/");
    }

    #[test]
    fn freesound_license_maps_to_short_codes() {
        assert_eq!(freesound_license("Creative Commons 0"), "CC0");
        assert_eq!(freesound_license("Attribution"), "CC-BY");
        assert_eq!(freesound_license("Attribution NonCommercial"), "CC-BY-NC");
    }

    #[test]
    fn audio_file_name_validation_blocks_traversal() {
        assert!(valid_audio_file("local-1-0.mp3"));
        assert!(valid_audio_file("my_sound_01.wav"));
        assert!(!valid_audio_file("../escape.mp3"));
        assert!(!valid_audio_file(".hidden.mp3"));
        assert!(!valid_audio_file(""));
    }
}

