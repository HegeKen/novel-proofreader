// ============================================================
// Web 版服务端装配：RPC、SSE、文件浏览与前端静态资源托管
// ============================================================

pub mod backup;
pub mod config;
pub mod events;
pub mod fs;
pub mod rpc;

use axum::extract::{DefaultBodyLimit, Json, Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::json;
use std::convert::Infallible;
use std::path::Path;
use std::sync::Arc;
use tokio_stream::wrappers::UnboundedReceiverStream;
use tower_http::services::{ServeDir, ServeFile};

use events::ChannelSink;

#[derive(Deserialize)]
struct StreamRequest {
    prompt: String,
}

/// 通过 SSE 执行一次流式推理，前端断开时生成自动中断
async fn llm_stream_handler(
    Json(request): Json<StreamRequest>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let sink = ChannelSink(tx.clone());

    tokio::spawn(async move {
        let result = rpc::stream_inference(request.prompt, sink).await;
        let envelope = match result {
            Ok(()) => json!({ "event": "llm-stream-done", "payload": null }),
            Err(error) => json!({ "event": "llm-stream-error", "payload": error }),
        };
        let _ = tx.send(envelope.to_string());
    });

    let stream = UnboundedReceiverStream::new(rx)
        .map(|text| Ok(Event::default().data(text)));
    Sse::new(stream).keep_alive(KeepAlive::default())
}

/// 健康检查
async fn health() -> Json<serde_json::Value> {
    Json(json!({
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
        "llmEngineReady": cfg!(feature = "local-llm"),
        "commands": rpc::SUPPORTED_COMMANDS.len(),
    }))
}

/// 校验访问令牌
///
/// 支持三种携带方式：`X-Auth-Token` 请求头、`Authorization: Bearer <token>`、
/// 以及查询参数 `?token=`（SSE 的 EventSource 无法自定义请求头，只能走查询参数）。
async fn require_token(
    State(token): State<Arc<String>>,
    request: Request,
    next: Next,
) -> Response {
    let headers = request.headers();
    let provided = headers
        .get("x-auth-token")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
        .or_else(|| {
            headers
                .get(header::AUTHORIZATION)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.strip_prefix("Bearer "))
                .map(str::to_string)
        })
        .or_else(|| {
            request.uri().query().and_then(|query| {
                query.split('&').find_map(|pair| {
                    let mut parts = pair.splitn(2, '=');
                    match (parts.next(), parts.next()) {
                        (Some("token"), Some(value)) if !value.is_empty() => Some(value.to_string()),
                        _ => None,
                    }
                })
            })
        });

    if provided.as_deref() == Some(token.as_str()) {
        next.run(request).await
    } else {
        (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "未授权：缺少或错误的访问令牌" })),
        )
            .into_response()
    }
}

/// 构造路由
fn app_router(web_root: &Path) -> Router {
    let index = web_root.join("index.html");
    let static_service = ServeDir::new(web_root.to_path_buf()).fallback(ServeFile::new(index));

    // 需要鉴权的接口：RPC/事件/流式推理/服务端文件浏览
    let protected = Router::new()
        .route("/api/rpc", post(rpc::rpc_handler))
        .route("/api/events", get(events::sse_handler))
        .route("/api/llm/stream", post(llm_stream_handler))
        .route("/api/fs/roots", get(fs::roots))
        .route("/api/fs/list", get(fs::list))
        .route("/api/fs/read", get(fs::read))
        .route(
            "/api/backup/export",
            post(backup::export_backup).layer(DefaultBodyLimit::max(512 * 1024 * 1024)),
        )
        .route(
            "/api/backup/import",
            post(backup::import_backup).layer(DefaultBodyLimit::disable()),
        );

    let protected = match config::auth_token() {
        Some(token) => {
            println!("[Web] 已启用访问令牌校验（PROOFREADER_AUTH_TOKEN）");
            protected.layer(middleware::from_fn_with_state(Arc::new(token), require_token))
        }
        None => {
            eprintln!(
                "[Web] 警告：未设置 PROOFREADER_AUTH_TOKEN，RPC 与文件接口对任何能访问该端口的人开放；\
                 请仅部署在可信网络，或设置令牌后访问 http://<host>:<port>/?token=<令牌>"
            );
            protected
        }
    };

    Router::new()
        .route("/api/health", get(health))
        .merge(protected)
        .fallback_service(static_service)
        // 小说原文经 RPC 传入时可能较大，放宽请求体上限
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
}

/// 启动 Web 服务（阻塞直到进程退出）
pub async fn run() -> Result<(), String> {
    let addr = config::listen_addr();
    let web_root = config::web_root();
    if !web_root.is_dir() {
        eprintln!(
            "[Web] 警告：静态资源目录不存在: {}（请设置 PROOFREADER_WEB_ROOT 或先执行前端构建）",
            web_root.display()
        );
    }
    println!("[Web] 小说目录: {:?}", config::novels_dirs());
    println!("[Web] 数据目录: {}", crate::paths::data_dir().display());

    let app = app_router(&web_root);
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .map_err(|e| format!("监听 {} 失败: {}", addr, e))?;
    println!("[Web] 已启动: http://{}", addr);

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|e| format!("Web 服务异常退出: {}", e))?;

    println!("[Web] 收到退出信号，停止本地子进程");
    crate::local_tts::shutdown();
    crate::voice_design::shutdown();
    Ok(())
}

/// 等待 Ctrl+C 或 SIGTERM（容器 stop 时由 tini 转发）
async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut terminate = match signal(SignalKind::terminate()) {
            Ok(signal) => signal,
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
                return;
            }
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = terminate.recv() => {},
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
