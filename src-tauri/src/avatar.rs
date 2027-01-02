// ============================================================
// 角色头像生成服务 HTTP 代理
//
// 远程 ComfyUI / LocalDream 通常不返回 CORS 头，WebView 直接 fetch 会被
// 同源策略拦截；桌面端与移动端经 Rust reqwest 代发请求，Web 端仍走浏览器 fetch。
// ============================================================
use crate::events::EventSink;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::command;

/// 代理响应：状态码、内容类型与 base64 编码的原始字节（文本/图片均以此回传）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvatarHttpResponse {
    status: u16,
    content_type: String,
    body_base64: String,
}

/// 代理发起一次 HTTP 请求（GET / POST），用于调用角色头像生成服务
#[command]
pub async fn avatar_http_request(
    method: String,
    url: String,
    body: Option<String>,
    body_base64: Option<String>,
    content_type: Option<String>,
    timeout_secs: Option<u64>,
    authorization: Option<String>,
) -> Result<AvatarHttpResponse, String> {
    let url = url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(format!("头像服务地址无效: {}", url));
    }

    let timeout = timeout_secs.unwrap_or(300).clamp(5, 1200);
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(timeout))
        .build()
        .map_err(|e| format!("创建头像服务请求客户端失败: {}", e))?;

    let method_upper = method.trim().to_uppercase();
    let mut request = match method_upper.as_str() {
        "GET" => client.get(&url),
        "POST" => client.post(&url),
        other => return Err(format!("不支持的请求方法: {}", other)),
    };
    if let Some(auth) = authorization
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        // 例如 Nightmare 本地 API 的 `Authorization: Bearer <token>`
        request = request.header(reqwest::header::AUTHORIZATION, auth);
    }
    if let Some(raw) = body_base64.filter(|b| !b.trim().is_empty()) {
        // 原始字节请求体（如 ComfyUI 上传参考图的 multipart/form-data）
        let bytes = BASE64
            .decode(raw.trim())
            .map_err(|e| format!("请求体 base64 解码失败: {}", e))?;
        let ct = content_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("application/octet-stream");
        request = request
            .header(reqwest::header::CONTENT_TYPE, ct)
            .body(bytes);
    } else if let Some(payload) = body.filter(|b| !b.is_empty()) {
        request = request
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(payload);
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("连接头像服务失败: {}", e))?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("读取头像服务响应失败: {}", e))?;

    Ok(AvatarHttpResponse {
        status,
        content_type,
        body_base64: BASE64.encode(&bytes),
    })
}

/// 解析单个 LocalDream SSE 载荷：
/// progress 仅向事件通道回传步数（不携带预览图，避免事件体积膨胀）；
/// complete 原样保留作为最终结果；error 直接返回错误信息。
fn handle_local_dream_sse_value(
    value: Value,
    sink: &dyn EventSink,
    request_id: &str,
) -> Result<Option<Value>, String> {
    let event_type = value.get("type").and_then(|item| item.as_str()).unwrap_or("");
    match event_type {
        "progress" => {
            let step = value.get("step").and_then(|item| item.as_i64());
            let total = value
                .get("total_steps")
                .or_else(|| value.get("totalSteps"))
                .and_then(|item| item.as_i64());
            if let (Some(step), Some(total)) = (step, total) {
                if total > 0 {
                    let _ = sink.emit(
                        AVATAR_PROGRESS_EVENT,
                        json!({
                            "requestId": request_id,
                            "step": step,
                            "totalSteps": total,
                        }),
                    );
                }
            }
            Ok(None)
        }
        "complete" => Ok(Some(value)),
        "error" => {
            let message = value
                .get("message")
                .and_then(|item| item.as_str())
                .unwrap_or("未知错误");
            Err(format!("LocalDream 生成失败：{}", message))
        }
        _ => {
            if let Some(error) = value.get("error").and_then(|item| item.as_str()) {
                return Err(format!("LocalDream 生成失败：{}", error));
            }
            Ok(None)
        }
    }
}

/// 事件名：LocalDream 生成进度（payload 含 requestId / step / totalSteps）
pub const AVATAR_PROGRESS_EVENT: &str = "avatar-progress";

/// 流式代理：以 text/event-stream 读取 LocalDream /generate，
/// 实时通过事件通道推送 progress 步数；结束后仅把 complete 载荷作为响应体返回，
/// 避免把整段 SSE（含中间预览图）全部缓冲后再回传前端。
pub async fn avatar_http_stream_with(
    sink: &dyn EventSink,
    method: String,
    url: String,
    body: Option<String>,
    body_base64: Option<String>,
    content_type: Option<String>,
    timeout_secs: Option<u64>,
    request_id: String,
) -> Result<AvatarHttpResponse, String> {
    let url = url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(format!("头像服务地址无效: {}", url));
    }

    let timeout = timeout_secs.unwrap_or(300).clamp(5, 1200);
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(timeout))
        .build()
        .map_err(|e| format!("创建头像服务请求客户端失败: {}", e))?;

    let method_upper = method.trim().to_uppercase();
    let mut request = match method_upper.as_str() {
        "GET" => client.get(&url),
        "POST" => client.post(&url),
        other => return Err(format!("不支持的请求方法: {}", other)),
    };
    request = request.header(reqwest::header::ACCEPT, "text/event-stream");
    if let Some(raw) = body_base64.filter(|b| !b.trim().is_empty()) {
        let bytes = BASE64
            .decode(raw.trim())
            .map_err(|e| format!("请求体 base64 解码失败: {}", e))?;
        let ct = content_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("application/octet-stream");
        request = request
            .header(reqwest::header::CONTENT_TYPE, ct)
            .body(bytes);
    } else if let Some(payload) = body.filter(|b| !b.is_empty()) {
        request = request
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(payload);
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("连接头像服务失败: {}", e))?;
    let status = response.status().as_u16();
    let content_type_header = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let is_sse = content_type_header
        .to_lowercase()
        .contains("text/event-stream");
    if !is_sse || status >= 400 {
        // 非流式响应（含 400/500 JSON 错误体）按原样整包回传
        let bytes = response
            .bytes()
            .await
            .map_err(|e| format!("读取头像服务响应失败: {}", e))?;
        return Ok(AvatarHttpResponse {
            status,
            content_type: content_type_header,
            body_base64: BASE64.encode(&bytes),
        });
    }

    let mut stream = response.bytes_stream();
    let mut line_buffer: Vec<u8> = Vec::new();
    let mut data_lines: Vec<String> = Vec::new();
    let mut complete: Option<Value> = None;

    let handle_line = |line: &str,
                       data_lines: &mut Vec<String>,
                       complete: &mut Option<Value>|
     -> Result<(), String> {
        if line.is_empty() {
            if !data_lines.is_empty() {
                let raw = data_lines.join("\n");
                data_lines.clear();
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
                        if let Some(done) =
                            handle_local_dream_sse_value(value, sink, &request_id)?
                        {
                            *complete = Some(done);
                        }
                    }
                }
            }
        } else if let Some(rest) = line.strip_prefix("data:") {
            data_lines.push(rest.trim_start().to_string());
        }
        Ok(())
    };

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("读取头像服务响应失败: {}", e))?;
        line_buffer.extend_from_slice(&chunk);
        while let Some(newline_index) = line_buffer.iter().position(|byte| *byte == b'\n') {
            let mut raw_line: Vec<u8> = line_buffer.drain(..=newline_index).collect();
            raw_line.pop();
            if raw_line.last() == Some(&b'\r') {
                raw_line.pop();
            }
            let line = String::from_utf8_lossy(&raw_line).to_string();
            handle_line(&line, &mut data_lines, &mut complete)?;
        }
    }
    if !line_buffer.is_empty() {
        let mut raw_line = std::mem::take(&mut line_buffer);
        if raw_line.last() == Some(&b'\r') {
            raw_line.pop();
        }
        let line = String::from_utf8_lossy(&raw_line).to_string();
        handle_line(&line, &mut data_lines, &mut complete)?;
    }
    handle_line("", &mut data_lines, &mut complete)?;

    let complete = complete.ok_or_else(|| "LocalDream 未返回完整图片结果".to_string())?;
    let bytes =
        serde_json::to_vec(&complete).map_err(|e| format!("序列化 LocalDream 结果失败: {}", e))?;
    Ok(AvatarHttpResponse {
        status,
        content_type: "application/json".to_string(),
        body_base64: BASE64.encode(&bytes),
    })
}

/// 桌面/移动端命令：流式代理 LocalDream 请求并通过 Tauri 事件推送进度
#[command]
pub async fn avatar_http_stream(
    app: tauri::AppHandle,
    method: String,
    url: String,
    body: Option<String>,
    body_base64: Option<String>,
    content_type: Option<String>,
    timeout_secs: Option<u64>,
    request_id: String,
) -> Result<AvatarHttpResponse, String> {
    let sink = crate::events::TauriSink::new(app);
    avatar_http_stream_with(
        &sink,
        method,
        url,
        body,
        body_base64,
        content_type,
        timeout_secs,
        request_id,
    )
    .await
}
