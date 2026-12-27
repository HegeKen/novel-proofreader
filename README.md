# 小说 AI 排版与查错工具

基于 Tauri 2 + React + TypeScript 的桌面端与移动端小说排版与查错应用。支持导入 TXT / EPUB 小说文件，通过云端 AI、本地服务（Ollama / LM Studio / vLLM）或内置模型（Rust 原生 llama.cpp 推理，需 LLM cmake 版）自动检测错别字、排版问题和病句，并提供一键采纳修改。同时支持小说角色分析、关系图谱可视化、剧本转换、TTS 情感朗读等丰富功能。

## ✨ 亮点特性

- 🔍 **AI 智能校对** — 基于大模型检测错别字、排版问题和病句，支持段落/章节两种校对模式
- 🤖 **本地大模型集成** — 支持三种推理来源：云端 API、本地外部服务（Ollama / LM Studio / vLLM）、内置模型（Rust 原生 llama.cpp 推理，需 LLM cmake 版）
- 🧠 **内置中文纠错模型** — 预置 `chinese-text-correction-1.5b`（Q4_K_M 量化，约 1.1 GB），无网也能运行校对，支持导入自定义 `.gguf` 模型（需 LLM cmake 版）
- 📖 **纯阅读模式** — 沉浸式阅读体验，支持调节字体、背景、行间距、首行缩进、自定义背景图
- 👥 **角色分析 & 关系图谱** — AI 自动分析整本小说，提取角色人物小传和关系图谱，支持可视化拖拽展示
- 🎭 **AI 角色扮演** — 与小说角色沉浸式对话，自动注入角色设定、人际关系、世界观与剧情位置，支持多会话管理
- 🎬 **剧本转换** — 一键将小说段落转换为剧本格式，支持自定义改编指令
- 🎙️ **TTS 情感朗读** — AI 自动为对话添加情感/音色标注，支持流式边生成边播放，含角色音色设计
- 🔊 **本地模型朗读** — 支持内置本地引擎（参考音频克隆 / 文字描述音色）与外部 OpenAI 兼容 TTS 服务
- 🧠 **本地情感分析（离线）** — 内置中文 RoBERTa 多标签情感模型，逐段判断 28 种情绪与 3 种情感基调，可替代 AI 完成朗读标注，无需 API Key
- 📚 **分卷支持** — 自动识别「第X卷」等分卷结构，支持折叠/展开导航
- 🏠 **主页 & 版本检测** — 启动页展示更新日志，自动检测新版本，支持 GitHub 镜像源多平台下载
- 📱 **多端支持** — Windows / macOS / Linux 桌面端 + Android 移动端
- 💾 **本地优先** — 文件存储在本地，数据安全可控
- 🔄 **碎片化处理** — 突破大模型上下文限制，逐段、逐章处理超长文本，适合校对数百万字的网络小说
- 🔎 **全局搜索** — 跨章节搜索小说内容，支持结果定位跳转（Cmd/Ctrl+F）
- 📝 **自定义词典** — 支持忽略词（跳过误报）和替换词（统一术语）两类词典，支持导入导出与全文批量替换
- 🎭 **角色音色设计** — AI 根据角色小传自动生成音色描述（含地域/方言特征），用于 TTS 情感朗读
- 🧪 **AI 连接测试** — 支持自定义测试文本，实时验证 API 连通性与响应速度
- 📊 **详细日志系统** — 为小说管理关键操作添加详细日志记录，便于问题排查和流程追踪
- 🚫 **敏感词替换** — TTS 请求前自动执行文本替换，规避敏感词导致的语音合成失败问题
- 📊 **API 使用统计** — 堆叠柱状图展示近七天 Token 用量，支持鼠标悬浮查看详细数据（输入/输出拆分）
- 🗂️ **数据管理** — 独立的「数据管理」Tab，支持单独处理每本小说的关联数据（角色、关系、世界观），保留清除所有数据功能
- 🔄 **重新断章** — 章节列表头部一键重新识别章节标题并分割小说，解决特殊格式章节识别问题
- 🚀 **首次启动引导** — 新用户首次打开自动弹出三选一快速上手：配置云端 API / 连接 Ollama / 下载内置模型
- 🎧 **有声书制作** — AI 智能切分与角色识别、批量配音、环境音混音，支持导出 FCP 7 XML 剪辑工程（Premiere / 达芬奇可直接导入）
- 🔊 **音效库** — 内置 sounddino 音效库，按情绪自动匹配并叠加环境音，支持本地音效目录管理
- 📅 **小说大事记** — 按时间线管理全书事件与角色大事件，便于梳理剧情脉络
- 🖥️ **多端同步** — 局域网母本/从端直连同步角色、音色、配音编排与角色扮演记录（macOS / Android）

## 📦 平台与构建版本支持矩阵

> **本地情感分析入口：设置 → 语音朗读**（情感分析配置已并入该标签页）。阅读模式下打开「语音设置」→「情感分析 → 配置」也可直接跳转。
>
> 「正常版」= 默认发布构建（`pnpm tauri build`）；「LLM cmake 版」= 额外启用 Rust 原生 llama.cpp 推理（`pnpm tauri build -- --features local-llm`，编译需要 cmake 与 C++ 工具链；Windows ARM64 还需 LLVM `clang-cl` 与 Ninja，见脚注 1）。

| 平台 | 构建 | 云端大模型 | 外部本地服务<sup>4</sup><br/>Ollama/LM Studio | 内置 llama.cpp<br/>本地 GGUF | 本地 TTS<sup>2</sup><br/>Base / VoiceDesign | 外部 TTS<br/>OpenAI 兼容 | 本地情感分析<br/>RoBERTa |
|---|---|:---:|:---:|:---:|:---:|:---:|:---:|
| macOS<br/>Apple Silicon / Intel | 正常版 | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ |
| macOS<br/>Apple Silicon / Intel | LLM cmake 版 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Windows x64 | 正常版 | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ |
| Windows x64 | LLM cmake 版 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Windows ARM64 | 正常版 | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ |
| Windows ARM64 | LLM cmake 版 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Linux x64 | 正常版 | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ |
| Linux x64 | LLM cmake 版 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Android<br/>arm64 / armv7 | 正常版 | ✅ | ✅<sup>4</sup> | ❌ | ❌<sup>2</sup> | ✅ | ✅<sup>3</sup> |
| Android<br/>arm64 | LLM cmake 版<sup>5</sup> | ✅ | ✅<sup>4</sup> | ✅ | ❌<sup>2</sup> | ✅ | ✅<sup>3</sup> |

<sup>1</sup> Windows ARM64 的 LLM 版由官方 tag 发布流程（`.github/workflows/build.yml`）与手动触发的 `windows.yml` 共同构建：llama.cpp 的 CMake 拒绝 MSVC 编译 ARM，因此该组合改用 LLVM 的 `clang-cl` + Ninja 编译并启用 `/EHsc`；同时 Cargo 仅对 Windows ARM64 的 `llama-cpp-2` 禁用 OpenMP（保留 `common`），避免产物运行时依赖 `libomp140.aarch64.dll`，其他平台特性不变。
<sup>2</sup> 本地 TTS 依赖应用外部下载的 `llama-server` / `crispasr` 运行时，Android 端无可用运行时，调用会直接提示使用桌面版。Windows ARM64 的 Base 引擎使用 llama.cpp arm64 运行时；VoiceDesign 的 CrispASR 目前只有 x86_64 包，依赖系统模拟。
<sup>3</sup> 本地情感分析使用纯 Rust `candle` CPU 推理，Android 构建已通过交叉编译检查，但尚未在实机验证；模型约 390MB，低端设备推理可能较慢。
<sup>4</sup> 外部本地服务由 WebView 直接发起请求，应用 CSP 仅放行 localhost / 127.0.0.1 / [::1] 与 HTTPS。桌面端可连接本机 Ollama / LM Studio；Android 上 `127.0.0.1` 指向手机自身，连接电脑上的服务需使用 HTTPS 反向代理或局域网 HTTPS 地址（局域网明文 HTTP 会被 CSP 拦截）。
<sup>5</sup> Android 的 LLM cmake 版仅构建 arm64（`aarch64`）包，由 `build.yml` 的独立 `build-android-local-llm` 任务与普通版分别产出，APK/AAB 文件名带 `-local-llm` 后缀；armv7 仅提供正常版。Android 端依赖 llama-cpp-sys 交叉编译（自动关闭 OpenMP 并静态链接 libc++，避免缺 `libc++_shared.so`）。

> 说明：云端大模型覆盖校对、角色分析、关系图谱、剧本转换、角色扮演等所有 AI 功能；LLM cmake 版额外提供「内置模型（Rust 原生推理）」来源，正常版在设置中仍可见该入口，但引擎会返回「当前构建未启用本地推理引擎」。

## 功能特性

### 🏠 主页
- 启动时展示应用主页，介绍核心功能
- 实时获取 GitHub Release 更新日志，支持版本对比与更新提示
- 多平台下载弹窗（macOS / Windows / Linux / Android），支持自动切换多个镜像源加速下载

### 📖 左侧阅读区
- 导入 TXT / EPUB 小说文件，自动按 `第X章` 标题分割章节（EPUB 按 spine 顺序解析章节）
- 支持将当前小说导出为 EPUB 电子书（含目录导航）
- **分卷识别**：自动识别 `第X卷`、`Vol.X`、`Volume X` 等分卷格式，章节按卷分组展示
- **分卷折叠导航**：点击卷名可展开/折叠该卷下的章节列表，无分卷时直接平铺展示
- 章节导航栏：上一章/下一章快捷切换，章节列表快速跳转
- 双击编辑：双击任意段落直接修改原文
- 段落高亮：校对结果中的问题段落自动高亮显示
- 一键采纳：点击修改建议直接替换原文，配流畅动画反馈
- **阅读区-校对区联动**：点击阅读区段落时，校对区自动高亮对应行，反之亦然
- **阅读进度记忆**：自动记录阅读进度，支持进度条显示
- **隐藏已校对章节**：一键隐藏所有已完成的章节，聚焦未校对内容
- **重新断章**：章节列表头部一键重新识别章节标题并分割小说，解决特殊格式章节识别问题，断章过程显示加载状态，完成后 Toast 提示章节总数

### 📖 纯阅读模式
- 一键切换纯阅读模式，隐藏校对功能，沉浸式阅读
- **字体大小调节**：12px – 28px 滑块调节，实时预览
- **行间距调节**：16px – 80px 精细调整
- **首行缩进**：0 – 4 字符可选
- **阅读背景**：白底 / 护眼 / 棕黄 / 薄荷 / 淡蓝 / 薰衣草 / 桃色 / 鼠尾草 / 石板 / 暗黑 10 种主题
- **自定义背景**：支持网络图片 URL 作为阅读背景

### ✏️ 右侧校对区
- **段落模式**：逐段发送给 AI 检测，适合精细校对
- **章节模式**：整章一次性发送，适合快速扫描
- 三类错误检测：错别字 🔤 / 排版 📐 / 病句 📝
- 每个错误显示：原文 → 建议修改，附带位置索引
- 已采纳/未采纳状态标记，支持撤销和跳过
- **起始行选择**：从指定行开始校对，灵活控制检测范围
- **取消检测**：支持随时中断 AI 请求，段落状态立即重置
- **断点续校**：校对任务中断后自动保存进度，恢复后从断点继续，避免重复消耗 Token
- **批量操作**：支持一键采纳当前章节全部建议、跳过全部等批量操作
- **自定义词典**：忽略词（人名、地名等特殊术语，避免误报）和替换词（全文统一替换，如主角改名）两类词典，支持导入导出与全文批量应用

### 🔎 全局搜索
- 跨章节搜索当前小说全部内容（Cmd/Ctrl+F 快速唤起）
- 搜索结果高亮显示，支持 prev/next 导航
- 点击搜索结果自动跳转到对应章节和段落

### 👤 角色管理 & 关系图谱

**角色检测**
- **高频词汇检测**：分析文本中高频出现的词汇，快速发现潜在角色名
- **角色别名识别**：自动识别角色的昵称、尊称等别名（如「张哥」「李姑娘」「王掌门」等）
- **AI 智能分析**：调用大模型深度分析整本小说，提取角色人物小传和完整关系图谱
- 支持超大文本（1M+ tokens）的分批次处理

**角色设置**
- 管理角色信息：名称、别名、性别、角色类型（男主、女主、反派、男配、女配、导师、旁白等）
- 自定义角色排序，支持拖拽排序
- 角色忽略名单管理：将非角色词汇加入忽略列表，提高检测准确率
- **角色重新分析**：支持更新角色信息，重新分析角色小传

**关系图谱**
- 可视化展示角色之间的关系网络
- 支持多种关系类型：夫妻、父子、母女、恋人、同学、朋友、竞争对手、师徒、敌人、同事、兄妹、姐弟等
- **聚焦模式**：点击角色筛选下拉框，聚焦特定角色的关系网络，视图自动缩放
- 节点位置持久化：拖拽调整节点位置后自动保存

**导入/导出**
- 支持角色数据完整导入/导出，包含角色信息、关系数据、排序顺序、忽略名单等

**小说大事记**
- 记录并管理全书关键事件与角色大事件，按时间线展示
- 角色卡片内的大事件时间线支持展开/闭合，标题显示事件数量

### 🎭 AI 角色扮演
- **沉浸式对话**：与小说中的任意角色进行对话，角色言行严格贴合原著设定
- **智能上下文**：自动注入角色人物小传、人际关系、世界观设定与当前剧情位置，让扮演更加真实
- **双重视角**：支持以局外人（旁观者）身份对话，或扮演小说中另一个角色与其互动
- **多会话管理**：支持创建多个会话、切换/删除会话，会话与消息按小说持久化保存
- **流式生成**：AI 回复流式输出，可随时停止生成、重新生成
- **入口便捷**：桌面端顶部工具栏与移动端底部 Tab 均可一键进入角色扮演

### 🎬 剧本转换
- 循环任务模式：逐段将小说内容转换为剧本格式
- 自定义改编指令：输入你想要的改编风格和要求
- 支持场景、角色对话、动作描述、内心独白等剧本元素
- 导出为 TXT 剧本文件

### 🎙️ TTS 情感朗读
- **本地模型朗读（Base）**：支持 Qwen3-TTS-12Hz-1.7B-Base GGUF（需配套 `mmproj`），由常驻 `llama-server` 的 `/tts` 接口离线合成，无需 API Key
- **本地音色设计（VoiceDesign）**：支持内置 VoiceDesign 引擎，按自然语言音色描述合成；角色设置中的「音色设计描述」会在情感朗读时按角色传入
- **外部 TTS 服务**：可连接任意 OpenAI 兼容的本地/局域网 `/v1/audio/speech` 服务，支持透传模型名、音色、instructions 与语言，适合使用应用未内置解码器的自定义模型
- **参考音频音色克隆**：可指定 3–10 秒参考音频固定音色；未指定时首次朗读会自动生成并缓存一段默认参考音色，避免逐句随机换声
- **自动安装运行时**：可自动下载 llama.cpp nightly 的 `llama-server`，也支持 Homebrew / 手动指定路径
- **AI 情感/音色标注**：自动为对话添加情感（开心、悲伤、愤怒等）和音色标签，提升 TTS 表现力
- **本地情感分析（离线）**：可切换为内置中文 RoBERTa 多标签情感模型，完全在本地判断情绪、切分旁白/对话并建议语速，不依赖 AI API Key
- **音色设计模型支持**：支持自定义音色设计，优化语音差异化体验
- **角色音色设计**：AI 根据角色人物小传自动生成音色设计描述，包含地域特征、方言特征等信息
- **流式播放**：支持边生成边播放，音频队列机制实现平滑的连续播放体验
- **段落跳转**：支持上一段/下一段跳转，切换章节时自动重置段落索引
- **播放控制**：支持播放中断和恢复
- **情感朗读模式**：在阅读区点击任意段落开始朗读，实时同步朗读状态
- **敏感词替换**：TTS 请求前自动执行文本替换，规避敏感词导致的语音合成失败问题

#### 本地情感分析（RoBERTa，离线）

如果希望朗读标注完全离线、零调用成本，可在「设置 → 语音朗读 → 情感分析」打开「使用本地情感模型（离线）」，并下载约 390MB 的模型文件。

- 模型：[liudev/roberta-multilabel-28-3-classes](https://huggingface.co/liudev/roberta-multilabel-28-3-classes)，中文 RoBERTa（BERT 架构，102M 参数），输出 28 种细粒度情绪 + 3 种情感基调（positive / negative / neutral）。
- 推理：由 Rust 侧使用 [candle](https://github.com/huggingface/candle) 直接加载 safetensors 并在 CPU 上推理，不依赖 Python、ONNX Runtime 或任何云端服务。
- 上下文：与模型训练方式一致，自动把当前段落的前两段作为上文一起输入（双句输入）。
- 后处理：按引号切分旁白/对话，结合已配置角色名与「说/道/问/答/喊」等动词猜测说话人，再用模型概率映射为中文情绪、语调与语速。
- 文件位置：模型保存在应用模型目录的 `emotion-roberta-28-3-classes/` 下（`config.json`、`tokenizer.json`、`model.safetensors`）。也可以手动把这三个文件放进去，应用会自动识别。
- 兼容性：加载器兼容 `bert.` / `roberta.` / `model.` / 无前缀的 safetensors 权重；导入和下载时会校验 safetensors 头、必需键（embeddings / classifier）与文件完整性，提前拦截不完整或错误的文件。
- 阈值：采用模型作者推荐的逐标签高查准率阈值；所有情绪都低于阈值时回退为「平静」，避免朗读过度演绎。
- 测试：设置页的「测试分析」支持输入任意段落，并可填写上文（可选），实时查看 31 维情感概率、耗时、**带 `(情绪,语调)` 标注的完整文本**，以及**应用敏感词替换后的文本**（即 TTS 请求阶段实际使用的正文），支持逐段查看说话人/情绪/语速并一键复制。

##### 手动导入模型（网络下载失败时）

应用内下载走 HuggingFace，失败时会自动尝试 `hf-mirror.com`；如果两者都不可达，可以手动下载后导入：

1. 新建一个目录（例如 `~/Downloads/roberta-emotion`）。
2. 下载以下 3 个文件并放入该目录，保持文件名不变：
   - [`config.json`](https://huggingface.co/liudev/roberta-multilabel-28-3-classes/resolve/main/config.json)
   - [`tokenizer.json`](https://huggingface.co/liudev/roberta-multilabel-28-3-classes/resolve/main/tokenizer.json)
   - [`model.safetensors`](https://huggingface.co/liudev/roberta-multilabel-28-3-classes/resolve/main/model.safetensors)（约 390MB）
3. 打开「设置 → 语音朗读 → 情感分析」，点击 **「导入本地模型」**，选择该目录。
4. 应用会校验文件并复制到应用模型目录（约需 390MB 空闲空间）；导入完成后即可离线使用，源目录可以删除。

> 也可以直接用 `hf download liudev/roberta-multilabel-28-3-classes --local-dir ~/Downloads/roberta-emotion` 下载全部文件，再在应用中选择该目录。镜像站可用 `HF_ENDPOINT=https://hf-mirror.com`。
>
> 本地模型只做段落级情绪判断，说话人识别依赖轻量规则；多人混排的复杂段落不如大模型准确。追求最佳效果时可随时关闭该开关，回退到 AI 情感分析。
>
> 模型权重不在安装包内，首次使用时从 HuggingFace 下载；模型版权与许可归原作者所有，请遵守模型仓库的说明。

#### 本地模型朗读（Qwen3-TTS GGUF）

1. 下载主模型 `Qwen3-TTS-12Hz-1.7B-Base-*.gguf`（推荐 Q8_0）与配套的 `mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf`。主模型可放在任意目录（如 `~/Downloads`），本应用会自动探测；缺少 mmproj 时可在设置页一键下载（约 440MB）。
2. 准备 `llama-server`：macOS 可执行 `brew install llama.cpp`，或在设置页点击「自动安装 llama-server」，也可手动指定可执行文件路径。
3. 打开「设置 → 语音朗读 (TTS) → 语音引擎」，选择「本地 Qwen3-TTS」。应用会自动填入检测到的模型、mmproj 与运行时路径。
4. 可选：选择 3–10 秒清晰人声作为参考音频以克隆音色；留空时首次朗读会自动生成并缓存默认参考音色。
5. 点击「试听」验证；在阅读模式点朗读按钮即可使用本地模型逐句朗读。

> 说明：Base 引擎依赖 llama.cpp 的 `POST /tts` 接口（llama.cpp b11960+，0.8.0 已包含）。首次加载约 2.3GB 模型需要 10–30 秒，首次朗读还会自动生成参考音色（另需约 10 秒），之后服务常驻、逐句合成；应用退出时会自动结束后台 `llama-server`。

#### 本地音色设计（VoiceDesign + CrispASR）

1. 在 TTS 设置的「本地引擎」中选择「Qwen3-TTS VoiceDesign」。
2. 准备两个 GGUF（来自 [cstr/qwen3-tts-1.7b-voicedesign-GGUF](https://huggingface.co/cstr/qwen3-tts-1.7b-voicedesign-GGUF) 与 [cstr/qwen3-tts-tokenizer-12hz-GGUF](https://huggingface.co/cstr/qwen3-tts-tokenizer-12hz-GGUF)）：
   - talker：`qwen3-tts-12hz-1.7b-voicedesign-f16.gguf`（3.6GB）或 `...-q8_0.gguf`（1.9GB）
   - tokenizer/codec：`qwen3-tts-tokenizer-12hz.gguf`（约 340MB，建议保持 F16）
   设置页可自动下载 Q8_0 talker 与 codec，也可以手动选择已下载文件。
3. 准备 [CrispASR](https://github.com/CrispStrobe/CrispASR) 运行时（v0.8.49+）：设置页可自动下载 macOS/Linux/Windows 版本，或手动指定 `crispasr` 路径。
4. 在「音色描述」中填写自然语言，例如：
   `温柔、清澈的年轻女性声音，语速舒缓，适合小说叙述。`
   也可以点预设按钮快速填入。
5. 点击「试听」，或在阅读模式直接朗读。首次加载约 4GB 模型需要一些时间，之后常驻。

> VoiceDesign 不需要参考音频，也不需要 `mmproj`；它使用 CrispASR 的 `POST /v1/audio/speech` 接口，请求体中的 `instructions` 即音色描述。CrispASR 默认会给合成音频加入 AI 生成水印；请在使用/分发合成音频时遵守当地关于 AI 生成内容的披露要求。

#### 外部 TTS 服务（OpenAI 兼容）

如果你的模型需要专用运行器/解码器，可在应用外启动一个提供 `POST /v1/audio/speech` 的服务，然后在「设置 → 语音朗读 (TTS) → 语音引擎」选择「外部本地 TTS 服务」：

1. 填写服务地址，例如 `http://127.0.0.1:5005/v1`（应用会自动拼接 `/audio/speech`）。
2. 按需填写 API Key、模型名、默认/旁白音色、男性角色音色、女性角色音色、`instructions` 音色描述与合成语言。
3. 情感朗读时会根据角色设置中的性别自动选择男/女音色；普通朗读使用默认/旁白音色。
4. 可开启「透传情感标签」：正文中的 `<laugh>`、`<sigh>`、`<chuckle>`、`<cough>`、`<sniffle>`、`<groan>`、`<yawn>`、`<gasp>` 会原样交给服务；常见的 `[叹气]`、`（轻笑）` 等括号提示会自动转换为对应标签。关闭后会移除尖括号标签。
5. 点击「测试并试听」验证；阅读模式、角色扮演、角色预览与剧本朗读都会逐句调用该服务。

> 该模式不包含任何模型特定的推理或解码代码，只负责 HTTP 请求与播放。服务端需要自行处理文本、音色和音频解码。
>
> 注意：LM Studio 等本地运行时只提供 `/v1/completions` 文本接口，本身不支持音频服务；需要在其前面再加一个独立的音频解码/合成服务，由该服务暴露 `/v1/audio/speech`，本应用再连接这个服务。

#### macOS 完全磁盘访问权限

macOS 不允许应用自动申请或自动授予「完全磁盘访问权限」。如需从下载、桌面等受保护目录直接读取模型，可在「设置 → 数据管理 → macOS 完全磁盘访问权限」点击「打开系统设置」，在「隐私与安全性 → 完全磁盘访问权限」中点击「+」添加 `Proof Reader` 并开启开关。

> 模型已放入应用数据目录时无需该权限。应用更新后如签名变化导致权限失效，需要重新添加。

### 🎧 有声书与音效库
- **AI 智能切分**：整章自动切分为配音片段并识别说话角色；分块请求携带上文衔接，AI 丢句自动回退本地切分
- **角色匹配与批量配音**：片段按角色匹配音色批量生成，支持补充情绪语调标注、断点续跑，连续限流自动暂停
- **音频合并与停顿规则**：相邻同角色短片段自动合并，不同角色/同角色连续朗读采用两档停顿，语流更自然
- **环境音混音**：内置音效库按情绪自动匹配叠加，支持本地音效目录管理与混音参数调节
- **剪辑工程导出**：一键导出 FCP 7 XML 剪辑工程（含全部媒体的单个 ZIP），可直接导入 Premiere Pro / DaVinci Resolve 继续后期制作

### 🚫 敏感词替换系统
- 支持管理敏感词替换规则，规避 TTS 大模型敏感词拒绝生成的问题
- 敏感词替换弹窗：支持增删改查替换规则
- TTS 请求前自动执行文本替换，确保语音合成顺利完成
- 顶部导航栏添加「敏感词」入口按钮
- 替换规则持久化存储

### ⚙️ AI 模型配置

**三种推理模型来源**（卡片式三选一）

1. **云端 API** — 8 大提供商网格（OpenAI / DeepSeek / 通义千问 / SiliconFlow / Xiaomi Mimo 等），可配置 Base URL、API Key、模型名称、自定义请求头
2. **本地外部服务** — 支持 Ollama / LM Studio / vLLM
   - 服务地址自动规范化：剥离误粘贴的 API 路径后缀（如 `http://localhost:1234/api/v1/chat` → `http://localhost:1234`）
   - 支持 LM Studio API Key 鉴权（"Server → Require API Key"），留空则不携带 Authorization 头
   - 服务检测链：`GET /api/tags`（Ollama）→ `GET /v1/models`（旧版 LM Studio / vLLM）→ `GET /api/v1/models`（新版 LM Studio REST API）
3. **内置模型（Rust 原生 llama.cpp 推理）**
   - 预置 `chinese-text-correction-1.5b`（Q4_K_M 量化，约 1.1 GB），专为中文文本纠错优化
   - 通过 HuggingFace 流式下载，实时进度推送
   - 支持手动导入本地已下载的 `.gguf` 模型，同名冲突自动加 `_1` 后缀
   - 自动扫描模型目录，识别用户导入与预置模型
   - 系统资源检测（内存/磁盘），智能推荐适配模型（≥16GB 推荐 7B，否则 1.5B）
   - 本地模型使用简化版校对 Prompt，降低推理负担

**通用功能**
- **AI 连接测试**：支持自定义测试文本，实时验证 API 连通性与响应速度
- **账户余额查询**：支持查询 DeepSeek / SiliconFlow 等提供商余额
- **AI 高峰提示**：检测到提供商高峰期自动展示提示横幅
- API Key 支持显示/隐藏切换，配置持久化保存在本地
- **本地服务/内置模型来源下，校对并发自动降为 1**（云端 API 不重置用户配置）

**自定义 Prompt 配置**
- 支持自定义系统提示词，覆盖以下场景：
  - **校对 Prompt**（段落级别 / 章节级别 / 本地小模型简化版）
  - **剧本转换 Prompt**
  - **剧本 TTS 情感增强 Prompt**
  - **小说 TTS 情感增强 Prompt**
  - **阅读模式 TTS 增强 Prompt**
  - **AI 续写 Prompt**
  - **AI 章节桥接 Prompt**（在章节之间生成衔接内容）
  - **世界观分析 Prompt**
  - **角色扮演 Prompt**（含多角色扮演）
- 每个 Prompt 支持一键复制、一键重置为默认值

### 🗑️ 删除确认
- 删除小说前弹出二次确认弹窗，防止误操作导致数据丢失

### 📊 API 使用统计
- **堆叠柱状图**：展示近七天 Token 用量，每根柱子由输入 Token（浅蓝）和输出 Token（深蓝）两部分堆叠组成
- **悬浮提示**：鼠标悬停显示详细数据（日期、总量、输入/输出拆分）
- **Y 轴自动适配**：根据数据范围自动计算刻度，支持 K/M 单位转换
- **统计卡片**：总请求数、成功请求、失败请求、Token 总量、输入/输出 Token 统计
- **成功率/失败率进度条**：可视化展示请求成功率
- **按提供商统计**：支持多提供商的用量统计
- **重置统计**：一键重置所有统计数据

### 🗂️ 数据管理
- **小说列表**：展示所有已导入的小说，显示名称、章节数和角色数
- **多端同步**：母本临时开启局域网服务并显示地址与配对码，从端输入后拉取覆盖；同步角色/音色、Base TTS 参考音频、配音编排与音频、角色扮演聊天记录（macOS / Android）
- **单小说数据清除**：清除指定小说的角色、关系、世界观等关联数据（保留小说本身）
- **单小说删除**：删除小说及其所有关联数据
- **清除所有数据**：危险操作，清除所有小说和配置数据，需二次确认

### 📋 日志系统
- **操作日志记录**：为小说管理关键操作添加详细日志记录（打开小说、切换章节、替换段落文本等）
- **日志开关**：通过 AI 配置中的开关控制日志输出
- **多类型日志**：支持文件、调试、信息、警告、错误、校对、搜索、TTS、UI 等多种日志类型

## 技术栈

| 层级 | 技术 |
|------|------|
| 框架 | Tauri 2（Rust 后端） |
| 前端 | React 19 + TypeScript（严格模式） |
| 构建 | Vite 8 |
| 状态管理 | Zustand 5（persist 中间件） |
| 样式 | Tailwind CSS 4 + 分层 CSS（design-tokens 令牌单一来源 + ui 原语，深浅双主题） |
| 图标 | Lucide React |
| 本地推理 | llama-cpp-2 0.1（可选 feature，Metal GPU 加速） |
| HTTP 客户端 | reqwest 0.12（rustls-tls，跨平台无 OpenSSL 依赖） |
| 电子书 | fflate（EPUB 解析与生成） |
| 中文处理 | chinese-conv（简繁转换） |
| 测试 | Vitest 4 + Testing Library |
| 工具库 | 安全存储（AES-GCM）、全局异常处理、日志系统 |

## 项目结构

```
novel-proofreader/
├── src/                              # React 前端
│   ├── components/
│   │   ├── HomePage.tsx              # 主页（更新日志、版本检测、多平台下载）
│   │   ├── ReaderPanel.tsx           # 左侧阅读区
│   │   ├── ChapterNav.tsx            # 章节导航栏（支持分卷折叠）
│   │   ├── ProofreadPanel.tsx        # 右侧校对区
│   │   ├── ProofreadQueuePanel.tsx   # 校对任务队列
│   │   ├── ScriptPanel.tsx           # 剧本转换面板
│   │   ├── ConfigModal.tsx           # 设置弹窗（5 个标签页）
│   │   ├── LocalModelSettings.tsx    # 本地服务 / 内置模型配置面板
│   │   ├── FirstRunGuideModal.tsx    # 首次启动引导（三选一快速上手）
│   │   ├── CharacterSettings.tsx     # 角色管理 & AI 角色分析
│   │   ├── RelationshipGraph.tsx     # 角色关系图可视化
│   │   ├── RoleplayModal.tsx         # AI 角色扮演弹窗
│   │   ├── RoleplayProfileModal.tsx  # 角色小传预览弹窗
│   │   ├── NovelEventModal.tsx       # 小说事件管理弹窗
│   │   ├── AIContinuation.tsx        # AI 续写面板
│   │   ├── ScriptRenderer.tsx        # 剧本渲染器
│   │   ├── GlobalSearch.tsx          # 全局搜索
│   │   ├── NovelList.tsx             # 小说列表
│   │   ├── IgnoredWordsManager.tsx   # 词典管理（忽略词 + 替换词）
│   │   ├── WordReplacementModal.tsx  # 敏感词替换弹窗
│   │   ├── DiffModal.tsx             # 双文本对比弹窗
│   │   ├── CJKVariantsModal.tsx      # 变体字/半角全角检查弹窗
│   │   ├── PeakHourBanner.tsx        # AI 高峰时段提示横幅
│   │   ├── AudiobookPanel.tsx        # 有声书章节配音编排面板
│   │   ├── AudiobookDraftModal.tsx   # 有声书草稿管理弹窗
│   │   ├── AudiobookAmbienceModal.tsx # 有声书环境音配置弹窗
│   │   ├── SfxLibraryBar.tsx         # 音效库状态条
│   │   ├── SfxSourcePanel.tsx        # 音效源面板
│   │   ├── SfxLibraryManagerModal.tsx # 音效库管理弹窗
│   │   ├── AudioPlayer.tsx           # 通用音频播放器
│   │   ├── ModelLoadPromptModal.tsx  # 模型加载确认弹窗
│   │   ├── ServerFilePickerModal.tsx # 服务器目录导入弹窗（Web 端）
│   │   ├── Modal.tsx                 # 通用弹窗
│   │   ├── ErrorBoundary.tsx         # 全局错误边界
│   │   ├── EmptyState.tsx            # 空状态占位
│   │   ├── Toast.tsx                 # Toast 消息提示组件
│   │   ├── Select.tsx                # 自定义下拉选择组件
│   │   ├── AutoResizeTextarea.tsx    # 自适应文本框
│   │   ├── Icons.tsx                 # Lucide 图标统一封装
│   │   └── config/                   # 设置弹窗子面板
│   │       ├── AITestSection.tsx     # AI 连接测试
│   │       ├── BalanceSection.tsx    # 账户余额查询
│   │       ├── APIUsageSection.tsx   # API 用量统计
│   │       ├── DataManagementSection.tsx  # 数据管理
│   │       ├── PromptSettingsSection.tsx   # 自定义 Prompt 配置
│   │       ├── ProofreadSettingsSection.tsx # 校对设置
│   │       ├── TTSConfigSection.tsx  # TTS 语音配置
│   │       ├── LocalTTSConfigSection.tsx # 本地 Qwen3-TTS 配置
│   │       ├── VoiceDesignTTSConfigSection.tsx # VoiceDesign 配置
│   │       ├── ExternalTTSConfigSection.tsx # 外部 OpenAI 兼容 TTS 配置
│   │       ├── LocalEmotionConfigSection.tsx # 本地情感分析模型配置
│   │       ├── LocalSyncSection.tsx   # 多端同步配置（母本/从端）
│   │       └── ConfirmModal.tsx      # 确认弹窗
│   ├── hooks/
│   │   ├── useAICheck.ts             # AI 校对逻辑（断点续校、批量操作）
│   │   ├── useTTS.ts                 # TTS 情感朗读
│   │   ├── useChapterTitleSuggestion.ts  # AI 章节名推荐
│   │   ├── useReadingProgress.ts     # 阅读进度管理
│   │   ├── useSearch.ts              # 全局搜索逻辑
│   │   ├── useElapsedTime.ts         # 耗时统计
│   │   ├── useAutoResizeTextarea.ts  # 自适应文本框
│   │   ├── useMobile.ts              # 移动端状态管理
│   │   ├── useSwipeGesture.ts        # 移动端滑动手势
│   │   └── useCopyToClipboard.ts     # 复制到剪贴板
│   ├── stores/
│   │   ├── novelStore.ts             # 小说/章节状态
│   │   ├── characterStore.ts         # 角色状态
│   │   ├── roleplayStore.ts          # 角色扮演会话状态
│   │   ├── configStore.ts            # AI / TTS / Prompt 配置状态
│   │   ├── aiConfigStore.ts          # AI 连接配置
│   │   ├── localModelStore.ts        # 本地模型状态（服务检测、模型列表、下载）
│   │   ├── uiStore.ts                # UI 状态（弹窗等）
│   │   ├── proofreadStore.ts         # 校对结果状态
│   │   ├── proofreadMetaStore.ts     # 校对元数据 + 词典（忽略词/替换词）
│   │   ├── appMetaStore.ts           # 应用元数据
│   │   ├── audiobookStore.ts         # 有声书编排状态
│   │   ├── ttsStore.ts               # TTS 播放状态
│   │   ├── readingProgressStore.ts   # 阅读进度状态
│   │   ├── modelLoadPromptStore.ts   # 模型加载弹窗状态
│   │   ├── filePickerStore.ts        # 文件选择器状态（Web 端）
│   │   └── wordReplacementStore.ts   # 敏感词替换状态
│   ├── types/
│   │   └── index.ts                  # TypeScript 类型定义
│   ├── utils/
│   │   ├── aiClient.ts               # AI API 客户端 & Prompt 模板（含 sendChatCompletionAuto 路由）
│   │   ├── chapterSplit.ts           # 章节分割算法（支持分卷）
│   │   ├── epub.ts                   # EPUB 解析与生成
│   │   ├── fileExport.ts             # 文件导出 & 角色检测工具
│   │   ├── ttsService.ts             # TTS 语音合成 & 音频队列
│   │   ├── localTts.ts               # 本地 TTS 服务调用（llama-server / CrispASR）
│   │   ├── githubApi.ts              # GitHub Release API & 镜像源下载
│   │   ├── logger.ts                 # 可开关的日志系统
│   │   ├── secureStorage.ts          # 安全存储工具（AES-GCM）
│   │   ├── novelStorage.ts           # IndexedDB 大文本存储
│   │   ├── concurrent.ts             # 并发工具（信号量/队列）
│   │   ├── textDiff.ts               # 文本差异对比
│   │   ├── textSearch.ts             # 文本搜索
│   │   ├── chapterMatch.ts           # 章节匹配
│   │   ├── decodeText.ts             # 文本编码检测
│   │   ├── normalizeCJK.ts           # 变体字/半角全角处理
│   │   ├── traditionalToSimplified.ts # 简繁转换
│   │   ├── punctuationCheck.ts       # 标点符号检查
│   │   ├── scriptMarkdown.ts         # 剧本 Markdown 解析
│   │   ├── formatters.tsx            # 格式化工具
│   │   ├── globalErrorHandler.ts     # 全局异常捕获与提示
│   │   ├── mobile.ts                 # 移动端判断函数
│   │   ├── notifications.ts          # 系统通知
│   │   ├── androidService.ts         # Android 服务
│   │   ├── characterRoles.ts         # 角色类型中文映射
│   │   ├── id.ts                     # ID 生成
│   │   ├── emotionAnalysis.ts        # 情感标签映射 / 引号切分 / 说话人规则
│   │   ├── localEmotion.ts           # 本地情感模型调用（Rust 命令）
│   │   ├── localEmotionAnalysis.ts   # 离线段落情感分析
│   │   ├── localEndpoint.ts          # 本地服务端点规范化
│   │   ├── localSync.ts              # 多端同步（局域网母本/从端）
│   │   ├── modelLoadGate.ts          # 内置模型加载门控
│   │   ├── audiobook.ts              # 有声书切分与片段合并
│   │   ├── audiobookProjectExport.ts # FCP 7 XML 剪辑工程导出
│   │   ├── sfxLibrary.ts             # 音效库检索与情绪匹配
│   │   ├── proofreadPipeline.ts      # 校对管线编排
│   │   ├── proofreadReport.ts        # 校对报告导出（MD/CSV）
│   │   ├── appBackup.ts              # 数据备份导出与回滚
│   │   └── urlParams.ts              # URL 参数解析
│   ├── App.tsx                       # 主布局（左右三栏 + 移动端 Tab）
│   ├── main.tsx                      # 应用入口文件
│   └── vite-env.d.ts                 # Vite 类型声明
├── src-tauri/                        # Tauri Rust 后端
│   ├── Cargo.toml                    # 依赖配置（reqwest 使用 rustls-tls）
│   ├── tauri.conf.json
│   ├── icons/                        # 各平台应用图标
│   ├── capabilities/                 # 权限配置
│   ├── vendor/candle-core/           # candle 0.11.1 本地补丁（x86 unsafe 修复）
│   └── src/
│       ├── lib.rs                    # Tauri 插件注册与应用入口
│       ├── commands.rs               # Tauri 命令（TTS、校对、LLM 等）
│       ├── local_tts.rs              # 本地 Qwen3-TTS Base 服务管理与合成
│       ├── emotion.rs                # 本地情感分析（candle RoBERTa 推理）
│       ├── voice_design.rs            # VoiceDesign（CrispASR）服务管理与合成
│       ├── main.rs                   # 桌面端入口
│       └── llm/                      # 本地 LLM 推理模块
│           ├── mod.rs                # 模块入口
│           ├── engine.rs             # 推理核心（llama-cpp-2 封装）
│           ├── memory.rs             # 系统资源检测（内存/磁盘）
│           └── model_manager.rs      # 模型列表 / 下载 / 导入 / 扫描
├── public/icons/                     # Web 图标
├── package.json
├── tsconfig.json
├── vite.config.ts
├── CHANGELOG.md
└── README.md
```

## 开发

### 环境要求

- Node.js >= 18
- pnpm（推荐）
- Rust >= 1.77
- Tauri 2 系统依赖（参考 [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/)）
- **本地 LLM 推理（可选）**：`cmake` + C++ 工具链（编译 llama.cpp 所需；Windows ARM64 需 LLVM `clang-cl` + Ninja，并以 `clang-cl` 作为 `CC`/`CXX` 构建）
- **Android 构建（可选）**：Android SDK + NDK + `cargo-ndk`

### 安装依赖

```bash
# 前端依赖
pnpm install

# Rust 依赖（首次需要）
cd src-tauri && cargo build && cd ..
```

### 开发模式

```bash
pnpm tauri dev
```

### 构建发布版

#### 桌面端：默认只构建当前操作系统

`pnpm tauri build` 的 `--target` 缺省值为宿主平台，因此只能产出当前系统的安装包：

| 当前系统 | 产物（`src-tauri/target/release/bundle/`） |
|---------|------------------------------------------|
| macOS | `macos/*.app`、`dmg/*.dmg` |
| Windows | `msi/*.msi`、`nsis/*.exe` |
| Linux | `deb/*.deb`、`appimage/*.AppImage` |

```bash
pnpm tauri build                                                     # 当前平台桌面端（默认不含本地 LLM 推理）
pnpm tauri build -- --features local-llm                             # 当前平台 + 内置模型推理（需 cmake）
pnpm tauri android build --target aarch64 --features local-llm       # Android + 内置模型推理（需 cmake）

# 需要其他平台/架构时显式指定三元组（须已安装对应 rust target 与交叉工具链）
pnpm tauri build --target aarch64-apple-darwin     # macOS Apple Silicon
pnpm tauri build --target x86_64-apple-darwin      # macOS Intel
pnpm tauri build --target x86_64-pc-windows-msvc   # Windows x64
pnpm tauri build --target x86_64-unknown-linux-gnu # Linux x64
pnpm tauri build --target universal-apple-darwin   # macOS 通用包（需同时装 arm64 与 x86_64 target）
```

#### Android 端：`--target` 决定打进包里的 ABI

`--target` 只接受 `aarch64 | armv7 | i686 | x86_64`（**不是** `arm64` / `universal`），它决定本次编译并打包哪些架构的 `.so`：

```bash
pnpm tauri android build --target aarch64   # 真机 arm64（arm64-v8a）
pnpm tauri android build --target armv7     # 真机 32 位 arm（armeabi-v7a）
pnpm tauri android build --target x86_64    # 仅模拟器，真机不会安装
pnpm tauri android build                    # 省略 --target 时编译全部默认架构（最慢，不推荐）
```

注意 `--target` 只影响**包内容**，不影响产物路径：AGP 默认装配 `universal` 风味，因此即使只编译了 arm64，
产物也仍落在 `apk/universal/release/app-universal-release.apk`（文件名中的 `universal` 只是风味名）。
若要让路径与文件名同架构对应，再加 `--split-per-abi`，改用按架构命名的风味：

```bash
pnpm tauri android build --target aarch64 --split-per-abi
# → apk/arm64/release/app-arm64-release.apk（armv7 对应 apk/arm/release/）
```

- **发布推荐按 ABI 分别构建**：`.so` 是 APK 体积的主要来源（arm64 约 8.5 MB、armv7 约 5.6 MB），
  多架构打进同一个包会成倍增大体积。实测：仅 arm64 的 APK ≈ 11 MB / AAB ≈ 7 MB；
  同时含 arm64-v8a + armeabi-v7a 的 universal 包 APK ≈ 16.6 MB。
- universal 风味的默认 ABI 列表只保留真机 ABI（`arm64-v8a` + `armeabi-v7a`），`x86` / `x86_64` 仅供模拟器，已移出默认列表。
- Android 产物位置：`src-tauri/gen/android/app/build/outputs/` 下的 `apk/<风味>/release/` 与 `bundle/<风味>Release/`。

正式发版（签名 + 逐字节可复现）请改用下方「发布签名与可复现打包」中的 `pnpm run build:release`，
该脚本与 CI 都已固定加上 `--split-per-abi`，产物会落到 `apk/<abi>/release/` 并按实际架构命名。

### 打包 Debug 包

调试布局、定位运行时问题（如移动端 UI、WebView 渲染）时，打 **debug 包** 更高效：
包含完整符号信息、不做代码混淆，且 Android debug 包会自动启用 WebView 远程调试
（可用 Chrome `chrome://inspect` 检查 DOM / 样式 / Console）。

#### 桌面端 Debug

```bash
pnpm tauri build --debug                             # 当前平台桌面 debug 包（默认不含本地 LLM 推理）
pnpm tauri build --debug --features local-llm        # 含内置模型推理（需 cmake）
```

产物位于 `src-tauri/target/debug/bundle/`，结构与 release 一致（`macos/`、`dmg/`、`nsis/`、`deb/` 等）。
debug 包体积较大、启动较慢，仅供自测，不要分发给用户。

#### Android Debug

> 前置：已按 Tauri 官方文档完成 Android 环境配置（Android Studio + SDK + NDK + Rust `aarch64-linux-android` target）。

Android 交叉编译 `gemm-f16`（candle 矩阵乘法库）需要 ARM `fullfp16` 指令集支持，
默认 target 不含该特性会报 `instruction requires: fullfp16`。构建时显式带上 `target-feature=+fp16`：

```bash
export ANDROID_HOME="$HOME/Library/Android/sdk"
export NDK_HOME="$ANDROID_HOME/ndk/29.0.13846066"   # 换成本机实际安装的 NDK 版本
export PATH="$ANDROID_HOME/platform-tools:$PATH"
export RUSTFLAGS="-C target-feature=+fp16"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C target-feature=+fp16"

# 真机 arm64（推荐，覆盖绝大多数手机/平板）
pnpm tauri android build --debug --target aarch64
# 真机 arm64 + 内置模型推理（llama.cpp，首次编译较慢）
pnpm tauri android build --debug --target aarch64 --features local-llm
# 真机 32 位 arm
pnpm tauri android build --debug --target armv7
# 模拟器（仅 x86_64 模拟器）
pnpm tauri android build --debug --target x86_64
```

产物位置：`src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`
（debug 包默认走 `universal` 风味，文件名中的 `universal` 只是风味名，包内容由 `--target` 决定）。

安装到设备：

```bash
# 首次安装或设备上已存在签名一致的 debug 包时
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk

# 若设备上装的是 release 包，签名不一致会报 INSTALL_FAILED_UPDATE_INCOMPATIBLE，需先卸载再装
adb uninstall cn.helilab.proofreader
adb install src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk

# 启动应用
adb shell am start -n cn.helilab.proofreader/.MainActivity
```

> 卸载会清空应用本地数据（小说库、配置等）。如需保留数据，可在卸载前用应用内「导出全部数据」备份，
> 或对 release 包改用同一份 keystore 打 debug 包（不推荐，会污染 release 签名）。

**WebView 远程调试**：debug 包已在 `MainActivity` 中通过 `WebView.setWebContentsDebuggingEnabled(true)`
启用调试（release 包不启用）。连接设备后：

```bash
# 转发调试端口到本机
adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>
# 查看 <pid>：adb shell "cat /proc/net/unix | grep devtools"
```

然后在电脑 Chrome 打开 `chrome://inspect`，即可看到目标 WebView，点击 inspect 进入 DevTools
检查 DOM、计算样式、Console 日志与网络请求。

### Docker 容器部署

提供 Linux 运行容器（Xvfb + x11vnc + noVNC 网页访问），默认编译内置 llama.cpp 推理，数据通过命名卷持久化：

```bash
docker compose up -d --build
# 打开 http://127.0.0.1:6080/vnc.html?autoconnect=true&resize=scale
```

完整说明（推理配置、数据备份、反向代理、安全与排障）见 [DOCKER.md](DOCKER.md)。

### 测试

```bash
pnpm test          # 前端单元测试（Vitest）
cargo test --manifest-path src-tauri/Cargo.toml   # Rust 单元测试
```

### 本地 LLM 推理说明

- `local-llm` feature 默认关闭（保证标准安装包体积与 CI 速度），启用后会编译 llama.cpp，首次耗时较长
- macOS 启用 Metal GPU 加速；Linux / Windows 自动回退 CPU 推理
- Windows ARM64 使用 `clang-cl` + Ninja 编译 llama.cpp 以绕开 llama.cpp 对 MSVC ARM 的限制，并禁用 OpenMP（无需额外分发 `libomp140.aarch64.dll`）
- Android 端依赖 llama-cpp-sys 自带的 NDK 交叉编译支持（自动探测 `ANDROID_NDK`、按 ABI 映射工具链、自动关闭 OpenMP），
  通过 `pnpm tauri android build --target aarch64 --features local-llm` 构建；Android 使用 `android-static-stdcxx`
  静态链接 libc++，避免 APK 缺 `libc++_shared.so` 导致运行时加载失败
- 安卓端模型推荐统一限制在 ≤2GB 的轻量模型（`chinese-text-correction-1.5b-q4_k_m`），不按总内存放行 4GB 级模型
- 内置模型运行时通过 Tauri Command 调用，无需额外进程
- HTTP 客户端使用 `rustls-tls`（纯 Rust TLS 实现），避免 Android 交叉编译时找不到 OpenSSL

### 发布签名与可复现打包

> 完整说明见 [`docs/RELEASE_SIGNING.md`](docs/RELEASE_SIGNING.md)；
> 各平台 keystore / 证书 / 密钥的**生产步骤与 GitHub Secrets 生成引导**见该文档第 4 节。

本项目区分两种「配置」：应用内 AI 配置（API Key 等，用户数据），以及**打包发布配置**
（keystore / 代码签名证书 / updater 密钥）。后者由 `signing.config.json` 统一定义。

```bash
# 1. 交互式配置引导：生成 Android keystore、配置 macOS/Windows 签名、生成 updater 密钥
pnpm run setup:signing

# 2. 自检（版本号跨文件一致性、keystore、Gradle 补丁、updater 公钥）
pnpm run signing:check

# 3. 查看还缺哪些 Secret，以及每个缺失项的「去哪拿 + 写入命令」
pnpm run secrets:status

# 4. 把签名材料写入 GitHub Secrets（需要 gh CLI 已登录）
gh secret set -f .signing/github-secrets.env   # 向导已汇总成 dotenv
bash scripts/ci/push-secrets.sh                # 等价的兜底脚本

# 5. 可复现构建 + 生成产物清单（Android 架构取值同 --target：aarch64 / armv7 / x86_64）
pnpm run build:release -- --android --android-arch=aarch64

# 6. 跨机器/跨次比对产物是否逐字节一致
pnpm run verify:reproducible -- --expected=a.json --actual=b.json
```

核心约定：

- **同一 `configKey`（`signing.config.json` 的内容指纹）+ 同一套签名 key + 同一工具链 ⇒ 产物逐字节一致。**
- 产物不包含任何私钥；签名材料只存在于 `.signing/`（已 gitignore）与 CI Secrets 中。
- 每次构建都会生成 `release-manifest-*.json`，记录每个产物的 sha256、签名证书指纹与工具链指纹。
- Android APK 在打包后会被归一化时间戳并用同一 keystore 重签名，因此可做到**逐字节一致**
  （已由 `Verify Reproducible Build` workflow 在两台不同 runner 上实证）。
- 工具链由 `rust-toolchain.toml`、`pnpm-lock.yaml` 与 `package.json` 固定；`tauri CLI`
  使用 `pnpm tauri`（lockfile 版本）而非 `cargo install` 的最新版。

## 使用流程

1. **启动应用** → 首次启动弹出三选一引导（云端 API / 本地 Ollama / 下载内置模型），可直接跳过
2. **导入小说** → 点击左上角「导入」选择 TXT / EPUB 文件，自动识别章节和分卷
3. **配置 AI** → 打开设置 → 「AI 模型」标签，三选一模型来源：
   - 云端 API：选择提供商（OpenAI / DeepSeek 等），填入 API Key
   - 本地服务：填入 Ollama / LM Studio 地址（自动规范化路径后缀）
   - 内置模型：下载预置 1.5B 纠错模型，或导入自定义 `.gguf`
4. **校对** → 选择段落/章节模式，点击「开始校对」，问题段落自动高亮；中断后可断点续校
5. **修改** → 在右侧查看错误列表，点击「采纳修改」应用到原文，支持批量采纳
6. **词典** → 管理忽略词（避免误报）与替换词（统一术语），支持全文批量替换
7. **角色分析** → 进入角色设置，使用 AI 自动分析整本小说的人物和关系
8. **角色扮演** → 点击顶部「角色扮演」按钮，选择角色与小说中的角色沉浸式对话
9. **剧本转换** → 切换到「剧本转换」标签，输入改编指令，点击「开始转换」
10. **TTS 朗读** → 在剧本或阅读模式中，开启 TTS 情感朗读，享受 AI 配音
11. **导出** → 校对完成后导出为 TXT 或 EPUB 电子书

## AI 接口兼容性

### 云端 API（OpenAI Chat Completions 兼容）

- OpenAI（GPT-4o / GPT-4o-mini）
- DeepSeek（DeepSeek-V4 / DeepSeek-R1）
- 通义千问（Qwen-Max / Qwen-Plus）
- SiliconFlow
- Xiaomi Mimo
- 任何 OpenAI 兼容接口

### 本地外部服务

- **Ollama** — 自动检测 `GET /api/tags`
- **LM Studio** — 兼容旧版 `GET /v1/models` 与新版 `GET /api/v1/models` REST API，支持可选 API Key 鉴权
- **vLLM** — 通过 `GET /v1/models` 检测

### 内置模型（Rust 原生推理）

- 基于 llama-cpp-2 的 GGUF 模型加载
- 预置 `QuantFactory/chinese-text-correction-1.5b`（Q4_K_M 量化）
- 支持任意符合 GGUF 格式的本地模型导入

## 致谢 (Credits)

### 开发致谢

本项目通过 TRAE AI 编程工具开发，主要使用以下大模型进行代码生成、调试和优化（排名不分先后）：

- **TRAE** — AI 编程助手，基于 Claude 系列模型提供代码生成、重构、调试等全方位开发支持
- **DeepSeek** — DeepSeek 系列模型用于复杂逻辑实现、代码审查与优化
- **Xiaomi MiClaw** — 手机端 AI 编程助手，初始版本由 MiClaw 完成开发

### 功能模型支持

本项目运行时支持的 AI 大模型（排名不分先后）：

- **OpenAI** — GPT-4o / GPT-4o-mini 用于 AI 校对、角色分析、剧本转换等核心功能
- **DeepSeek** — DeepSeek-V4 / DeepSeek-R1 用于校对与文本分析
- **通义千问 (Alibaba Cloud)** — Qwen-Max / Qwen-Plus 用于校对与角色分析
- **SiliconFlow** — 提供多模型聚合 API 服务
- **Xiaomi Mimo** — Mimo TTS 模型用于情感朗读与角色音色设计
- **LM Studio** — 本地模型运行与调试
- **Ollama** — 本地模型便捷部署与测试
- **vLLM** — 高性能推理引擎，为部分 API 网关提供后端支持
- **llama.cpp** — 高性能 GGUF 模型推理引擎，为内置模型提供本地推理能力
- **QuantFactory** — `chinese-text-correction-1.5b` GGUF 量化模型，专为中文文本纠错优化

感谢上述团队与社区提供的优质模型和服务，使本项目得以实现多样化的 AI 功能。

## 更新日志

查看 [CHANGELOG.md](CHANGELOG.md) 获取详细的版本更新记录。
