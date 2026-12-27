// ============================================================
// 全量备份：应用数据清单与本地模型 ZIP 的流式导出、校验与恢复
// ============================================================
use serde_json::Value;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use tempfile::NamedTempFile;
use zip::write::{SimpleFileOptions, StreamWriter};
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const MANIFEST_PATH: &str = "app-data.json";
const BACKUP_FORMAT: &str = "novel-proofreader-full-backup";
const MAX_MANIFEST_BYTES: u64 = 512 * 1024 * 1024;

/// 校验前端数据清单，避免恢复模型后才发现备份不可用。
pub fn validate_backup_data(data: &str) -> Result<(), String> {
    if data.len() as u64 > MAX_MANIFEST_BYTES {
        return Err("应用数据清单超过 512MB，无法处理".to_string());
    }
    let value: Value =
        serde_json::from_str(data).map_err(|e| format!("备份数据不是有效 JSON: {e}"))?;
    let object = value
        .as_object()
        .ok_or_else(|| "备份数据格式不正确".to_string())?;
    if object.get("format").and_then(Value::as_str) != Some(BACKUP_FORMAT) {
        return Err("这不是 Proof Reader 全量备份文件".to_string());
    }
    if object.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("暂不支持该备份版本".to_string());
    }
    for key in ["createdAt", "appVersion"] {
        if !object.get(key).is_some_and(Value::is_string) {
            return Err(format!("备份数据缺少字段: {key}"));
        }
    }
    let section = |key: &str| -> Result<&serde_json::Map<String, Value>, String> {
        let record = object
            .get(key)
            .and_then(Value::as_object)
            .ok_or_else(|| format!("备份数据字段 {key} 格式不正确"))?;
        if record.values().any(|value| !value.is_string()) {
            return Err(format!("备份数据字段 {key} 含有非文本内容"));
        }
        Ok(record)
    };
    let local_storage = section("localStorage")?;
    if local_storage.keys().any(|key| {
        key != "proofreader_has_visited"
            && !key.starts_with("novel-proofreader-")
            && !key.starts_with("novel-proofreader:")
    }) {
        return Err("备份包含不属于本应用的本地设置".to_string());
    }
    if section("secureStorage")?
        .keys()
        .any(|key| key.is_empty() || key.contains(['/', '\\']))
    {
        return Err("备份包含无效的安全存储键".to_string());
    }
    if section("novelTexts")?
        .keys()
        .any(|key| !key.starts_with("novel:") || key.len() <= 6)
    {
        return Err("备份包含无效的小说存储键".to_string());
    }
    if section("documents")?
        .keys()
        .any(|path| !valid_document_path(path))
    {
        return Err("备份包含不安全的书籍或角色文件路径".to_string());
    }
    Ok(())
}

const CHARACTER_IMAGE_BASENAMES: [&str; 5] = ["当前头像", "头像", "半身照", "全身照", "三视图"];

fn safe_path_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment.trim() == segment
        && !segment.contains("..")
        && !segment.chars().any(|ch| {
            ch.is_control() || matches!(ch, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
}

fn image_base_name(name: &str) -> Option<&str> {
    let dot = name.rfind('.')?;
    let ext = name[dot..].to_ascii_lowercase();
    matches!(ext.as_str(), ".jpg" | ".jpeg" | ".png" | ".webp").then_some(&name[..dot])
}

/// 校验备份清单中的文档路径，兼容按小说拆分后的新结构与历史扁平结构：
/// - novels/<name>.txt、characters/<name>.json（旧版扁平）
/// - novels/<novelId>/<name>.txt
/// - characters/<novelId>/<小说名称>.json、<角色名>-<类别>.<ext>、封面.<ext>
/// - characters/<novelId>/<角色名>/<类别>.<ext>（旧版角色目录）
fn valid_document_path(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    if parts.is_empty() || !parts.iter().all(|part| safe_path_segment(part)) {
        return false;
    }
    match parts.as_slice() {
        [directory, name] => {
            let lower = name.to_ascii_lowercase();
            (directory == &"novels" && lower.ends_with(".txt"))
                || (directory == &"characters" && lower.ends_with(".json"))
        }
        ["novels", _novel_id, name] => name.to_ascii_lowercase().ends_with(".txt"),
        ["characters", _novel_id, name] => {
            if name.to_ascii_lowercase().ends_with(".json") {
                return true;
            }
            match image_base_name(name) {
                Some("封面") => true,
                Some(base) => CHARACTER_IMAGE_BASENAMES.iter().any(|suffix| {
                    let needle = format!("-{suffix}");
                    base.strip_suffix(&needle)
                        .is_some_and(|character| !character.is_empty())
                }),
                None => false,
            }
        }
        ["characters", _novel_id, _character_dir, name] => {
            image_base_name(name).is_some_and(|base| CHARACTER_IMAGE_BASENAMES.contains(&base))
        }
        _ => false,
    }
}

fn zip_options(large_file: bool) -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .large_file(large_file)
}

fn add_directory<W: Write>(
    zip: &mut ZipWriter<StreamWriter<W>>,
    root: &Path,
    current: &Path,
    prefix: &str,
    excluded: &[&Path],
) -> Result<(), String> {
    if !current.exists() {
        return Ok(());
    }
    let metadata = fs::symlink_metadata(current)
        .map_err(|e| format!("读取目录失败 {}: {e}", current.display()))?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Ok(());
    }

    let mut entries = fs::read_dir(current)
        .map_err(|e| format!("读取目录失败 {}: {e}", current.display()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("读取目录项失败 {}: {e}", current.display()))?;
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        let path = entry.path();
        if excluded.iter().any(|excluded| path == *excluded) {
            continue;
        }
        let metadata = fs::symlink_metadata(&path)
            .map_err(|e| format!("读取文件信息失败 {}: {e}", path.display()))?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            add_directory(zip, root, &path, prefix, excluded)?;
            continue;
        }
        if !metadata.is_file() || entry.file_name().to_string_lossy().ends_with(".download") {
            continue;
        }

        let relative = path
            .strip_prefix(root)
            .map_err(|_| format!("模型路径超出存储目录: {}", path.display()))?;
        let archive_path = format!("{prefix}/{}", relative.to_string_lossy().replace('\\', "/"));
        zip.start_file(
            &archive_path,
            zip_options(metadata.len() >= u32::MAX as u64),
        )
        .map_err(|e| format!("创建 ZIP 条目 {archive_path} 失败: {e}"))?;
        let mut file =
            File::open(&path).map_err(|e| format!("打开文件失败 {}: {e}", path.display()))?;
        io::copy(&mut file, zip).map_err(|e| format!("写入 ZIP 条目 {archive_path} 失败: {e}"))?;
    }
    Ok(())
}

fn write_archive<W: Write>(
    writer: W,
    data: &str,
    roots: &[(&str, PathBuf)],
    excluded: &[&Path],
) -> Result<(), String> {
    validate_backup_data(data)?;
    let mut zip = ZipWriter::new_stream(writer);
    zip.start_file(MANIFEST_PATH, zip_options(false))
        .map_err(|e| format!("创建备份数据清单失败: {e}"))?;
    zip.write_all(data.as_bytes())
        .map_err(|e| format!("写入备份数据清单失败: {e}"))?;
    for (prefix, root) in roots {
        add_directory(&mut zip, root, root, prefix, excluded)?;
    }
    zip.finish()
        .map_err(|e| format!("完成 ZIP 备份失败: {e}"))?;
    Ok(())
}

/// 将浏览器数据与本地模型、音色文件写入同一个 ZIP 流。
pub fn write_app_archive<W: Write>(writer: W, data: &str) -> Result<(), String> {
    let roots = [
        ("models", crate::paths::models_dir()),
        ("tts", crate::paths::tts_dir()),
    ];
    write_archive(writer, data, &roots, &[])
}

fn export_to_path(output: &Path, data: &str) -> Result<(), String> {
    let parent = output
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| "备份保存路径无效".to_string())?;
    let mut temp =
        NamedTempFile::new_in(parent).map_err(|e| format!("创建临时备份文件失败: {e}"))?;
    let temp_path = temp.path().to_path_buf();
    let excluded = [temp_path.as_path(), output];
    let roots = [
        ("models", crate::paths::models_dir()),
        ("tts", crate::paths::tts_dir()),
    ];
    write_archive(temp.as_file_mut(), data, &roots, &excluded)?;
    temp.as_file_mut()
        .sync_all()
        .map_err(|e| format!("写入备份文件失败: {e}"))?;
    temp.persist(output)
        .map_err(|e| format!("保存备份文件失败 {}: {}", output.display(), e.error))?;
    Ok(())
}

fn ensure_safe_parent(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    if relative
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(format!("备份包含不安全路径: {}", relative.display()));
    }
    fs::create_dir_all(root).map_err(|e| format!("创建恢复目录失败 {}: {e}", root.display()))?;
    let canonical_root = root
        .canonicalize()
        .map_err(|e| format!("解析恢复目录失败 {}: {e}", root.display()))?;

    let parent_relative = relative.parent().unwrap_or_else(|| Path::new(""));
    let mut current = root.to_path_buf();
    for part in parent_relative.components() {
        let Component::Normal(name) = part else {
            return Err("备份文件路径不合法".to_string());
        };
        current.push(name);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                return Err(format!(
                    "恢复路径包含非目录或符号链接: {}",
                    current.display()
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                fs::create_dir(&current)
                    .map_err(|e| format!("创建恢复目录失败 {}: {e}", current.display()))?;
            }
            Err(error) => return Err(format!("检查恢复路径失败 {}: {error}", current.display())),
        }
    }
    let canonical_parent = current
        .canonicalize()
        .map_err(|e| format!("解析恢复路径失败 {}: {e}", current.display()))?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err("备份文件试图写出应用数据目录".to_string());
    }
    Ok(current)
}

fn restore_from_path(path: &Path, models_root: &Path, tts_root: &Path) -> Result<String, String> {
    restore_with_opener(
        || File::open(path).map_err(|e| format!("打开备份文件失败: {e}")),
        models_root,
        tts_root,
    )
}

fn restore_with_opener<F>(
    mut open: F,
    models_root: &Path,
    tts_root: &Path,
) -> Result<String, String>
where
    F: FnMut() -> Result<File, String>,
{
    let file = open()?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("备份 ZIP 无法读取: {e}"))?;
    let mut manifest = None;
    let mut seen = HashSet::new();

    // 先检查全部条目和数据清单，校验通过前不修改任何模型文件。
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("读取 ZIP 条目失败: {e}"))?;
        let enclosed = entry
            .enclosed_name()
            .ok_or_else(|| format!("备份包含不安全路径（条目 {index}）"))?;
        let name = enclosed.to_string_lossy().replace('\\', "/");
        if !seen.insert(name.clone()) {
            return Err(format!("备份包含重复条目: {name}"));
        }
        if entry.is_symlink() {
            return Err(format!("备份不允许包含符号链接: {name}"));
        }
        if name == MANIFEST_PATH {
            if entry.size() > MAX_MANIFEST_BYTES {
                return Err("备份数据清单超过 512MB".to_string());
            }
            let mut data = String::new();
            (&mut entry)
                .take(MAX_MANIFEST_BYTES + 1)
                .read_to_string(&mut data)
                .map_err(|e| format!("读取备份数据清单失败: {e}"))?;
            manifest = Some(data);
        }
    }
    let manifest = manifest.ok_or_else(|| "备份缺少 app-data.json 数据清单".to_string())?;
    validate_backup_data(&manifest)?;

    let file = open().map_err(|e| format!("重新{e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("重新读取备份 ZIP 失败: {e}"))?;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("读取 ZIP 条目失败: {e}"))?;
        if !entry.is_file() {
            continue;
        }
        let enclosed = entry
            .enclosed_name()
            .ok_or_else(|| "备份路径不安全".to_string())?;
        let (root, relative) = if let Ok(relative) = enclosed.strip_prefix("models") {
            (models_root, relative)
        } else if let Ok(relative) = enclosed.strip_prefix("tts") {
            (tts_root, relative)
        } else {
            continue;
        };
        if relative.as_os_str().is_empty() {
            continue;
        }
        let parent = ensure_safe_parent(root, relative)?;
        let file_name = relative
            .file_name()
            .ok_or_else(|| format!("备份文件名无效: {}", relative.display()))?;
        let destination = parent.join(file_name);
        let mut temp = NamedTempFile::new_in(&parent)
            .map_err(|e| format!("创建恢复临时文件失败 {}: {e}", parent.display()))?;
        let expected_size = entry.size();
        let written = io::copy(&mut entry, &mut temp)
            .map_err(|e| format!("恢复文件失败 {}: {e}", destination.display()))?;
        if written != expected_size {
            return Err(format!("备份文件内容不完整: {}", destination.display()));
        }
        temp.as_file_mut()
            .sync_all()
            .map_err(|e| format!("写入恢复文件失败 {}: {e}", destination.display()))?;
        temp.persist(&destination)
            .map_err(|e| format!("替换恢复文件失败 {}: {}", destination.display(), e.error))?;
    }
    Ok(manifest)
}

/// 从 ZIP 恢复模型与音色文件，并返回交由前端应用的数据清单。
pub fn restore_app_archive(path: &Path) -> Result<String, String> {
    restore_from_path(path, &crate::paths::models_dir(), &crate::paths::tts_dir())
}

fn export_to_content_uri(app: &tauri::AppHandle, output: &str, data: &str) -> Result<(), String> {
    use std::str::FromStr;
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

    // SAF 目标会直接被截断，先校验清单，避免无效备份破坏已有文件。
    validate_backup_data(data)?;
    let path = FilePath::from_str(output).expect("FilePath 接受任意字符串");
    let mut options = OpenOptions::new();
    options.read(false).write(true).truncate(true);
    let mut file = app
        .fs()
        .open(path, options)
        .map_err(|e| format!("打开备份保存位置失败: {e}"))?;
    write_app_archive(&mut file, data)
}

fn import_from_content_uri(app: &tauri::AppHandle, input: &str) -> Result<String, String> {
    use std::str::FromStr;
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

    let open = || {
        let path = FilePath::from_str(input).expect("FilePath 接受任意字符串");
        let mut options = OpenOptions::new();
        options.read(true);
        app.fs()
            .open(path, options)
            .map_err(|e| format!("打开备份文件失败: {e}"))
    };
    restore_with_opener(open, &crate::paths::models_dir(), &crate::paths::tts_dir())
}

/// Android 文件对话框可能返回带前导 / 的 content URI。
pub(crate) fn normalized_content_uri(path: &str) -> Option<&str> {
    let candidate = path.strip_prefix('/').unwrap_or(path);
    candidate.starts_with("content://").then_some(candidate)
}

#[tauri::command]
pub async fn app_backup_export(
    app: tauri::AppHandle,
    path: String,
    data: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        if let Some(uri) = normalized_content_uri(&path) {
            export_to_content_uri(&app, uri, &data)
        } else {
            let target = crate::paths::validate_user_file_path(&path, "备份导出")?;
            export_to_path(&target, &data)
        }
    })
    .await
    .map_err(|e| format!("备份任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn app_backup_import(app: tauri::AppHandle, path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        if let Some(uri) = normalized_content_uri(&path) {
            import_from_content_uri(&app, uri)
        } else {
            let target = crate::paths::validate_user_file_path(&path, "备份导入")?;
            restore_app_archive(&target)
        }
    })
    .await
    .map_err(|e| format!("恢复任务执行失败: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> String {
        serde_json::json!({
            "format": BACKUP_FORMAT,
            "version": 1,
            "createdAt": "2026-12-07T00:00:00.000Z",
            "appVersion": "0.22.0",
            "localStorage": { "novel-proofreader-ui": "{\"state\":{}}" },
            "secureStorage": { "apiKey-deepseek": "secret" },
            "novelTexts": { "novel:测试": "正文" },
            "documents": { "novels/测试.txt": "正文" }
        })
        .to_string()
    }

    #[test]
    fn recognizes_android_content_uri_with_optional_leading_slash() {
        let uri = "content://com.android.externalstorage.documents/document/backup.zip";
        assert_eq!(normalized_content_uri(uri), Some(uri));
        assert_eq!(normalized_content_uri(&format!("/{uri}")), Some(uri));
        assert_eq!(normalized_content_uri("/tmp/backup.zip"), None);
    }

    #[test]
    fn archive_round_trip_restores_manifest_and_models() {
        let temp = tempfile::tempdir().unwrap();
        let source_models = temp.path().join("source-models");
        let source_tts = temp.path().join("source-tts");
        fs::create_dir_all(source_models.join("nested")).unwrap();
        fs::create_dir_all(&source_tts).unwrap();
        fs::write(source_models.join("nested/model.gguf"), b"model-data").unwrap();
        fs::write(source_tts.join("voice.wav"), b"voice-data").unwrap();
        let archive_path = temp.path().join("backup.zip");
        let output = File::create(&archive_path).unwrap();
        let roots = [("models", source_models), ("tts", source_tts)];
        let data = manifest();
        write_archive(output, &data, &roots, &[]).unwrap();

        let restored_models = temp.path().join("restored-models");
        let restored_tts = temp.path().join("restored-tts");
        let restored = restore_from_path(&archive_path, &restored_models, &restored_tts).unwrap();
        assert_eq!(restored, data);
        assert_eq!(
            fs::read(restored_models.join("nested/model.gguf")).unwrap(),
            b"model-data"
        );
        assert_eq!(
            fs::read(restored_tts.join("voice.wav")).unwrap(),
            b"voice-data"
        );
    }

    #[test]
    fn rejects_invalid_manifest_before_extracting_models() {
        let temp = tempfile::tempdir().unwrap();
        let archive_path = temp.path().join("invalid.zip");
        let file = File::create(&archive_path).unwrap();
        let mut zip = ZipWriter::new_stream(file);
        zip.start_file(MANIFEST_PATH, zip_options(false)).unwrap();
        zip.write_all(b"{}").unwrap();
        zip.start_file("models/model.gguf", zip_options(false))
            .unwrap();
        zip.write_all(b"model").unwrap();
        zip.finish().unwrap();

        let models = temp.path().join("models-out");
        let result = restore_from_path(&archive_path, &models, &temp.path().join("tts-out"));
        assert!(result.is_err());
        assert!(!models.join("model.gguf").exists());
    }

    #[test]
    fn rejects_path_traversal_before_extracting_models() {
        let temp = tempfile::tempdir().unwrap();
        let archive_path = temp.path().join("traversal.zip");
        let file = File::create(&archive_path).unwrap();
        let mut zip = ZipWriter::new_stream(file);
        zip.start_file(MANIFEST_PATH, zip_options(false)).unwrap();
        zip.write_all(manifest().as_bytes()).unwrap();
        zip.start_file("models/AA/BB/outside.txt", zip_options(false))
            .unwrap();
        zip.write_all(b"bad").unwrap();
        zip.finish().unwrap();

        // ZipWriter 会规范化路径，直接替换等长的本地头与中央目录文件名，
        // 构造一个真实 ZIP 中的路径穿越条目。
        let safe_name = b"models/AA/BB/outside.txt";
        let unsafe_name = b"models/../../outside.txt";
        assert_eq!(safe_name.len(), unsafe_name.len());
        let mut bytes = fs::read(&archive_path).unwrap();
        let matches: Vec<usize> = bytes
            .windows(safe_name.len())
            .enumerate()
            .filter_map(|(index, window)| (window == safe_name).then_some(index))
            .collect();
        assert_eq!(matches.len(), 2);
        for index in matches {
            bytes[index..index + unsafe_name.len()].copy_from_slice(unsafe_name);
        }
        fs::write(&archive_path, bytes).unwrap();

        let models = temp.path().join("models-out");
        let result = restore_from_path(&archive_path, &models, &temp.path().join("tts-out"));
        assert!(result.is_err());
        assert!(!temp.path().join("outside.txt").exists());
    }

    #[test]
    fn accepts_novel_scoped_document_paths_and_rejects_unsafe_ones() {
        assert!(valid_document_path("novels/novel-1/星河.txt"));
        assert!(valid_document_path("characters/novel-1/星河.json"));
        assert!(valid_document_path("characters/novel-1/林雪-头像.jpg"));
        assert!(valid_document_path("characters/novel-1/林雪-当前头像.png"));
        assert!(valid_document_path("characters/novel-1/封面.webp"));
        assert!(valid_document_path("characters/novel-1/林雪/半身照.jpg"));
        assert!(valid_document_path("characters/星河/characters.json"));
        assert!(!valid_document_path("characters/novel-1/其他文件.jpg"));
        assert!(!valid_document_path("characters/novel-1/-头像.jpg"));
        assert!(!valid_document_path("characters/../星河.json"));
        assert!(!valid_document_path("characters/novel-1/林雪-头像.exe"));
    }
}
