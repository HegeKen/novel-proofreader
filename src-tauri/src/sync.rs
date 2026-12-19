// ============================================================
// 多端同步：同一局域网内为一本小说提供 / 拉取角色、音色参考音频、
// 配音编排音频与角色扮演聊天记录（母本单向提供，从端整体覆盖）
//
// 传输方式：母本在本机临时开启极简 HTTP 服务（带配对码），
// 从端用 Rust 侧 reqwest 直连下载，全程只在内网进行。
// ============================================================
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Seek, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Emitter;
use tempfile::NamedTempFile;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// 同步包格式标识与版本（与前端 localSync.ts 保持一致）
const SYNC_FORMAT: &str = "novel-proofreader-sync";
const SYNC_VERSION: u64 = 1;
const MANIFEST_NAME: &str = "manifest.json";
/// 清单体积上限：仅包含元数据与资产索引，正常远小于该值
const MAX_MANIFEST_BYTES: u64 = 64 * 1024 * 1024;
/// 单个资产体积上限，避免异常数据写满磁盘
const MAX_ASSET_BYTES: u64 = 512 * 1024 * 1024;
const PULL_PROGRESS_EVENT: &str = "sync:pull-progress";

/// 母本服务会话（进程内单例，同一时间只允许一个）
#[derive(Default)]
struct HostSession {
    stop: Option<Arc<AtomicBool>>,
    token: String,
    port: u16,
}

static HOST: Mutex<Option<HostSession>> = Mutex::new(None);

/// 母本暂存目录（前端通过 fs 插件写入音频，Rust 负责打包与下发）
fn out_dir() -> PathBuf {
    crate::paths::data_dir().join("sync-out")
}

/// 从端收件目录（拉取到的文件先落在这里，再由前端读取写入 IndexedDB / 音色目录）
fn in_dir() -> PathBuf {
    crate::paths::data_dir().join("sync-in")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    port: u16,
    token: String,
    /// 本机可用的局域网地址（供另一端输入）
    addresses: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageInfo {
    files: usize,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedReference {
    character_id: String,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledReference {
    character_id: String,
    path: String,
}

/// 资产相对路径只允许 `ref/<文件名>` 与 `audio/<文件名>` 两级
fn validate_asset_name(name: &str) -> Result<(), String> {
    let mut parts = name.split('/');
    let Some(directory) = parts.next() else {
        return Err("资产路径为空".to_string());
    };
    let Some(file) = parts.next() else {
        return Err(format!("资产路径缺少文件名: {name}"));
    };
    if parts.next().is_some() {
        return Err(format!("资产路径层级过深: {name}"));
    }
    if directory != "ref" && directory != "audio" {
        return Err(format!("资产路径不在允许目录内: {name}"));
    }
    if file.is_empty() || file.len() > 96 || file.starts_with('.') || file.contains("..") {
        return Err(format!("资产文件名不合法: {name}"));
    }
    if !file
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
    {
        return Err(format!("资产文件名包含非法字符: {name}"));
    }
    Ok(())
}

/// 小说 / 角色 ID 作为目录名使用，需拒绝路径分隔符等危险字符
fn validate_id_component(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 64 || value.starts_with('.') || value.contains("..") {
        return Err(format!("{label}不合法"));
    }
    if !value
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
    {
        return Err(format!("{label}包含非法字符"));
    }
    Ok(())
}

fn validate_host(host: &str) -> Result<(), String> {
    if host.is_empty() || host.len() > 64 {
        return Err("地址不合法".to_string());
    }
    if !host
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-'))
    {
        return Err("地址只能填写 IP 或主机名".to_string());
    }
    Ok(())
}

fn validate_token(token: &str) -> Result<(), String> {
    if token.is_empty() || token.len() > 12 || !token.chars().all(|ch| ch.is_ascii_digit()) {
        return Err("配对码应为母本显示的 6 位数字".to_string());
    }
    Ok(())
}

/// 用系统随机种子的哈希生成本次会话的 6 位配对码
fn generate_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0),
    );
    format!("{:06}", hasher.finish() % 1_000_000)
}

/// 枚举本机网卡 IPv4 地址（过滤回环 / 链路本地 / 未启用接口）
/// Windows 无 getifaddrs，返回空由 local_addresses 的 UDP 默认路由兜底
#[cfg(not(unix))]
fn interface_ipv4_addresses() -> Vec<(String, std::net::Ipv4Addr)> {
    Vec::new()
}

#[cfg(unix)]
fn interface_ipv4_addresses() -> Vec<(String, std::net::Ipv4Addr)> {
    let mut list = Vec::new();
    unsafe {
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ifap) != 0 {
            return list;
        }
        let mut cursor = ifap;
        while !cursor.is_null() {
            let ifa = &*cursor;
            cursor = ifa.ifa_next;
            if ifa.ifa_addr.is_null() {
                continue;
            }
            if (*ifa.ifa_addr).sa_family as i32 != libc::AF_INET {
                continue;
            }
            let flags = ifa.ifa_flags as u32;
            if flags & (libc::IFF_UP as u32) == 0 || flags & (libc::IFF_LOOPBACK as u32) != 0 {
                continue;
            }
            let sin = &*(ifa.ifa_addr as *const libc::sockaddr_in);
            // s_addr 为网络字节序（大端），先转为主机字节序再构造 IPv4 地址
            let ip = std::net::Ipv4Addr::from_bits(u32::from_be(sin.sin_addr.s_addr));
            if ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() || ip.is_multicast()
            {
                continue;
            }
            let name = if ifa.ifa_name.is_null() {
                String::new()
            } else {
                std::ffi::CStr::from_ptr(ifa.ifa_name)
                    .to_string_lossy()
                    .into_owned()
            };
            list.push((name, ip));
        }
        libc::freeifaddrs(ifap);
    }
    list
}

/// 网卡优先级：真实局域网（Wi-Fi / 有线）优先，虚拟网卡与蜂窝网卡靠后
fn interface_priority(name: &str, ip: &std::net::Ipv4Addr) -> u8 {
    let lower = name.to_ascii_lowercase();
    const VIRTUAL_PREFIXES: [&str; 14] = [
        "utun", "tun", "tap", "ppp", "wg", "zt", "tailscale", "docker", "br-", "veth",
        "virbr", "vmnet", "vboxnet", "bridge",
    ];
    if VIRTUAL_PREFIXES.iter().any(|prefix| lower.starts_with(prefix)) {
        return 20;
    }
    if lower.starts_with("rmnet") || lower.starts_with("ccmni") || lower.starts_with("pdp") {
        return 15;
    }
    if ip.is_private() {
        match ip.octets()[0] {
            192 => 0,
            10 => 1,
            _ => 2,
        }
    } else {
        10
    }
}

/// 收集本机可用的局域网地址：优先枚举全部网卡，失败时退回 UDP 默认路由推断
fn local_addresses() -> Vec<String> {
    let mut candidates = interface_ipv4_addresses();
    candidates.sort_by_key(|(name, ip)| interface_priority(name, ip));
    let mut addresses = Vec::new();
    for (_, ip) in candidates {
        let text = ip.to_string();
        if !addresses.contains(&text) {
            addresses.push(text);
        }
    }
    if addresses.is_empty() {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect("8.8.8.8:80").is_ok() {
                if let Ok(addr) = socket.local_addr() {
                    let ip = addr.ip();
                    if !ip.is_loopback() {
                        addresses.push(ip.to_string());
                    }
                }
            }
        }
    }
    addresses
}

/// 根据底层错误链给出针对性的连接排查建议
fn pull_connect_hint(chain: &str) -> &'static str {
    let lower = chain.to_ascii_lowercase();
    if lower.contains("no route to host")
        || lower.contains("network is unreachable")
        || lower.contains("os error 65")
        || lower.contains("os error 51")
        || lower.contains("os error 101")
    {
        "无法到达母本设备：请确认两端连接同一 Wi-Fi（勿用访客网络或移动数据），关闭两端的 VPN/代理；母本需允许传入连接（macOS：系统设置 → 网络 → 防火墙允许本应用；Android：允许本应用使用本地网络），并从母本尝试其他备用地址"
    } else if lower.contains("connection refused")
        || lower.contains("os error 61")
        || lower.contains("os error 111")
    {
        "母本拒绝连接：同步服务可能已停止或地址已变化，请在母本重新开启同步服务并复制最新地址"
    } else if lower.contains("timed out") || lower.contains("timeout") {
        "连接母本超时：可能被防火墙或路由器 AP 隔离拦截，请确认两端在同一局域网并检查防火墙设置"
    } else {
        "请确认地址与两台设备在同一局域网"
    }
}

fn staged_summary(dir: &Path) -> Result<StageInfo, String> {
    let mut files = 0usize;
    let mut bytes = 0u64;
    let entries =
        fs::read_dir(dir).map_err(|e| format!("读取暂存目录失败 {}: {e}", dir.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        if metadata.is_file() {
            files += 1;
            bytes += metadata.len();
        } else if metadata.is_dir() {
            if let Ok(sub_entries) = fs::read_dir(&path) {
                for sub in sub_entries.flatten() {
                    if let Ok(sub_metadata) = sub.metadata() {
                        if sub_metadata.is_file() {
                            files += 1;
                            bytes += sub_metadata.len();
                        }
                    }
                }
            }
        }
    }
    Ok(StageInfo { files, bytes })
}

/// 停止当前母本服务（如有），供重新暂存与显式停止复用
fn stop_host_inner() -> Result<(), String> {
    let mut guard = HOST.lock().map_err(|_| "同步服务状态异常".to_string())?;
    let Some(session) = guard.take() else {
        return Ok(());
    };
    if let Some(stop) = session.stop {
        stop.store(true, Ordering::Relaxed);
        // 主动连接一次唤醒阻塞在 accept 上的线程
        let _ = TcpStream::connect(("127.0.0.1", session.port));
    }
    Ok(())
}

/// 清空暂存目录并重建子目录，返回目录路径供前端提示
#[tauri::command]
pub fn sync_stage_begin() -> Result<String, String> {
    stop_host_inner()?;
    let dir = out_dir();
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("清理暂存目录失败: {e}"))?;
    }
    for sub in ["ref", "audio"] {
        fs::create_dir_all(dir.join(sub)).map_err(|e| format!("创建暂存目录失败: {e}"))?;
    }
    Ok(dir.to_string_lossy().to_string())
}

/// 清空暂存目录（停止提供数据后释放占用空间）
#[tauri::command]
pub fn sync_stage_clear() -> Result<(), String> {
    stop_host_inner()?;
    let dir = out_dir();
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("清理暂存目录失败: {e}"))?;
    }
    Ok(())
}

/// 把该小说的 Base TTS 参考音频复制进暂存目录，供另一端拉取
#[tauri::command]
pub fn sync_stage_reference_audio(novel_id: String) -> Result<Vec<StagedReference>, String> {
    validate_id_component(&novel_id, "小说 ID")?;
    let source = crate::paths::tts_dir().join("characters").join(&novel_id);
    let target = out_dir().join("ref");
    fs::create_dir_all(&target).map_err(|e| format!("创建参考音频暂存目录失败: {e}"))?;
    if !source.is_dir() {
        return Ok(Vec::new());
    }

    let mut staged = Vec::new();
    let entries =
        fs::read_dir(&source).map_err(|e| format!("读取参考音频目录失败 {}: {e}", source.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.extension().and_then(|ext| ext.to_str()) != Some("wav") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };
        if validate_id_component(stem, "角色 ID").is_err() {
            continue;
        }
        let destination = target.join(format!("{stem}.wav"));
        let size = fs::copy(&path, &destination)
            .map_err(|e| format!("复制参考音频失败 {}: {e}", path.display()))?;
        staged.push(StagedReference {
            character_id: stem.to_string(),
            size,
        });
    }
    Ok(staged)
}

/// 校验并写入同步清单（前端已把音频资产写入暂存目录）
#[tauri::command]
pub fn sync_stage_manifest(manifest: String) -> Result<StageInfo, String> {
    if manifest.len() as u64 > MAX_MANIFEST_BYTES {
        return Err("同步清单过大，无法处理".to_string());
    }
    let value: Value =
        serde_json::from_str(&manifest).map_err(|e| format!("同步清单不是有效 JSON: {e}"))?;
    let object = value
        .as_object()
        .ok_or_else(|| "同步清单格式不正确".to_string())?;
    if object.get("format").and_then(Value::as_str) != Some(SYNC_FORMAT) {
        return Err("同步清单格式标识不正确".to_string());
    }
    if object.get("version").and_then(Value::as_u64) != Some(SYNC_VERSION) {
        return Err("暂不支持该同步清单版本".to_string());
    }
    parse_manifest_assets(&value)?;

    let dir = out_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("创建暂存目录失败: {e}"))?;
    fs::write(dir.join(MANIFEST_NAME), manifest.as_bytes())
        .map_err(|e| format!("写入同步清单失败: {e}"))?;
    staged_summary(&dir)
}

fn parse_manifest_assets(value: &Value) -> Result<Vec<(String, u64)>, String> {
    let assets = value
        .get("assets")
        .and_then(Value::as_array)
        .ok_or_else(|| "同步清单缺少资产列表".to_string())?;
    let mut parsed = Vec::with_capacity(assets.len());
    let mut seen = HashSet::with_capacity(assets.len());
    for asset in assets {
        let name = asset
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| "同步清单资产缺少名称".to_string())?;
        validate_asset_name(name)?;
        if !seen.insert(name.to_string()) {
            return Err(format!("同步清单包含重复资产: {name}"));
        }
        let size = asset.get("size").and_then(Value::as_u64).unwrap_or(0);
        if size > MAX_ASSET_BYTES {
            return Err(format!("资产 {name} 超过 512MB，无法同步"));
        }
        parsed.push((name.to_string(), size));
    }
    Ok(parsed)
}

fn sync_zip_options(large_file: bool) -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .large_file(large_file)
}

/// 读取并校验暂存清单，返回（清单文本、资产索引）
fn load_stage_manifest(dir: &Path) -> Result<(String, Vec<(String, u64)>), String> {
    let manifest = fs::read_to_string(dir.join(MANIFEST_NAME))
        .map_err(|e| format!("读取同步清单失败，请重新暂存数据: {e}"))?;
    if manifest.len() as u64 > MAX_MANIFEST_BYTES {
        return Err("同步清单过大，无法处理".to_string());
    }
    let value: Value =
        serde_json::from_str(&manifest).map_err(|e| format!("同步清单不是有效 JSON: {e}"))?;
    let object = value
        .as_object()
        .ok_or_else(|| "同步清单格式不正确".to_string())?;
    if object.get("format").and_then(Value::as_str) != Some(SYNC_FORMAT) {
        return Err("同步清单格式标识不正确".to_string());
    }
    if object.get("version").and_then(Value::as_u64) != Some(SYNC_VERSION) {
        return Err("暂不支持该同步清单版本".to_string());
    }
    let assets = parse_manifest_assets(&value)?;
    Ok((manifest, assets))
}

/// 把暂存目录中的清单与资产写入 ZIP 流（Stored，避免重复压缩音频）
fn write_sync_zip<W: Write>(writer: W, dir: &Path) -> Result<(), String> {
    let (manifest, assets) = load_stage_manifest(dir)?;
    let mut zip = ZipWriter::new_stream(writer);
    zip.start_file(MANIFEST_NAME, sync_zip_options(false))
        .map_err(|e| format!("创建 ZIP 清单条目失败: {e}"))?;
    zip.write_all(manifest.as_bytes())
        .map_err(|e| format!("写入 ZIP 清单失败: {e}"))?;
    for (name, _) in &assets {
        let path = dir.join(name);
        let metadata = fs::symlink_metadata(&path)
            .map_err(|e| format!("暂存资产缺失 {name}: {e}"))?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(format!("暂存资产不合法: {name}"));
        }
        zip.start_file(name.as_str(), sync_zip_options(metadata.len() >= u32::MAX as u64))
            .map_err(|e| format!("创建 ZIP 条目 {name} 失败: {e}"))?;
        let mut file = File::open(&path).map_err(|e| format!("打开暂存资产失败 {name}: {e}"))?;
        io::copy(&mut file, &mut zip).map_err(|e| format!("写入 ZIP 条目 {name} 失败: {e}"))?;
    }
    zip.finish().map_err(|e| format!("完成 ZIP 导出失败: {e}"))?;
    Ok(())
}

fn export_zip_to_path(output: &Path, dir: &Path) -> Result<(), String> {
    let parent = output
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| "导出路径无效".to_string())?;
    let mut temp =
        NamedTempFile::new_in(parent).map_err(|e| format!("创建临时导出文件失败: {e}"))?;
    write_sync_zip(temp.as_file_mut(), dir)?;
    temp.as_file_mut()
        .sync_all()
        .map_err(|e| format!("写入导出文件失败: {e}"))?;
    temp.persist(output)
        .map_err(|e| format!("保存导出文件失败 {}: {}", output.display(), e.error))?;
    Ok(())
}

/// 从 ZIP 读取同步包并解压到收件目录，返回校验后的清单文本。
/// 先完整校验条目与清单，再清理并写入收件目录，避免损坏文件覆盖旧数据。
fn extract_sync_zip<R: Read + Seek>(reader: R, dir: &Path) -> Result<String, String> {
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("ZIP 文件无法读取: {e}"))?;
    let mut manifest: Option<String> = None;
    let mut seen = HashSet::new();
    let mut archived_assets: HashMap<String, u64> = HashMap::new();

    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("读取 ZIP 条目失败: {e}"))?;
        let enclosed = entry
            .enclosed_name()
            .ok_or_else(|| format!("ZIP 包含不安全路径（条目 {index}）"))?;
        let name = enclosed.to_string_lossy().replace('\\', "/");
        if !seen.insert(name.clone()) {
            return Err(format!("ZIP 包含重复条目: {name}"));
        }
        if entry.is_symlink() {
            return Err(format!("ZIP 不允许包含符号链接: {name}"));
        }
        if entry.is_dir() {
            continue;
        }
        if name == MANIFEST_NAME {
            if entry.size() > MAX_MANIFEST_BYTES {
                return Err("同步清单过大，无法处理".to_string());
            }
            let mut data = String::new();
            (&mut entry)
                .take(MAX_MANIFEST_BYTES + 1)
                .read_to_string(&mut data)
                .map_err(|e| format!("读取同步清单失败: {e}"))?;
            if data.len() as u64 > MAX_MANIFEST_BYTES {
                return Err("同步清单过大，无法处理".to_string());
            }
            manifest = Some(data);
            continue;
        }
        validate_asset_name(&name).map_err(|_| format!("ZIP 包含未知条目: {name}"))?;
        let size = entry.size();
        if size > MAX_ASSET_BYTES {
            return Err(format!("资产 {name} 超过 512MB，无法同步"));
        }
        archived_assets.insert(name, size);
    }

    let manifest = manifest.ok_or_else(|| "ZIP 缺少 manifest.json 同步清单".to_string())?;
    let value: Value =
        serde_json::from_str(&manifest).map_err(|e| format!("同步清单不是有效 JSON: {e}"))?;
    let object = value
        .as_object()
        .ok_or_else(|| "同步清单格式不正确".to_string())?;
    if object.get("format").and_then(Value::as_str) != Some(SYNC_FORMAT) {
        return Err("这不是 Proof Reader 小说数据 ZIP".to_string());
    }
    if object.get("version").and_then(Value::as_u64) != Some(SYNC_VERSION) {
        return Err("暂不支持该同步清单版本，请升级应用".to_string());
    }
    let assets = parse_manifest_assets(&value)?;

    for (name, declared_size) in &assets {
        let Some(zip_size) = archived_assets.remove(name) else {
            return Err(format!("ZIP 缺少资产文件: {name}"));
        };
        if *declared_size > 0 && zip_size != *declared_size {
            return Err(format!("资产 {name} 大小与清单不一致"));
        }
    }
    if let Some((extra, _)) = archived_assets.into_iter().next() {
        return Err(format!("ZIP 包含未声明的资产: {extra}"));
    }

    if dir.exists() {
        fs::remove_dir_all(dir).map_err(|e| format!("清理收件目录失败: {e}"))?;
    }
    for sub in ["ref", "audio"] {
        fs::create_dir_all(dir.join(sub)).map_err(|e| format!("创建收件目录失败: {e}"))?;
    }
    fs::write(dir.join(MANIFEST_NAME), manifest.as_bytes())
        .map_err(|e| format!("保存同步清单失败: {e}"))?;

    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("读取 ZIP 条目失败: {e}"))?;
        if !entry.is_file() {
            continue;
        }
        let enclosed = entry
            .enclosed_name()
            .ok_or_else(|| "ZIP 路径不安全".to_string())?;
        let name = enclosed.to_string_lossy().replace('\\', "/");
        if name == MANIFEST_NAME {
            continue;
        }
        let destination = dir.join(&name);
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建接收子目录失败: {e}"))?;
        }
        let mut file =
            File::create(&destination).map_err(|e| format!("创建文件失败 {name}: {e}"))?;
        let written = io::copy(&mut (&mut entry).take(MAX_ASSET_BYTES + 1), &mut file)
            .map_err(|e| format!("解压 {name} 失败: {e}"))?;
        if written > MAX_ASSET_BYTES {
            return Err(format!("资产 {name} 超过大小限制"));
        }
        file.flush().map_err(|e| format!("写入 {name} 失败: {e}"))?;
    }
    Ok(manifest)
}

fn export_zip_to_content_uri(
    app: &tauri::AppHandle,
    output: &str,
    dir: &Path,
) -> Result<(), String> {
    use std::str::FromStr;
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

    // 先校验暂存清单与资产，避免截断目标文件后才发现导出失败
    load_stage_manifest(dir)?;
    let path = FilePath::from_str(output).expect("FilePath 接受任意字符串");
    let mut options = OpenOptions::new();
    options.read(false).write(true).truncate(true);
    let mut file = app
        .fs()
        .open(path, options)
        .map_err(|e| format!("打开导出位置失败: {e}"))?;
    write_sync_zip(&mut file, dir)
}

fn import_zip_from_content_uri(
    app: &tauri::AppHandle,
    input: &str,
    dir: &Path,
) -> Result<String, String> {
    use std::str::FromStr;
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

    let path = FilePath::from_str(input).expect("FilePath 接受任意字符串");
    let mut options = OpenOptions::new();
    options.read(true);
    let file = app
        .fs()
        .open(path, options)
        .map_err(|e| format!("打开 ZIP 文件失败: {e}"))?;
    extract_sync_zip(file, dir)
}

/// 导出当前暂存的小说数据为单个 ZIP 文件（离线拷贝到另一台设备后导入）
#[tauri::command]
pub async fn sync_export_zip(app: tauri::AppHandle, path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let dir = out_dir();
        if !dir.join(MANIFEST_NAME).is_file() {
            return Err("尚未生成同步数据，请重新导出".to_string());
        }
        if let Some(uri) = crate::backup::normalized_content_uri(&path) {
            export_zip_to_content_uri(&app, uri, &dir)
        } else {
            let target = crate::paths::validate_user_file_path(&path, "同步导出")?;
            export_zip_to_path(&target, &dir)
        }
    })
    .await
    .map_err(|e| format!("导出任务执行失败: {e}"))?
}

/// 从 ZIP 导入小说数据到收件目录，返回校验后的同步清单文本
#[tauri::command]
pub async fn sync_import_zip(app: tauri::AppHandle, path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let dir = in_dir();
        if let Some(uri) = crate::backup::normalized_content_uri(&path) {
            import_zip_from_content_uri(&app, uri, &dir)
        } else {
            let target = crate::paths::validate_user_file_path(&path, "同步导入")?;
            let file = File::open(&target).map_err(|e| format!("打开 ZIP 文件失败: {e}"))?;
            extract_sync_zip(file, &dir)
        }
    })
    .await
    .map_err(|e| format!("导入任务执行失败: {e}"))?
}

/// 启动母本 HTTP 服务，返回端口、配对码与局域网地址
#[tauri::command]
pub fn sync_host_start() -> Result<HostInfo, String> {
    let dir = out_dir();
    if !dir.join(MANIFEST_NAME).is_file() {
        return Err("尚未生成同步清单，请先选择书籍并暂存数据".to_string());
    }

    let mut guard = HOST.lock().map_err(|_| "同步服务状态异常".to_string())?;
    if let Some(session) = guard.as_ref() {
        if session
            .stop
            .as_ref()
            .is_some_and(|stop| !stop.load(Ordering::Relaxed))
        {
            return Ok(HostInfo {
                port: session.port,
                token: session.token.clone(),
                addresses: local_addresses(),
            });
        }
    }

    let listener =
        TcpListener::bind("0.0.0.0:0").map_err(|e| format!("开启同步服务失败: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("读取同步服务端口失败: {e}"))?
        .port();
    let token = generate_token();
    let stop = Arc::new(AtomicBool::new(false));

    let thread_stop = Arc::clone(&stop);
    let thread_token = token.clone();
    let thread_dir = dir.clone();
    std::thread::spawn(move || {
        if listener.set_nonblocking(true).is_err() {
            return;
        }
        while !thread_stop.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    // 单个请求独立处理，避免大文件下载阻塞后续请求
                    let token = thread_token.clone();
                    let dir = thread_dir.clone();
                    std::thread::spawn(move || {
                        let _ = handle_request(stream, &token, &dir);
                    });
                }
                Err(ref error) if error.kind() == io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(60));
                }
                Err(_) => break,
            }
        }
    });

    let info = HostInfo {
        port,
        token: token.clone(),
        addresses: local_addresses(),
    };
    *guard = Some(HostSession {
        stop: Some(stop),
        token,
        port,
    });
    Ok(info)
}

/// 查询当前母本服务状态（设置面板重新打开时恢复显示）
#[tauri::command]
pub fn sync_host_info() -> Result<Option<HostInfo>, String> {
    let guard = HOST.lock().map_err(|_| "同步服务状态异常".to_string())?;
    let Some(session) = guard.as_ref() else {
        return Ok(None);
    };
    if session
        .stop
        .as_ref()
        .is_some_and(|stop| stop.load(Ordering::Relaxed))
    {
        return Ok(None);
    }
    Ok(Some(HostInfo {
        port: session.port,
        token: session.token.clone(),
        addresses: local_addresses(),
    }))
}

/// 停止母本服务（暂存文件保留，便于再次开启）
#[tauri::command]
pub fn sync_host_stop() -> Result<(), String> {
    stop_host_inner()
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: Option<&[u8]>,
) -> io::Result<()> {
    let header = match body {
        Some(bytes) => format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            bytes.len()
        ),
        None => format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        ),
    };
    stream.write_all(header.as_bytes())?;
    if let Some(bytes) = body {
        stream.write_all(bytes)?;
    }
    stream.flush()
}

fn serve_file(stream: &mut TcpStream, path: &Path, content_type: &str) -> io::Result<()> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(_) => return write_response(stream, "404 Not Found", "text/plain", Some(b"not found")),
    };
    let length = file.metadata()?.len();
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(header.as_bytes())?;
    io::copy(&mut file, stream)?;
    stream.flush()
}

/// 解析一次 GET 请求并按路由下发清单或资产文件
fn handle_request(
    mut stream: TcpStream,
    token: &str,
    dir: &Path,
) -> io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(600)))?;

    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    loop {
        let read = stream.read(&mut chunk)?;
        if read == 0 {
            return Ok(());
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
        if buffer.len() > 16 * 1024 {
            return write_response(
                &mut stream,
                "431 Request Header Fields Too Large",
                "text/plain",
                Some(b"header too large"),
            );
        }
    }

    let text = String::from_utf8_lossy(&buffer);
    let request_line = text.split("\r\n").next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method != "GET" {
        return write_response(
            &mut stream,
            "405 Method Not Allowed",
            "text/plain",
            Some(b"only GET is supported"),
        );
    }

    let (path, query) = match target.split_once('?') {
        Some((path, query)) => (path, query),
        None => (target, ""),
    };
    let mut request_token = "";
    let mut asset_name = None;
    for pair in query.split('&') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        match key {
            "token" => request_token = value,
            "name" => asset_name = Some(value),
            _ => {}
        }
    }
    if request_token.is_empty() || request_token != token {
        return write_response(
            &mut stream,
            "401 Unauthorized",
            "text/plain",
            Some(b"invalid pairing code"),
        );
    }

    match path {
        "/manifest" => serve_file(&mut stream, &dir.join(MANIFEST_NAME), "application/json"),
        "/asset" => {
            let Some(name) = asset_name else {
                return write_response(
                    &mut stream,
                    "400 Bad Request",
                    "text/plain",
                    Some(b"missing asset name"),
                );
            };
            if validate_asset_name(name).is_err() {
                return write_response(
                    &mut stream,
                    "400 Bad Request",
                    "text/plain",
                    Some(b"invalid asset name"),
                );
            }
            serve_file(&mut stream, &dir.join(name), "application/octet-stream")
        }
        _ => write_response(&mut stream, "404 Not Found", "text/plain", Some(b"not found")),
    }
}

fn emit_pull_progress(app: &tauri::AppHandle, done: usize, total: usize, name: &str) {
    let _ = app.emit(
        PULL_PROGRESS_EVENT,
        serde_json::json!({ "done": done, "total": total, "name": name }),
    );
}

/// 展开错误链，便于看到网络失败的底层原因（连接被拒、超时、权限被拒等）
fn error_chain(err: &dyn std::error::Error) -> String {
    let mut parts = vec![err.to_string()];
    let mut source = err.source();
    while let Some(item) = source {
        parts.push(item.to_string());
        source = item.source();
    }
    parts.join(" → ")
}

/// 从母本拉取整包数据，落盘到收件目录并返回清单文本
#[tauri::command]
pub async fn sync_pull(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    token: String,
) -> Result<String, String> {
    validate_host(&host)?;
    validate_token(&token)?;
    if port == 0 {
        return Err("端口不合法".to_string());
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|e| format!("创建同步请求失败: {e}"))?;
    let base = format!("http://{host}:{port}");

    let response = client
        .get(format!("{base}/manifest?token={token}"))
        .send()
        .await
        .map_err(|e| {
            let chain = error_chain(&e);
            format!("连接母本失败：{}（{}）", pull_connect_hint(&chain), chain)
        })?;
    if !response.status().is_success() {
        return Err(format!(
            "母本拒绝请求（HTTP {}），请检查配对码",
            response.status().as_u16()
        ));
    }
    let manifest = response
        .text()
        .await
        .map_err(|e| format!("读取同步清单失败: {e}"))?;
    let value: Value =
        serde_json::from_str(&manifest).map_err(|e| format!("同步清单不是有效 JSON: {e}"))?;
    if value.get("format").and_then(Value::as_str) != Some(SYNC_FORMAT) {
        return Err("对方不是 Proof Reader 同步服务".to_string());
    }
    if value.get("version").and_then(Value::as_u64) != Some(SYNC_VERSION) {
        return Err("对方同步清单版本不受支持，请升级应用".to_string());
    }
    let assets = parse_manifest_assets(&value)?;

    let dir = in_dir();
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("清理收件目录失败: {e}"))?;
    }
    for sub in ["ref", "audio"] {
        fs::create_dir_all(dir.join(sub)).map_err(|e| format!("创建收件目录失败: {e}"))?;
    }
    fs::write(dir.join(MANIFEST_NAME), manifest.as_bytes())
        .map_err(|e| format!("保存同步清单失败: {e}"))?;

    let total = assets.len();
    for (index, (name, _size)) in assets.iter().enumerate() {
        emit_pull_progress(&app, index, total, name);
        let url = format!("{base}/asset?token={token}&name={name}");
        let response = client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("下载 {name} 失败: {e}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "下载 {name} 失败（HTTP {}）",
                response.status().as_u16()
            ));
        }
        let path = dir.join(name);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建接收子目录失败: {e}"))?;
        }
        let mut file = File::create(&path).map_err(|e| format!("创建文件失败 {name}: {e}"))?;
        let mut downloaded = 0u64;
        let mut response = response;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| format!("读取 {name} 数据失败: {e}"))?
        {
            downloaded += chunk.len() as u64;
            if downloaded > MAX_ASSET_BYTES {
                return Err(format!("资产 {name} 超过大小限制"));
            }
            file.write_all(&chunk)
                .map_err(|e| format!("写入 {name} 失败: {e}"))?;
        }
        file.flush().map_err(|e| format!("写入 {name} 失败: {e}"))?;
    }
    emit_pull_progress(&app, total, total, "");
    Ok(manifest)
}

/// 把收件目录中的参考音频安装到本地音色目录，返回角色 ID 与绝对路径映射
#[tauri::command]
pub fn sync_install_reference_audio(novel_id: String) -> Result<Vec<InstalledReference>, String> {
    validate_id_component(&novel_id, "小说 ID")?;
    let source = in_dir().join("ref");
    if !source.is_dir() {
        return Ok(Vec::new());
    }
    let target = crate::paths::tts_dir().join("characters").join(&novel_id);
    fs::create_dir_all(&target).map_err(|e| format!("创建角色音色目录失败: {e}"))?;

    let mut installed = Vec::new();
    let entries =
        fs::read_dir(&source).map_err(|e| format!("读取收件参考音频失败: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|ext| ext.to_str()) != Some("wav") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };
        if validate_id_component(stem, "角色 ID").is_err() {
            continue;
        }
        let destination = target.join(format!("{stem}.wav"));
        fs::copy(&path, &destination)
            .map_err(|e| format!("安装参考音频失败 {stem}: {e}"))?;
        let absolute = fs::canonicalize(&destination)
            .map_err(|e| format!("解析参考音频路径失败 {stem}: {e}"))?;
        installed.push(InstalledReference {
            character_id: stem.to_string(),
            path: absolute.to_string_lossy().to_string(),
        });
    }
    Ok(installed)
}

/// 清空收件目录（数据写入完成后调用）
#[tauri::command]
pub fn sync_inbox_clear() -> Result<(), String> {
    let dir = in_dir();
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("清理收件目录失败: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_names_are_restricted_to_known_directories() {
        assert!(validate_asset_name("ref/abc.wav").is_ok());
        assert!(validate_asset_name("audio/a1.bin").is_ok());
        assert!(validate_asset_name("../manifest.json").is_err());
        assert!(validate_asset_name("ref/../abc.wav").is_err());
        assert!(validate_asset_name("ref/abc/def.wav").is_err());
        assert!(validate_asset_name("other/abc.wav").is_err());
        assert!(validate_asset_name("ref/abc wav").is_err());
    }

    #[test]
    fn id_components_reject_path_separators() {
        assert!(validate_id_component("novel-1", "小说 ID").is_ok());
        assert!(validate_id_component("../novel", "小说 ID").is_err());
        assert!(validate_id_component("a/b", "小说 ID").is_err());
        assert!(validate_id_component("", "小说 ID").is_err());
    }

    #[test]
    fn host_and_token_are_validated() {
        assert!(validate_host("192.168.1.5").is_ok());
        assert!(validate_host("my-mac.local").is_ok());
        assert!(validate_host("http://192.168.1.5").is_err());
        assert!(validate_token("123456").is_ok());
        assert!(validate_token("12ab56").is_err());
        assert!(validate_token("").is_err());
    }

    fn sample_manifest(assets: &[(&str, u64)]) -> String {
        let items: Vec<Value> = assets
            .iter()
            .map(|(name, size)| serde_json::json!({ "name": name, "size": size }))
            .collect();
        serde_json::json!({
            "format": SYNC_FORMAT,
            "version": SYNC_VERSION,
            "assets": items,
        })
        .to_string()
    }

    fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = ZipWriter::new(io::Cursor::new(Vec::new()));
        for (name, data) in entries {
            writer
                .start_file(*name, sync_zip_options(false))
                .unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn zip_round_trip_preserves_manifest_and_assets() {
        let temp = tempfile::tempdir().unwrap();
        let out = temp.path().join("out");
        fs::create_dir_all(out.join("ref")).unwrap();
        fs::create_dir_all(out.join("audio")).unwrap();
        fs::write(out.join("ref/c1.wav"), b"voice").unwrap();
        fs::write(out.join("audio/a0.bin"), b"audio-bytes").unwrap();
        let manifest = sample_manifest(&[("ref/c1.wav", 5), ("audio/a0.bin", 11)]);
        fs::write(out.join(MANIFEST_NAME), &manifest).unwrap();

        let zip_path = temp.path().join("sync.zip");
        export_zip_to_path(&zip_path, &out).unwrap();

        let inbox = temp.path().join("in");
        let file = File::open(&zip_path).unwrap();
        let restored = extract_sync_zip(file, &inbox).unwrap();
        assert_eq!(restored, manifest);
        assert_eq!(fs::read(inbox.join("ref/c1.wav")).unwrap(), b"voice");
        assert_eq!(fs::read(inbox.join("audio/a0.bin")).unwrap(), b"audio-bytes");
    }

    #[test]
    fn zip_import_rejects_missing_or_extra_entries() {
        let temp = tempfile::tempdir().unwrap();
        let inbox = temp.path().join("in");

        let manifest = sample_manifest(&[("ref/c1.wav", 5)]);
        let missing = build_zip(&[(MANIFEST_NAME, manifest.as_bytes())]);
        let error = extract_sync_zip(io::Cursor::new(missing), &inbox).unwrap_err();
        assert!(error.contains("缺少资产文件"));

        let manifest = sample_manifest(&[]);
        let extra = build_zip(&[(MANIFEST_NAME, manifest.as_bytes()), ("evil.txt", b"x")]);
        let error = extract_sync_zip(io::Cursor::new(extra), &inbox).unwrap_err();
        assert!(error.contains("未知条目"));

        let manifest = sample_manifest(&[("ref/c1.wav", 9)]);
        let mismatch = build_zip(&[
            (MANIFEST_NAME, manifest.as_bytes()),
            ("ref/c1.wav", b"voice"),
        ]);
        let error = extract_sync_zip(io::Cursor::new(mismatch), &inbox).unwrap_err();
        assert!(error.contains("大小与清单不一致"));
    }

    #[test]
    fn zip_export_fails_when_staged_asset_is_missing() {
        let temp = tempfile::tempdir().unwrap();
        let out = temp.path().join("out");
        fs::create_dir_all(&out).unwrap();
        let manifest = sample_manifest(&[("ref/c1.wav", 5)]);
        fs::write(out.join(MANIFEST_NAME), manifest).unwrap();
        let error = export_zip_to_path(&temp.path().join("sync.zip"), &out).unwrap_err();
        assert!(error.contains("暂存资产缺失"));
        assert!(!temp.path().join("sync.zip").exists());
    }
}
