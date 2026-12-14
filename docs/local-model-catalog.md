# 本地模型推荐目录

本文档整理应用内现有的本地模型推荐，并按文本校对、TTS、情感分析三类补充同类模型。模型分为两种接入方式：

- **内置**：应用直接下载 / 加载，无需额外部署。
- **外部**：需自行安装 Ollama 或将模型部署为 OpenAI 兼容服务，再在应用设置中接入。

> 模型体积为量化文件 / 拉取后的近似大小，实际占用以磁盘为准。推理内存通常比文件体积高 20%–50%。

---

## 一、文本校对 / 通用文本模型

### 1.1 应用内置 GGUF（llama.cpp）

入口：设置 → 本地模型 → 内置模型。

| 模型 | 文件大小 | 适用场景 | 状态 |
|------|----------|----------|------|
| Chinese Text Correction 1.5B (Q4_K_M) | 940 MB | 中文语法 / 语义纠错专用 | 推荐 |
| Qwen 2.5 1.5B (Q8_0) | 1.8 GB | 轻量快速，简单错别字检测 | 推荐 |
| Qwen 2.5 0.5B (Q8_0) | 644 MB | 极限轻量，低配设备快速查错 | 可选 |
| Gemma 3 1B (Q4_K_M) | 769 MB | 多语言轻量通用 | 可选 |
| Qwen 2.5 3B (Q4_K_M) | 2.0 GB | 校对与角色分析兼顾 | 可选 |
| Qwen3 4B Instruct 2507 (Q4_K_M) | 2.4 GB | 非思考版，语义理解更强，综合校对 | 可选 |
| Qwen3.8 4B Distill (Q6_K) | 3.4 GB | 通用能力较强，综合校对 | 可选 |
| Qwen 2.5 7B (Q3_K_M) | 3.6 GB | 质量优先的中文校对 | 可选 |

### 1.2 Ollama 外部模型

入口：设置 → 本地模型 → 外部本地模型（Ollama）。

```bash
ollama pull <模型名>
```

#### 中文校对 / 纠错

| 模型 | 大小 | 说明 |
|------|------|------|
| `qwen2.5:7b` | ~4.4 GB | 中文校对首选，平衡性能与精度 |
| `qwen2.5:3b` | ~1.8 GB | 轻量快速，适合日常校对 |
| `qwen2.5:1.5b` | ~0.9 GB | 极轻量，适合简单错别字检测 |

#### 通用中文小模型

| 模型 | 大小 | 说明 |
|------|------|------|
| `qwen3:4b-instruct-2507-q4_K_M` | ~2.3 GB | Qwen3 非思考版，语义理解更强 |
| `internlm2:7b` | ~4.2 GB | 上海 AI Lab 书生模型，中文对话自然 |
| `yi:6b` | ~3.2 GB | 零一万物 Yi，中文语感自然 |

#### 角色分析 / 长文本

| 模型 | 大小 | 说明 |
|------|------|------|
| `qwen2.5:14b` | ~8.4 GB | 高质量，适合整本分析与复杂推理 |
| `glm4:9b` | ~5.1 GB | 智谱 GLM-4，中文长文理解好 |

#### 极限轻量（<1GB）

| 模型 | 大小 | 说明 |
|------|------|------|
| `qwen2.5:0.5b` | ~0.4 GB | 最小可用校对模型 |
| `gemma3:1b` | ~0.8 GB | 谷歌 Gemma 3 1B，多语言轻量通用 |
| `gemma3:270m` | ~0.3 GB | 谷歌 Gemma 3 极小模型，适合兜底 |

### 1.3 选型建议

| 设备内存 | 建议 |
|----------|------|
| 8 GB | 内置 1.5B / 0.5B，或 Ollama `qwen2.5:1.5b` |
| 16 GB | 内置 4B / Ollama `qwen2.5:7b`、`qwen3:4b-instruct-2507-q4_K_M` |
| 32 GB 及以上 | `qwen2.5:14b`、`glm4:9b`，适合整本小说分析 |

### 1.4 注意事项

- Qwen3 原版（`qwen3:4b`、`qwen3:8b`）默认开启思考模式，输出可能包含推理过程；校对场景建议使用带 `instruct-2507` 的非思考版本。
- 其它推理型模型（如 DeepSeek-R1 蒸馏版）同样会输出思考内容，不太适合直接用于逐句校对。
- 模型越大并不总是越适合校对：专用纠错模型（Chinese Text Correction）在错别字场景通常优于同尺寸通用模型。

---

## 二、TTS（语音合成）

### 2.1 应用内置

入口：设置 → TTS → 本地 TTS（llama.cpp /tts）。

| 模型 | 体积 | 说明 |
|------|------|------|
| Qwen3-TTS Base Q8_0 | 1.7 GB + mmproj 426 MB | 通过 3–10 秒参考音频克隆音色 |
| Qwen3-TTS VoiceDesign Q8_0 | 1.9 GB（F16 3.6 GB）+ tokenizer 342 MB | 通过文字描述设计音色 |

### 2.2 同类模型推荐（外部服务）

这些模型应用未内置，需要在应用外部署并通过 OpenAI 兼容的 `/v1/audio/speech` 接口接入（设置 → TTS → 外部 TTS）。

| 模型 | 规模 | 说明 |
|------|------|------|
| [CosyVoice 2](https://github.com/FunAudioLLM/CosyVoice) | 0.5B | 中文多音色、方言支持好，流式合成 |
| [IndexTTS-2](https://github.com/index-tts/index-tts) | - | 中文情感与韵律表现强，适合有声书 |
| [GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) | - | 少量样本即可克隆音色 |
| [Fish Speech](https://github.com/fishaudio/fish-speech) | - | 多语言零样本克隆 |
| [Kokoro 82M](https://huggingface.co/hexgrad/Kokoro-82M) | 82M | 极小多语 TTS，适合低配设备 |

---

## 三、情感分析

### 3.1 应用内置

入口：设置 → TTS → 情感分析（本地）。

| 模型 | 体积 | 说明 |
|------|------|------|
| `liudev/roberta-multilabel-28-3-classes` | ~390 MB | 中文 RoBERTa 多标签模型，28 种细粒度情绪 + 3 种情感基调 |

这是当前唯一内置且可直接运行的情感模型，模型结构与标签映射已写死在推理代码中。

### 3.2 同类模型（需自行适配）

以下模型可用于替换或对比实验，但需要自行修改 [`emotion.rs`](../src-tauri/src/emotion.rs) 中的标签映射与池化方式，不能直接在设置中切换：

| 模型 | 说明 |
|------|------|
| [uer/roberta-base-finetuned-jd-binary-chinese](https://huggingface.co/uer/roberta-base-finetuned-jd-binary-chinese) | 中文二分类情感（好评 / 差评），适合快速判断正负向 |
| [IDEA-CCNL/Erlangshen-Roberta-110M-Sentiment](https://huggingface.co/IDEA-CCNL/Erlangshen-Roberta-110M-Sentiment) | 轻量中文情感二分类，推理速度快 |
| [hfl/chinese-roberta-wwm-ext](https://huggingface.co/hfl/chinese-roberta-wwm-ext) | 中文 RoBERTa 基座，可微调为多标签情绪模型 |

> 小说朗读场景需要「喜 / 怒 / 哀 / 惧」等细粒度情绪，二分类模型只能提供正负向，实际效果不如内置的 28 标签模型。

---

## 四、维护位置

| 内容 | 代码位置 |
|------|----------|
| 内置 GGUF 预置列表 | [`src-tauri/src/llm/model_manager.rs`](../src-tauri/src/llm/model_manager.rs) `get_preset_models()` |
| Ollama 推荐分组 | [`src/components/LocalModelSettings.tsx`](../src/components/LocalModelSettings.tsx) `RECOMMENDED_MODEL_GROUPS` |
| 本地 TTS 推荐 | [`src/components/config/LocalTTSConfigSection.tsx`](../src/components/config/LocalTTSConfigSection.tsx) `TTS_MODEL_RECOMMENDATIONS` |
| 情感分析模型 | [`src-tauri/src/emotion.rs`](../src-tauri/src/emotion.rs) `REPO` / 标签定义 |
