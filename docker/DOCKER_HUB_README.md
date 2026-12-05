# 小说 AI 排版与查错工具（Docker 版）

基于 Tauri 2 + React + TypeScript 的小说排版与查错应用。支持导入 TXT / EPUB，通过云端 AI、本地服务（Ollama / LM Studio / vLLM）或内置模型（Rust 原生 llama.cpp 推理）自动检测错别字、排版问题和病句，并提供一键采纳修改；同时具备角色分析、关系图谱、剧本转换、TTS 情感朗读等功能。

镜像内置 llama.cpp 本地推理（`--features local-llm`），平台为 `linux/amd64`。

## 镜像变体

| 仓库 | 变体 | 访问方式 |
|---|---|---|
| `hegeken/novel-proofreader` | 桌面版 | 容器内运行完整桌面应用，通过 noVNC 网页访问（端口 6080） |
| `hegeken/novel-proofreader-web` | Web 版 | axum 服务端，浏览器直接访问（端口 8080） |

## 标签说明

- `latest`：最新发布版本
- `x.y.z`：发布版本号（与 GitHub Release 一一对应）
- `sha-xxxxxxx`：提交快照

## 快速启动

### 桌面版（novel-proofreader）

```bash
docker run -d \
  -p 6080:6080 \
  -v proofreader-data:/home/app/.local/share \
  -v proofreader-config:/home/app/.config \
  --name novel-proofreader \
  hegeken/novel-proofreader:latest
```

启动后浏览器打开 http://localhost:6080 ，通过 noVNC 使用完整桌面应用。

### Web 版（novel-proofreader-web）

```bash
docker run -d \
  -p 8080:8080 \
  -v proofreader-data:/data \
  --name novel-proofreader-web \
  hegeken/novel-proofreader-web:latest
```

启动后浏览器打开 http://localhost:8080 。数据目录可用环境变量 `PROOFREADER_DATA_DIR` 覆盖（默认 `/data`）；自定义 `.gguf` 模型可放入数据目录下的 `models/` 子目录。

## 数据持久化

| 变体 | 挂载点 | 内容 |
|---|---|---|
| 桌面版 | `/home/app/.local/share` | 应用数据（小说、角色、进度等） |
| 桌面版 | `/home/app/.config` | 应用配置 |
| Web 版 | `/data` | 全部数据，含 `models/` 模型目录 |

## 相关链接

- 源码与完整文档：https://github.com/HegeKen/novel-proofreader
- GHCR 镜像：`ghcr.io/hegeken/novel-proofreader` / `ghcr.io/hegeken/novel-proofreader-web`
