// ============================================================
// Web 全量备份接口：ZIP 下载流式生成，上传先落临时文件再校验恢复
// ============================================================
use axum::body::{Body, Bytes};
use axum::extract::{Form, Request};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::json;
use std::io::{self, Write};
use tempfile::NamedTempFile;
use tokio::io::AsyncWriteExt;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    data: String,
    file_name: String,
}

struct ChannelWriter {
    sender: mpsc::Sender<Result<Bytes, String>>,
}

impl Write for ChannelWriter {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        self.sender
            .blocking_send(Ok(Bytes::copy_from_slice(buffer)))
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "下载连接已关闭"))?;
        Ok(buffer.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn error_response(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(json!({ "error": message.into() }))).into_response()
}

fn safe_download_name(raw: &str) -> String {
    let mut name: String = raw
        .chars()
        .take(160)
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    if name.is_empty() {
        name = "novel-proofreader-backup.zip".to_string();
    }
    if !name.to_ascii_lowercase().ends_with(".zip") {
        name.push_str(".zip");
    }
    name
}

/// 浏览器通过表单提交数据清单，响应直接作为附件下载，模型字节不经过前端内存。
pub async fn export_backup(Form(request): Form<ExportRequest>) -> Response {
    if let Err(error) = crate::backup::validate_backup_data(&request.data) {
        return error_response(StatusCode::BAD_REQUEST, error);
    }
    let (sender, receiver) = mpsc::channel::<Result<Bytes, String>>(32);
    tokio::task::spawn_blocking(move || {
        let writer = ChannelWriter {
            sender: sender.clone(),
        };
        if let Err(error) = crate::backup::write_app_archive(writer, &request.data) {
            eprintln!("[Backup] Web 导出失败: {error}");
            let _ = sender.blocking_send(Err(error));
        }
    });

    let mut response = Response::new(Body::from_stream(ReceiverStream::new(receiver)));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    let disposition = format!(
        "attachment; filename=\"{}\"",
        safe_download_name(&request.file_name)
    );
    match HeaderValue::from_str(&disposition) {
        Ok(value) => {
            response
                .headers_mut()
                .insert(header::CONTENT_DISPOSITION, value);
            response
        }
        Err(_) => error_response(StatusCode::BAD_REQUEST, "备份文件名无效"),
    }
}

/// 上传体直接流式写入临时 ZIP，避免把大型模型备份读入服务端内存。
pub async fn import_backup(request: Request) -> Response {
    let data_dir = crate::paths::data_dir();
    if let Err(error) = std::fs::create_dir_all(&data_dir) {
        return error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("创建备份临时目录失败: {error}"),
        );
    }
    let temp = match NamedTempFile::new_in(&data_dir) {
        Ok(file) => file,
        Err(error) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("创建备份临时文件失败: {error}"),
            );
        }
    };
    let file = match temp.reopen() {
        Ok(file) => tokio::fs::File::from_std(file),
        Err(error) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("打开备份临时文件失败: {error}"),
            );
        }
    };
    let mut file = file;
    let mut stream = request.into_body().into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(bytes) => bytes,
            Err(error) => {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    format!("读取上传数据失败: {error}"),
                );
            }
        };
        if let Err(error) = file.write_all(&chunk).await {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("保存上传备份失败: {error}"),
            );
        }
    }
    if let Err(error) = file.flush().await {
        return error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("写入上传备份失败: {error}"),
        );
    }
    drop(file);

    let result =
        tokio::task::spawn_blocking(move || crate::backup::restore_app_archive(temp.path())).await;
    match result {
        Ok(Ok(data)) => Json(json!({ "data": data })).into_response(),
        Ok(Err(error)) => error_response(StatusCode::BAD_REQUEST, error),
        Err(error) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("恢复任务执行失败: {error}"),
        ),
    }
}
