# Proof Reader Changelog

## v0.28.1 (2027-01-02)

### 新增

- **头像 / 封面生成新增 Nightmare 服务商**：设置 → 角色头像新增 Nightmare 选项，默认地址 `http://127.0.0.1:8820`，需填写手机 Nightmare「设置 → 高级 → API」中的令牌；模型改为从 `GET /models` 动态读取的可选下拉项（自动过滤 Wan 视频模型，可手动刷新，并提供「自动选择」使用第一个可用图像模型）；服务地址支持直接粘贴完整 API 链接（如 `http://192.168.31.11:8820/models?token=xxx`），自动提取根地址并把 `token` 参数回填到令牌输入框。生成时先读取 `/models` 并过滤 Wan 视频模型，再提交 `/run`：有参考图走 `img2img`（携带参考图 base64 与去噪强度），否则走 `txt2img`；SDXL / SDXL Swap / Anima 固定画布模型自动将宽高换算为最近 `aspect`（1:1、3:4、2:3、16:9 等），其余模型直接传宽高；随后携带令牌下载 `results[].url` 图片。`avatar_http_request` 与 Web RPC 新增 `authorization` 参数以支持 `Authorization: Bearer` 认证，测试连接会校验令牌并统计已安装图像模型数量；网页版需在 Nightmare 中开启「允许浏览器页面」放行跨域请求（`types/index.ts`、`avatarConfigStore.ts`、`avatarGenerator.ts`、`AvatarSettingsSection.tsx`、`AvatarGenerateModal.tsx`、`CoverGenerateModal.tsx`、`avatar.css`、`avatar.rs`、`web/rpc.rs`、`avatarGenerator.test.ts`）。
- **新增模型类型标签与统一能力档案**：Rust 模型元数据新增 `model_type`（`general` 通用 / `correction` 纠错专用），预置模型按实际用途标注，导入模型按文件名推断，本地模型配置支持按模型记录手动覆盖标签；前端新增 `modelProfile.ts` 统一解析模型档案（类型来源、提示格式、是否支持通用任务、是否允许自定义校对 Prompt、分块上限）。本地模型设置中外部模型与内置模型均新增「模型类型」选择与当前识别提示，导入模型列表展示类型徽章，校对工具条模型提示补充模型类型；纠错专用模型自动改用固定原生「文本纠错：\n原文」格式、忽略自定义校对 Prompt，并在角色扮演等通用功能中给出明确的不支持提示而不是返回异常内容（`model_manager.rs`、`types/index.ts`、`localModelStore.ts`、`modelProfile.ts`、`aiClient.ts`、`useAICheck.ts`、`LocalModelSettings.tsx`、`ProofreadPanel.tsx`、`modelProfile.test.ts`、`aiClient.test.ts`）。

### 优化

- **大事记事件配图改为标题+内容提示词并压缩参考图至 512px**：生成事件配图时提示词改为以「大事记标题 + 大事记内容」为核心（仍保留封面画风基底与竖版 3:4 构图约束）；选取到的角色参考图在提交前统一按比例压缩到长边 512px 的 JPEG data URL（不改动角色原图），降低图生图请求体积与耗时（`eventIllustration.ts`、`avatarGenerator.ts`、`eventIllustration.test.ts`）。
- **大事记配图改为竖版 3:4 与左图右文卡片布局**：事件配图生成比例从横版 3:2 改为竖版 3:4（提示词、负面提示词、请求尺寸同步调整为 512×680，输出仍按 512px 长边压缩）；事件卡片标题栏下方改为左侧竖版配图（桌面 128px、移动端 104px）、右侧显示章节/时间等段信息与事件内容及角色标签；「生成/重新生成配图」「清除配图」与编辑、删除按钮统一移到底部操作栏（`eventIllustration.ts`、`NovelEventModal.tsx`、`event.css`、`eventIllustration.test.ts`）。
- **大事记配图双写落盘到独立图片文件**：事件配图在保留事件 JSON 内 data URL 的同时，新增双写副本 `characters/<novelId>/大事记-<eventId>.<jpg|png|webp>`；保存/替换配图写入文件、清除配图或删除事件清理文件，批量重排不重复写入未变化图片，清空小说数据与清理失效小说时删除对应文件；手动「落盘到内置存储」同步所有事件配图并计入数量；封面/角色/事件图路径统一加入备份校验白名单；写入失败时提示「配图已保存到数据，但图片文件落盘失败」，页面隐藏/卸载前刷新待写队列（`characterImageStorage.ts`、`characterStore.ts`、`storeDiskRegistry.ts`、`appBackup.ts`、`NovelEventModal.tsx` 及对应测试）。
- **修复事件配图几乎复刻角色参考图**：事件配图图生图此前未传去噪强度，沿用默认 `0.6`，且提示词含 portrait 描述，导致画面被角色头像强烈拉回人像/参考图；新增 `EVENT_IMAGE_REFERENCE_DENOISE = 0.9`，使用参考图时显式提高重绘强度，并将构图提示改为竖版全场景中远景、负面提示排除单人肖像/头像/面部特写，让事件图按场景重新生成同时保留人物特征（`eventIllustration.ts`、`eventIllustration.test.ts`）。
- **多角色事件配图支持确认参考角色**：大事记涉及多个角色且存在可用角色图时，点击「生成配图」先弹出参考角色选择弹窗（展示候选角色头像与身份信息，可取消），确认后才发送生成请求；被选角色作为图生图参考图推送，其余涉及角色（含无可用图片的角色）自动以性别/年龄/外貌/身份文字描述补充进提示词协助生成；单选或全部无图时保持直接生成（`NovelEventModal.tsx`、`eventIllustration.ts`、`event.css`、`eventIllustration.test.ts`）。
- **大事记配图支持预览确认保存、替换与清除**：生成完成不再直接写入事件，先弹出「确认保存事件配图」预览弹窗，可选择「保存并使用 / 保存并替换」「重新生成」或「放弃」；放弃时保留原配图（若有），重新生成期间禁用关闭弹窗避免状态错乱；已有配图的事件条目新增「清除配图」按钮与二次确认，确认后从事件中移除已保存配图且不可恢复；事件配图提示文案同步说明新流程（`NovelEventModal.tsx`、`event.css`）。
- **封面生成新增 AI 优化提示词按钮**：正向提示词上方新增「AI 生成提示词」按钮，点击后由 AI 结合小说名称/作者/题材标签/世界观概述、封面画风基底、用户补充意图与选中参考角色信息，重新构思封面画面并生成更精准的英文生图提示词回填输入框（保留书名与作者署名排版约束）；系统提示词明确禁止逐句翻译，要求先提炼决定性画面定格再转化为镜头/光影/材质等视觉短语，创作调用使用 0.75 温度避免低温直译；默认拼接的提示词不再发给 AI，仅当用户手动修改提示词时才作为补充意图传入；系统提示词与用户提示词均明确约束书名、作者署名及「©作者：」格式必须逐字保留中文原文、严禁翻译/音译/改写，并在 AI 返回结果缺失原文时自动补回书名与作者原文排版约束作为兜底。支持云端 API 与本地模型路由，生成中禁用表单与图片生成，关闭弹窗自动中断请求（`aiClient.ts`、`CoverGenerateModal.tsx`、`avatar.css`、`aiClient.test.ts`、`CoverGenerateModal.test.tsx`）。
- **封面参考图去噪强度提高至 0.95**：封面使用角色头像作参考时，`COVER_REF_DENOISE` 由 0.9 调整为 0.95，进一步加强场景与构图重绘、弱化对参考头像的复刻；ComfyUI / LocalDream / Nightmare 三个服务统一生效，界面提示同步显示 95%（`CoverGenerateModal.tsx`、`CoverGenerateModal.test.tsx`）。

### 修复

- **修复 Nightmare 渲染中返回 409 直接导致配图/头像/封面生成失败**：`POST /run` 收到 409（`already rendering (api)` / 手机端正在渲染）时不再立即报错，而是先尝试接上已有生成：本应用有同参数生成进行中或刚完成时直接复用其结果、不重复提交；本应用有其他生成进行中时等待其结束再重新提交；无本应用任务占用时轮询 `GET /info` 的 `busy` 状态（等待期间持续提示已等待秒数），空闲后自动重试本次 `/run` 并下载结果，整体仍受 Nightmare 超时上限约束（`avatarGenerator.ts`、`avatarGenerator.test.ts`）。
- **修复封面提示词携带未选中角色信息**：此前只要世界观概述中提及多个角色，生成封面时提示词会把所有提及角色都拼接进去，且改选参考角色或不使用参考图时提示词不会同步更新。现改为未选择参考角色时提示词只包含小说名称、作者、类别（标签）与世界观概述信息，不携带任何角色描述；选择角色后额外携带且仅携带该选中角色的姓名、性别与档案特征（外貌/年龄/身份），切换或取消参考角色时只替换/移除提示词中的角色片段，保留用户对提示词其余内容的手动编辑（`avatarGenerator.ts`、`CoverGenerateModal.tsx`、`avatarGenerator.test.ts`、`CoverGenerateModal.test.tsx`）。
- **修复内置纠错模型（chinese-text-correction 等）校对大面积报「网络错误 / AI 返回内容无法解析」**：此类微调模型训练格式为单轮 user「文本纠错：\n原文」且不带 system 指令，此前被统一塞入通用系统提示词导致模型直接结束生成或输出异常；现按模型家族（`family === "correction"` 或模型标识匹配）自动切换为原生「文本纠错：\n原文」单轮消息，不再在 `callBuiltinChat` 内覆盖上层提示词，通用内置模型（如 Qwen3-14B）保持原有纠错指令（`useAICheck.ts`、`aiClient.ts`）（[#2](https://github.com/HegeKen/novel-proofreader/issues/2)）。
- **修复主界面工具条在本地内置/本地服务模式下显示「未配置模型」**：校对工具条模型标签改为按当前模型来源展示，内置模型显示已加载模型名称、本地服务显示外部模型与服务地址，云端模式才读取 `aiConfig.model`；本地模式下不再误触发云端谷时提示（`ProofreadPanel.tsx`）（[#2](https://github.com/HegeKen/novel-proofreader/issues/2)）。
- **修复本地推理忽略自定义校对 Prompt**：单段落校对在本地内置/本地服务模式下，若用户将校对 Prompt 改为非默认值则优先使用自定义 Prompt，未自定义时继续使用本地简化 Prompt；内置通用模型的自定义 Prompt 直接按原消息发送，不再被内置纠错模板覆盖（`useAICheck.ts`、`aiClient.ts`）（[#2](https://github.com/HegeKen/novel-proofreader/issues/2)）。
- **修复日志持续告警「Not in Tauri environment」**：`fileExport` 与 `characterConfigStorage` 的 Tauri 环境判断改用 Tauri 2 的 `__TAURI_INTERNALS__` 检测，避免桌面端误判为非 Tauri 环境跳过小说目录初始化（`fileExport.ts`、`characterConfigStorage.ts`）（[#2](https://github.com/HegeKen/novel-proofreader/issues/2)）。
- **修复强制退出后校对段落永久卡在「检测中」且重新开始丢进度**：应用启动恢复数据后统一将残留 `checking` 状态复位为 `pending`；修复取消/中断时重置检测中状态误用章节裸 ID 导致结果键（`小说ID:章节ID`）不匹配的问题；点击「开始校对」时按当前章节已有结果从首个未完成段落续校，并在续校时保留已完成段落的错误结果，不再整章重跑或丢失已检出的错误（`proofreadStore.ts`、`App.tsx`、`useAICheck.ts`、`ProofreadPanel.tsx`）（[#2](https://github.com/HegeKen/novel-proofreader/issues/2)）。
- **修复校对进度可能超过 100% 与问题计数和显示段落不一致**：此前进度把空行占位结果计入「已检测」，导致 18 个非空段落显示为「已检测 37/18 206%」，问题总数也会统计到未显示的占位/重复结果；现进度与问题数统一按实际显示的非空段落统计。同时规范化校对结果存储：数组下标与 `paragraphIndex` 强制对齐并按段落去重（后者覆盖前者），应用启动清理时修复历史错位/重复数据，更新结果不再因压缩数组下标与原始段落索引不一致产生重复条目（`ProofreadPanel.tsx`、`proofreadStore.ts`、`proofreadStore.test.ts`）（[#2](https://github.com/HegeKen/novel-proofreader/issues/2)）。
- **修复内置推理引擎多字节字符解码丢 token 问题**：生成循环此前遇到非完整 UTF-8 字节回退 token 时直接 `continue` 跳过，既不输出也不调用 `ctx.decode` 推进 KV 缓存，导致后续 logits 过期、输出乱码或空内容；现改为缓存不完整字节等待后续 token 拼接，并保证每个采样 token 都推进解码（`src-tauri/src/llm/engine.rs`）（[#2](https://github.com/HegeKen/novel-proofreader/issues/2)）。
- **优化内置纠错模型长段落推理稳定性**：Rust 原生采样器增加轻微重复惩罚（`penalties` 128 / 1.08）抑制 1.5B 纠错模型在长文本上复读死循环；前端对纠错模型超过 220 字的段落按句末标点分块逐段推理后拼接，单块空输出自动重试一次、仍为空则保留原文，避免截断或整段被判解析失败（`src-tauri/src/llm/engine.rs`、`src/utils/aiClient.ts`、`src/utils/__tests__/aiClient.test.ts`）（[#2](https://github.com/HegeKen/novel-proofreader/issues/2)）。

## v0.28.0 (2026-12-28)

### 新增

- **新增 Windows ARM64 本地 LLM Release 构建**：主 Release（`build.yml` 桌面矩阵）与独立 Windows 工作流（`windows.yml`）的 `local-llm` 构建均覆盖 `aarch64-pc-windows-msvc`，使用 `clang-cl` + Ninja 编译 llama.cpp 并启用 `/EHsc`；Cargo 仅对 Windows ARM64 的 `llama-cpp-2` 禁用 OpenMP（保留 `common`），避免运行时依赖 `libomp140.aarch64.dll`，其他平台特性不变。产物沿用 `-local-llm` 后缀与清单，继续进入现有 Release 汇总流程（`Cargo.toml`、`build.yml`、`windows.yml`）。
- **LocalDream 生成进度流式显示**：解析 LocalDream `/generate` 的 `text/event-stream` 响应，实时读取 `progress` 事件（`step`/`total_steps`）并展示为「3/20 步」文字与进度条，`complete` 原始 RGB 结果与 `error`/非流式 JSON 错误体保持兼容；Web 端用 fetch 流式读取增量解析 SSE，桌面/移动端及 Web RPC 新增 Rust 命令 `avatar_http_stream` 逐块读取响应并通过 `avatar-progress` 事件（带 `requestId` 过滤）回传步数，仅返回 `complete` 载荷避免整段 SSE 缓冲；头像与封面生成弹窗均显示进度条（`avatarGenerator.ts`、`AvatarGenerateModal.tsx`、`CoverGenerateModal.tsx`、`avatar.css`、`avatar.rs`、`lib.rs`、`web/rpc.rs`、`avatarGenerator.test.ts`）。
- **角色头像支持从本地导入**：编辑角色与新建角色表单的头像区新增「导入图片」按钮及「导入为」画面类型选择（头像 / 半身照 / 全身照 / 三视图），支持 JPG / PNG / WebP / GIF / BMP（≤12MB）；新增 `avatarImport.ts` 将导入图片按原始比例保留分辨率（上限 2048，透明底铺白）转为 JPEG data URL，未超限的 JPEG 直接沿用原始字节，与 AI 生成头像输出格式一致，导入后自动写入当前头像与对应 `avatarShots`，可复用原有按小说/角色落盘、后续图生图参考及事件/封面配图链路。抽出共用 `CharacterAvatarEditor.tsx` 供新建与编辑表单复用，并补充工具与组件测试（`avatarImport.ts`、`CharacterAvatarEditor.tsx`、`CharacterEditForm.tsx`、`CharacterSettings.tsx`、`character.css`、`avatarImport.test.ts`、`CharacterAvatarEditor.test.tsx`）。
- **大事记事件配图生成**：每条大事记操作区新增带文字标签的「生成配图 / 重新生成配图」按钮（原为无文字的星光图标按钮，难以发现），按事件描述与涉及角色外貌拼接提示词生成横版场景插图，并优先使用涉及角色已生成的全身/半身/头像作为图生图参考以保持一致；结果随大事记持久化并嵌入 EPUB 附录（`NovelEventModal.tsx`、`eventIllustration.ts`、`event.css`）
- **角色头像生成（远程 ComfyUI / LocalDream）**：
  - 设置弹窗新增「角色头像」标签页（`config/AvatarSettingsSection.tsx`），支持选择 ComfyUI 或 LocalDream 服务、填写服务地址并测试连接；可配置画风/反向提示词、宽高、步数、CFG、固定种子。ComfyUI 支持填写 Checkpoint 名称或不使用模板时的自动选模型，也支持粘贴 API 格式自定义工作流 JSON（占位符 `{{prompt}}` `{{negative_prompt}}` `{{seed}}` `{{width}}` `{{height}}` `{{steps}}` `{{cfg}}` `{{checkpoint}}`）；LocalDream 支持调度器与 SDXL NPU 宽高比
  - 新增 `AvatarGenerateModal.tsx`：按角色档案自动生成提示词并可临时编辑、指定种子，展示生成状态与耗时，生成结果预览后可「重新生成」或「使用这张头像」
  - 角色编辑表单新增「角色头像」区块：预览、AI 生成、移除头像；`CharacterInfo` 新增 `avatar` 字段持久化 256×256 JPEG data URL，`CharacterAvatar` 优先展示头像图片，未设置时回退姓氏首字
  - 新增 `utils/avatarGenerator.ts` 负责 ComfyUI（提交 `/prompt`、轮询 `/history`、下载 `/view`）与 LocalDream（`/generate` SSE，原始 RGB 转图片）协议编排、提示词拼接与居中裁剪压缩；新增 `avatarConfigStore` 持久化配置
  - 新增 Rust 命令 `avatar_http_request`（`src-tauri/src/avatar.rs`）并接入 Web RPC，绕过 WebView CORS 访问局域网 ComfyUI / LocalDream，Web 构建仍走浏览器 fetch
- **头像生成改为拟真写真并支持全身照 / 三视图**：默认风格提示词与反向提示词回归真人写实（`photorealistic ... real person`，反向排除 `anime / cartoon / illustration / 3d render` 等），旧版动漫风默认前缀在配置合并时自动迁移。新增画面类型「头像 / 半身照 / 全身照 / 三视图」（`AvatarShotType`），生成时自动追加构图描述与排除项并按类型换算宽高（1:1 / 3:4 / 2:3 / 16:9）；设置页可设默认画面类型、基准尺寸并实时预览换算结果，LocalDream 宽高比随画面类型自动传递；生成结果改为按原始比例缩放保存（长边 384 JPEG，不再强制裁成方形），弹窗预览与角色编辑表单预览完整展示全身照与三视图
- **生成的角色头像全场景生效**：修复其余仍用姓氏首字渲染头像的位置，统一改用 `CharacterAvatar`：角色关系管理列表小头像、角色扮演个人主页大头像、剧本对话头像、剧本「正在朗读」徽标；阅读模式朗读播放条的说话人新增角色头像（按名字/别名匹配当前小说角色）；关系图谱节点在角色有头像时以圆形头像图片展示，名字移到节点下方并加描边保证可读，未设置头像时保持原首字/名字样式
- **支持生成小说封面并在小说列表展示**：小说信息页封面操作区新增「AI 生成封面」，新增 `CoverGenerateModal.tsx` 复用 ComfyUI / LocalDream 配置，按世界观概述/标签拼接封面提示词（`buildCoverPrompt`），不再将小说简介放入封面；自动从世界观概述中识别提及的角色（姓名或别称），默认选取其已生成头像（全身 > 半身 > 头像 > 三视图）作为图生图参考（去噪 90%，可切换角色或关闭参考），并把角色外貌描述一并写入提示词；提示词明确约定在封面上方以醒目书名排版小说名、下方以较小字体排版作者名（含「作者：xxx」），固定 2:3 竖版并预留上下文字版面；生成封面时自动剔除基础反向词中 `text/typography/title` 等会压制文字的条目，改为排除水印、Logo、边框与乱码/错字字符。封面按 `resolveCoverDimensions` 换算（基准尺寸 × 3:2），输出压缩为不超过 360×520 的 JPEG；应用后立即写入小说元数据 `cover` 并提示保存成功，小说列表卡片展示生成后的封面。设置页新增「小说封面风格提示词」配置项（`coverStylePrompt`），`avatarGenerator.ts` 抽出通用 `generateImage` 供头像与封面共用
- **小说列表名称支持长文本换行**：小说卡片名称去掉单行省略截断，超长时直接换行完整显示；卡片保留封面、作者、字数、时间等信息，不展示简介
- **小说信息名称与简介完整换行显示**：小说设置「小说信息」页的名称输入改为自动增高多行输入（`AutoResizeTextarea`，不支持回车换行但超长书名自动换行），简介输入改为随内容自动增高、取消固定高度与内部滚动截断，超长名称/简介直接换行完整展示（`NovelInfoSection.tsx`、`character.css`）
- **角色头像生成新增图生图模式**：角色任一画面类型（头像/半身照/全身照/三视图）生成完毕后，其余画面类型自动切换为图生图，以已生成照片为参考保持人物外观与服饰一致；生成弹窗显示「图生图模式 · 参考图」提示与缩略图，切换画面类型时清空旧结果避免误用。`CharacterInfo.avatarShots` 记录各画面类型已生成图，应用结果时写入并在移除头像时清空。ComfyUI 先通过 `/upload/image` 上传参考图，内置工作流改为 `LoadImage` + `ImageScale` + `VAEEncode` + `KSampler(denoise=0.6)`，自定义模板可新增 `{{image}}` / `{{denoise}}` 占位符（缺少任一占位符时回退内置图生图工作流）；LocalDream 请求附带 `image`（参考图 base64）与 `denoise_strength`。Rust 代理 `avatar_http_request` 新增 `body_base64` / `content_type` 参数并经 RPC 透传，支持 multipart 二进制上传（`avatarGenerator.ts`、`AvatarGenerateModal.tsx`、`CharacterEditForm.tsx`、`types/index.ts`、`avatar.rs`、`rpc.rs`、`avatar.css`、`AvatarSettingsSection.tsx`）
- **头像照片支持点击放大预览**：新增 `AvatarLightbox.tsx` 大图预览弹窗（`Dialog` xl 档，完整显示原始比例图片，点击遮罩或 Esc 关闭）；`CharacterAvatar` 在无其他点击用途时支持点击放大并阻止触发外层卡片/按钮点击（角色信息、关系列表、阅读模式 TTS 说话角色、角色扮演个人资料页、剧本朗读徽标、编辑表单预览等复用该组件的位置自动生效）；存在主要业务操作时优先执行业务点击，关系图谱 SVG 节点及其头像统一用于展开人物关系。头像生成弹窗的预览图与图生图参考图缩略图也可点击放大（`CharacterAvatar.tsx`、`AvatarLightbox.tsx`、`RelationshipGraph.tsx`、`AvatarGenerateModal.tsx`、`avatar.css`、`character.css`、`event.css`、`CharacterAvatar.test.tsx`）

### 修复

- **修复头像服务配置无法持久化与默认地址错误**：将头像配置 Store（`novel-proofreader-avatar-config`）注册进原生端磁盘落盘路径 `config/avatar-config.json` 及启动恢复注册表，修复服务地址、步数、CFG、基准尺寸等修改在重启应用后丢失的问题，并在设置页注明修改实时自动保存；切换服务类型时若当前地址为空或仍是默认地址，ComfyUI 自动填 `http://127.0.0.1:8188`、LocalDream 自动填 `http://127.0.0.1:8081`，用户自定义的远程地址保持不变；历史配置中 LocalDream 仍为 8188 默认地址的情况在读取时自动迁移为 8081（`avatarConfigStore.ts`、`diskPersistence.ts`、`storeDiskRegistry.ts`、`AvatarSettingsSection.tsx`、`avatarGenerator.ts`）
- **修复大事记弹窗触发 `react-hooks/set-state-in-effect`**：非当前小说章节的异步结果改为携带小说 ID 派生，移除 effect 内同步清空状态，切换目标小说时也不会复用上一本小说的章节（`NovelEventModal.tsx`）。
- **修复原生端重启后云端 AI 模型配置丢失并持续提示「请先在设置中配置AI模型」**：原生端改用磁盘独占读写后，persist 水合早于磁盘恢复，`aiConfig` 从 `config/ai-config.json` 恢复时 `apiKey` 为脱敏后的空值，`onRehydrateStorage` 回填又被随后的磁盘恢复覆盖，导致重启后校对、角色分析等请求均判定未配置模型。现将安全存储回填逻辑抽为 `restoreApiKeysFromSecureStorage`，在 `restoreAllStoresFromDisk` 恢复完成后再次执行，将各提供商 API Key 回填到 `apiKeyMap` 与当前配置的 `apiKey`（`aiConfigStore.ts`、`storeDiskRegistry.ts`）。
- **修复非当前小说的大事记分析误用当前小说内容**：从小说列表齿轮进入另一本小说的设置后，大事记弹窗此前直接读取 `novelStore.chapters`（始终为当前选中的小说），导致 AI 生成/补全分析的是当前选中的小说而非设置中的小说；现改为按 `novelId` 判断，目标小说不是当前选中小说时读取其全文（内存缺失时回退存储）并切分章节，章节列表、补全候选与事件章节匹配均作用于设置中的小说（`NovelEventModal.tsx`）。
- **修复多次重启后角色/大事记等数据丢失只剩照片**：角色数据改为 `characters/<novelId>/<小说名称>.json` 后，启动恢复时小说与角色 Store 并发读取，角色文件解析文件名时小说列表尚未恢复、被误判为旧文件，随后迁移清理把刚写入的规范文件连同数据库文件一起删除，只剩图片文件。现启动恢复先恢复小说列表再并行恢复其余按小说隔离的 Store；小说名暂不可解析时不回退旧文件名、沿用已读取/已写入的实际路径，迁移清理也会跳过当前在用文件（`novelScopedPersistence.ts`、`novelScopedPersistence.test.ts`）。
- **修复移动端角色关系弹窗头像撑满与格式未同步**：关系图谱点击角色/头像展开的「XX 的关系」弹窗此前用 `className="graph-relation-avatar"` 覆盖了 `CharacterAvatar` 的基础 `char-avatar` 类，导致图片缺少固定圆形尺寸与裁切而撑满卡片；同时该弹窗仍沿用旧的单人列表格式，未同步桌面端「角色1头像 角色1姓名 → 中文关系 ← 角色2姓名 角色2头像」的双人卡片。抽出共用 `RelationCard.tsx` 供关系管理与关系图谱弹窗共同使用，桌面/移动端布局、中文关系标签、双方称呼与固定尺寸头像完全一致，并补充移动端触摸点击节点展开关系弹窗的测试（`RelationCard.tsx`、`RelationshipGraph.tsx`、`CharacterSettings.tsx`、`event.css`、`RelationshipGraph.test.tsx`）。
- **头像点击优先执行主要业务操作**：`CharacterAvatar` 存在主操作回调时不再打开大图预览；关系图谱有头像的节点点击仍与无头像一致，用于聚焦角色并展开其全部关系。角色扮演的会话角色区、消息头像、移动端历史会话、桌面与移动角色选择器，剧本对话行，以及角色卡主体均恢复原有主点击行为；仅个人资料页、TTS 播放条、编辑表单等无其他点击用途的头像保留放大预览（`CharacterAvatar.tsx`、`RelationshipGraph.tsx`、`RoleplayModal.tsx`、`ScriptRenderer.tsx`、`CharacterCard.tsx`、`ReaderPanel.tsx`、`RoleplayProfileModal.tsx`、`event.css`、`character.css`、`roleplay.css`、`reader.css`、`CharacterAvatar.test.tsx`、`RelationshipGraph.test.tsx`）。
- **统一角色头像大图预览并修复关系列表头像显示**：头像预览改为 App 全局挂载并挂在当前业务弹窗容器内，修复角色列表、角色扮演资料页、TTS 说话人及关系弹窗内点击头像后大图不可见的问题；独立展示位置的头像支持鼠标及键盘放大。关系列表头像固定尺寸并圆形裁切，避免被弹性布局挤压变形（`avatarPreview.ts`、`AvatarLightbox.tsx`、`CharacterAvatar.tsx`、`RoleplayProfileModal.tsx`、`ReaderPanel.tsx`、`CharacterSettings.tsx`、`character.css`、`roleplay.css`、`reader.css`）。
- **清理内置模型输出中的 ChatML 控制标记**：`callBuiltinChat` 返回前移除模型偶尔回显的 `<|im_start|>` / `<|im_end|>` 标记与 `<think>` 思考块，避免污染角色扮演回复与校对结果
- **修复内置模型处理角色扮演长提示词时闪退/ANR**：Android 实机复现日志显示推理触发 `GGML_ASSERT(n_tokens_all <= cparams.n_batch)` 原生断言导致进程 abort。`LLMEngine` 此前只设置了 `n_ctx`，上下文沿用 llama.cpp 默认 `n_batch = 2048`，角色扮演携带完整角色/世界观上下文的 prompt 远超 2048 token；现将 `n_batch` 放宽到与 `context_size` 一致，使完整 prompt 可一次提交（内部按 `n_ubatch` 切分）。同时将 `llm_inference`、`llm_inference_stream`、`llm_load_model`、`llm_unload_model` 改为 async 命令并在 `spawn_blocking` 中执行，避免长耗时推理/加载阻塞 Android 主线程引发 ANR
- **修复角色扮演无法使用本地模型**：`RoleplayModal` 此前直接调用 `sendChatCompletion` 并强制校验云端 `apiKey`/`baseURL`，导致设置中选用的本地服务（Ollama / LM Studio）或内置模型被绕过且无法发起对话；现改为通过 `sendChatCompletionAuto` 按模型来源自动路由，本地模型启用时不再要求云端 API Key 与 Base URL，并在未配置时提示「请先在设置中配置 AI 模型或启用本地模型」
- **修复 Android 端导入本地 GGUF 模型报「源文件不存在」**：文件选择器返回 `content://` URI，`llm_import_model` 却按普通文件路径调用 `Path::exists()`，必然失败。现对 `content://` URI 通过 `tauri-plugin-fs` 的 SAF 通道打开文件描述符（兼容前导 `/` 和百分号编码路径，URI 无法解析出 `.gguf` 文件名时回退为 `imported-model.gguf`），流式复制到模型目录，并放到阻塞线程执行，避免大文件复制卡住主线程；导入改为先写临时文件再原子重命名，同名文件仍自动追加数字后缀，同时拒绝路径分隔符、非 `.gguf` 扩展名与空文件

### 优化

- **合并桌面 Release 普通版与 LLM 构建任务**：macOS、Windows、Linux 的普通版与 `local-llm` 版改为在同一 runner 顺序构建，分别上传原有命名的两个 Artifact 与清单；普通版上传后仅清理安装包目录，保留 Cargo 依赖缓存供 LLM 构建复用，桌面构建矩阵由 10 个任务降为 5 个。Android LLM 继续独立构建，Docker 与 Release 的依赖同步调整（`build.yml`）。
- **封面图生图减少直接复刻参考图**：参考头像生成封面时去噪强度由 75% 提升到 90%，封面提示词继续全量发送不按 token 裁剪；自定义 ComfyUI 模板缺少 `{{image}}` 或 `{{denoise}}` 任一时图生图回退内置工作流，避免模板固定低去噪；ComfyUI 结果优先选择正式输出（SaveImage，`type=output`）并跳过上传参考图及其预览（`type=temp`），避免参考图被当作成品返回（`avatarGenerator.ts`、`CoverGenerateModal.tsx`、`avatarGenerator.test.ts`、`CoverGenerateModal.test.tsx`）。
- **LocalDream 参考图交付前压缩至 512px 低画质**：交付给 LocalDream 做图生图的参考图此前仅在长边超过 1024 时按 0.86 质量压缩，现统一临时缩放至长边不超过 512 像素并以 0.5 质量重编码为 JPEG（小图也重新编码以降低画质与体积），进一步降低请求体与推理内存占用；仅影响本次请求副本，角色原头像 data URL 与磁盘图片保持不变，图片解码失败仍回退原图字节（`avatarGenerator.ts`、`avatarGenerator.test.ts`）。
- **强化画面类型提示词约束，减少景别错位**：头像/半身/全身/三视图此前只在正向提示词末尾追加一段描述、且头像与半身照没有反向排除项，容易在生成头像时出现全身照、生成三视图时只出现半身照。现每种画面类型新增置于正向提示词最前的构图强约束（避免被风格前缀稀释或被 CLIP 截断）并在末尾再次强化，正反向描述补充完整的互斥景别（如头像排除 full body/legs、半身排除 full body/head to toe、全身排除 headshot/half body、三视图排除 half body/upper body only 等），反向提示词合并时去重；图生图切换景别时按「参考图 → 目标画面」自动提高去噪强度（同景别仍为 0.6，头像→全身 0.8、→三视图 0.85、全身/三视图→头像 0.75/0.85 等），避免构图被参考图带偏，弹窗同步展示实际去噪强度与构图约束（`avatarGenerator.ts`、`AvatarGenerateModal.tsx`、`AvatarSettingsSection.tsx`、`avatarGenerator.test.ts`）。
- **高清图片导入头像支持裁切（crop）**：选择本地图片后先弹出裁切弹窗，按当前「导入为」画面类型比例（头像 1:1 / 半身照 3:4 / 全身照 2:3 / 三视图 16:9）显示裁切框，可拖动图片调整位置、滑块缩放至 4 倍选取主体，实时显示输出像素尺寸；确认后仅裁切区域按原始像素输出（长边上限 2048，保留超分分辨率），也可选择「整图不裁切」沿用原图导入（未超限 JPEG 仍原始字节直通），取消不写入头像（`AvatarCropModal.tsx`、`CharacterAvatarEditor.tsx`、`avatarImport.ts`、`avatar.css`、`Icons.tsx`、`AvatarCropModal.test.tsx`、`CharacterAvatarEditor.test.tsx`、`avatarImport.test.ts`）。
- **LocalDream 图生图参考图压缩分辨率**：LocalDream 使用高清头像作为封面或画面参考时，参考图长边超过 1024 像素会先等比缩小并重编码为 JPEG（质量 0.86）再发送，降低请求体体积与推理内存；未超限或尺寸无法识别时直接沿用原始字节，解码失败自动回退原图。封面生成弹窗在 LocalDream 参考图模式下同步提示该行为（`avatarGenerator.ts`、`CoverGenerateModal.tsx`、`avatarGenerator.test.ts`）。
- **封面生成参考角色支持手动选择**：世界观概述自动匹配不到或匹配错角色时，此前只能使用自动匹配到的角色头像；现弹窗将参考候选分为「自动匹配 · 世界观概述中提及」与「手动选择 · 其他已生成头像的角色」两组，所有已生成头像的角色均可点选作为图生图参考，选中的手动角色会显示「手动选择」标记，并可随时切回「不使用参考图」；默认仍自动选中概述中提及的首个有头像角色（`CoverGenerateModal.tsx`、`avatarGenerator.ts`、`avatar.css`、`CoverGenerateModal.test.tsx`、`avatarGenerator.test.ts`）。
- **关系卡片编辑/删除按钮纵向紧贴右侧角色**：`RelationCard` 将编辑与删除按钮移入关系行内、放在右侧角色信息的右边上下排列（原来在卡片底部右下角横向并排），桌面端为 28×28 紧凑图标按钮，窄屏为 32×32，垂直居中与右侧角色对齐，静态采用低对比边框、悬停才高亮，给角色姓名与称呼留出更多横向空间（`RelationCard.tsx`、`character.css`）。
- **角色关系卡片展示中文关系并优化布局**：管理关系卡片改为左侧角色头像与姓名、中间双向箭头和中文关系标签、右侧姓名与头像的完整结构；多关系与自定义关系通过共用映射转换中文，原图谱边标签复用同一函数。按角色筛选时交换双方位置，并将各自称呼放到对应姓名下方；长名称和长标签自动换行，窄屏纵向排列单个角色并保持阅读顺序。编辑与删除图标按钮补充可访问名称（`CharacterSettings.tsx`、`characterRoles.ts`、`RelationshipGraph.tsx`、`Icons.tsx`、`character.css`、`characterRoles.test.ts`）。

## v0.27.0 (2026-12-25)

### ✨ 非网页端数据落盘（Documents 目录分类存储）

- **新增原生端磁盘持久化基础设施**（`src/utils/diskPersistence.ts`）：桌面端与 Android 端将各 Store 状态按类别独立写入 `BaseDirectory.Document`（Android 对应 `.../Android/data/cn.helilab.proofreader/files/Documents/`），网页端保持 localStorage / IndexedDB 行为不变；写入按文件串行排队，避免并发乱序
- **按小说为单位独立存储与增量更新**（`src/utils/novelScopedPersistence.ts`）：小说、角色、配音、校对、阅读、角色扮演等数据按小说 ID 拆分到独立目录，更新时仅重写发生变化的小说文件，删除小说时同步删除对应文件：
  - `novels/<novelId>/meta.json`（小说元数据与更新标记；全局 UI 状态在 `novels/_settings.json`）
  - `novels/<novelId>/<name>.txt`（小说原文正文；读取/保存/重命名/删除/刷新列表均按 novelId 定位，旧版 `novels/<name>.txt` 首次读取时自动迁移并删除）
  - `characters/<novelId>/characters.json`（角色、关系、节点坐标、忽略名单、世界观、大事记）
  - `dubbing/<novelId>/projects.json`（有声书配音编排/分镜；全局设置在 `dubbing/_settings.json`）
  - `audio/<novelId>/<段键>.bin`（有声书段落音频：原生端落盘到 `Documents/audio`，按小说分目录；网页端仍用 IndexedDB；单文件内嵌 8 字节时长头）
  - `proofread/results/<novelId>/results.json`、`proofread/meta/<novelId>/meta.json`、`reading/<novelId>/progress.json`、`roleplay/<novelId>/sessions.json`
  - `config/*.json`（配置类全局 Store 仍为单文件）
- **设置 → 数据管理新增「落盘到内置存储」按钮**（原生端）：一键将当前 localStorage 中的全部 Store 数据写入 Documents 对应分类文件，缺失文件直接写入、已存在的同名文件覆盖写入并按小说拆分；全部写入成功后同步清空已落盘 localStorage 项，失败则保留本地缓存并提示，避免丢数据
- **原生端改为磁盘独占读写**：桌面端与 Android 端的所有 Store 存储适配器（含角色、校对结果/进度等自定义缓存）不再读写 localStorage，后续新增、修改、删除均直接写入磁盘对应文件；网页端保持 localStorage / IndexedDB 行为
- **启动恢复与迁移**：`main.tsx` 在渲染 `App` 前调用 `restoreAllStoresFromDisk()` 从磁盘恢复，保证首屏数据完整；localStorage 中存在旧数据时先迁移/覆盖写入磁盘，待全部写盘成功后清空对应 localStorage；旧版单文件（`novels/novels.json`、`characters/characters.json` 等）自动迁移为按小说拆分文件并在写入完成后清理；首次升级若磁盘与本地缓存均无角色数据，会从旧版 IndexedDB 配额备份迁移最新角色/大事记数据
- **IndexedDB 业务数据同步落盘并清零**（`src/utils/idbDiskMigration.ts` 等）：原生端启动时与「落盘到内置存储」按钮都会把 IndexedDB 中残留的业务数据迁移到 Documents 并删除对应记录——小说正文 → `novels/<novelId>/<name>.txt`（磁盘已有则以磁盘为准）、剧本结果 → `novels/<novelId>/scripts/<chapterId>.json`、段落音频 → `audio/<novelId>/<key>.bin`、有声书草稿 → `dubbing/<novelId>/drafts.json`、整章校对快照 → `proofread/snapshots/<novelId>/snapshots.json`，角色配额备份在磁盘已有角色数据时直接清理；写盘失败则保留原 IndexedDB 记录不丢数据。原生端后续读写不再写入 IndexedDB（`novelStorage`、`audiobookAudioStore`、`audiobookDraftStore`、`proofreadSnapshot` 及导入/保存/更新/备份恢复路径均切换到磁盘）；加密密钥库 `novel-proofreader-keys` 保留不清理，避免已加密配置无法解密

### ✨ 长任务最小化悬浮窗

- **长耗时分析弹窗/面板支持最小化到悬浮窗**：新增通用 `TaskFloatingWindow` 悬浮窗组件（固定在右下角、层级 `--z-floating` 高于弹窗低于 Toast，移动端与底部导航自动避让并叠加安全区），实时展示任务标题、运行状态（运行中/已完成/失败）、当前阶段文案、进度计数与已运行/总用时，点击悬浮窗即可恢复原窗口；`Dialog` 新增 `onMinimize` / `minimizeLabel` 能力，标题栏提供最小化按钮
- **接入范围**：`CharacterSettings` 的 AI 角色分析、重新分析角色小传、主设置弹窗中的世界观分析及关系图谱 AI 生成/梳理/布局任务；`NovelEventModal` 的小说大事记 AI 生成；`AudiobookPanel` 的 AI 智能切分（含整章分析）、补充情绪语调、环境音分析与环境音候选分析
- **状态与计时保障**：新增 `useTaskElapsed`（结束后保留最终耗时）与 `useElapsedBetween`（基于起止时间戳计时）；关系图谱 AI 任务状态迁至模块级 `useRelationshipAITask` 追踪器（`useSyncExternalStore`），主弹窗最小化卸载图谱组件后请求仍继续执行，悬浮窗可持续显示进度、耗时与错误信息
- **新增设计令牌与样式**：`design-tokens.css` 新增 `--z-floating: 1100`，`primitives.css` / `audiobook.css` / `misc.css` 补充最小化按钮与悬浮窗样式

### 🐛 问题修复

- **修复未开启 TTS 时 Android 通知栏常驻朗读通知**：原因是 `useTTS` 挂载即调用 `updateTtsNotification`（章节变化/播放状态两个 effect 无条件触发），而 `TtsPlaybackService.updateTitle/updatePlayingState` 通过 `startForegroundService` 下发更新，导致只要打开阅读面板就拉起前台服务并常驻通知、持有 WakeLock；现 `useTTS` 仅在真正朗读（普通/流式/整段）时启动服务并同步通知栏，朗读结束或离开阅读面板即停止服务（`TtsPlaybackService` 增加 `isRunning` 守卫与 `pendingTitle/pendingPlaying` 暂存，未运行时更新通知不会拉起服务，服务创建瞬间也能应用最新标题/状态）
- **修复 Android 端落盘报 `forbidden path` 只有 `_settings.json` 写入成功**：`src-tauri/capabilities/default.json` 的 fs 插件作用域原先仅放行 `$DOCUMENT/*`、`$DOCUMENT/novels/*`、`$DOCUMENT/characters/*` 单层路径且缺少 `dubbing`、`reading`、`proofread`、`roleplay`、`config`、`audio` 等目录，导致 `dubbing/<novelId>/drafts.json`、`novels/<novelId>/meta.json` 等嵌套路径被拦截；现统一放行 `$DOCUMENT` 及 `$DOCUMENT/**`（exists / read-dir / mkdir / read-text-file / write-text-file / read-file / write-file / remove）
- **修复落盘后重启应用长时间卡死**：此前启动阶段在渲染 App 前同步等待 IndexedDB 残留数据迁移（实机 852MB、1852 个段落音频文件逐条读 IDB + 写盘 + 删记录），首次重启被阻塞数十秒乃至数分钟看似卡死；现将启动恢复与迁移解耦——`restoreAllStoresFromDisk` 只做磁盘恢复并复用同一次恢复结果（消除 `App.tsx` 重复恢复），新增 `scheduleIdbMigrationInBackground` 在首屏渲染 1.5 秒后后台执行迁移；`migrateAudiobookAudioIdbToDisk` 改为 16 条一批读写 IDB 并跳过迁移场景无意义的旧版扁平文件检查，显著降低迁移开销
- **修复大事记补全因 localStorage 配额溢出失败（`QuotaExceededError: novel-proofreader-characters`）**：角色存储改为配额安全的持久化策略——写入超限时先剥离可重建的节点坐标 `nodePositions` 重试，仍超限则将完整数据转存 IndexedDB 备份（不再抛出异常中断补全流程），启动时由 `restoreCharacterStoreBackup` 自动恢复最新数据，后续 localStorage 写入成功后再清理备份
- **修复悬浮窗点击恢复无响应**：弹窗打开时 Radix 会将 `body` 置为 `pointer-events: none`，悬浮窗继承后无法点击；`.task-float` 显式声明 `pointer-events: auto`，同时恢复悬浮窗时同步重新拉起被关闭的小说设置弹窗（`CharacterSettings` 新增 `visible` / `onReopen`）
- **修复关闭小说设置后悬浮窗与任务状态丢失**：`App` 在存在最小化长任务时保活 `CharacterSettings`（记录宿主小说 ID），关闭设置仅隐藏主弹窗，AI 角色分析 / 重新分析小传 / 世界观 / 关系图谱 / 大事记的最小化悬浮窗继续展示，点击恢复后重新打开设置与对应弹窗
- **修复 AI 梳理/生成角色关系报 `sourceNickname is not iterable`**：模型可能把 `sourceNickname` / `targetNickname` / `relationType` 返回成字符串或省略，代码直接展开数组导致 TypeError；`RelationshipGraph` 新增 `toStringArray` 归一化（字符串转单元素数组、缺失转空数组、过滤非字符串），并跳过缺少 `sourceName` / `targetName` 的条目；合并已有关系时对旧数据缺失的称呼字段兜底为空数组
- **AI 报错日志同步附带 AI 原始回复**：`logger.ts` 新增 `clipForLog`（截断至 800 字并标注总长度）；关系图梳理/生成/布局、角色世界观与角色分析、小说大事记、角色卡片完善、剧本生成、有声书智能切分/段落分析/补充情绪/环境音分析、音效情感标注、角色扮演、校对与批量情感分析等报错日志统一追加 `AI回复: ...`，便于直接定位模型输出无法解析的原因
- **关系生成/梳理 0 条结果视为异常**：`RelationshipGraph` 中 AI 生成关系「新增/更新 0 条」与 AI 梳理关系「整合后 0 条」均抛出错误并在日志中以 2000 字上限附带 AI 原始回复，同时不再用空结果覆盖现有关系
- **修复 AI 生成/梳理关系误用节点布局提示词**：此前两处请求复用了节点坐标布局的 system prompt，模型返回 `{id,name,x,y}` 坐标数组导致关系为 0 条；`aiClient.ts` 新增 `RELATIONSHIP_GRAPH_RELATION_SYSTEM_PROMPT` 专用于关系提取与合并，并输出 `sourceName/targetName/relationType/customRelationType/sourceNickname/targetNickname` 格式；前端新增 `normalizeRelationTypes` 将中文标签或非法值归一为合法 `RelationType`，无法识别的类型归入 `other` 并写入 `customRelationType`
- **修复 ESLint `no-useless-assignment` 报错**（`src/hooks/useAICheck.ts`）：章节批次校对中的 `aiResponse` 不再在 `try` 外预置空字符串，改为在请求处声明 `const`，消除 CI 前端检查失败

### ✨ AI 模型配置

- **新增腾讯混元、MiniMax 大模型源**：模型提供商网格新增两张卡片；混元默认公共线路 `api.hunyuan.cloud.tencent.com/v1`，可选 Token Plan 线路（腾讯云 TokenHub 专属端点 `tokenhub.tencentmaas.com/plan/v3`）；MiniMax 默认 `api.minimax.cn/v1`，Token Plan 订阅线路与公共线路共用端点（sk-cp- 订阅 Key），线路切换同时持久化到 `AIConfig.route` 并随备份同步；`detectProvider` 支持 hunyuan/tencentmaas/lkeap/minimax 域名识别；`onRehydrateStorage` 恢复列表补充两个新厂商，新增 `detectProvider` 与线路切换测试 3 例

- **云端厂商新增线路选项**：为支持套餐线路的厂商（小米 MiMo、通义千问、智谱GLM）在「AI 模型」的 API 配置中新增「线路」分段控件，可选公共线路与 Token Plan / Coding Plan 套餐线路；切换线路时若当前 Base URL 仍为线路预设则自动替换为该线路地址，手动改过的地址保持不动；提供商卡片同步显示套餐标记，无套餐线路的厂商（OpenAI / DeepSeek / SiliconFlow / OpenRouter / 自定义）不出现选项。线路选择持久化到 `AIConfig.route`，打开弹窗时优先按 Base URL 反推所在线路；新增 `ConfigModal` 线路切换测试 4 例

### 🛠️ 工程与质量门禁

- **修复 CI 首次运行失败**：① 前端检查 `ci.yml` 钉定的 pnpm 9 只从 package.json 读取 overrides，与项目 `pnpm-workspace.yaml`（pnpm 10+ 配置布局）不匹配，`--frozen-lockfile` 报 `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`，升级为 `pnpm/action-setup@v6` + pnpm 12.18.0（与其他构建工作流一致）；② Rust 检查因 `src-tauri/.cargo/config.toml` 强制 rsproxy 国内镜像，在 GitHub 境外 runner 拉取索引持续超时（exit 101），检查步骤按配置文件注释指引临时禁用源替换，改走官方 crates.io 索引；③ `ci.yml` 对齐仓库其余工作流，`actions/checkout` / `actions/setup-node` 升级 v4 → v7，消除 Node.js 20 弃用警告
- 版本号提升至 `0.27.0`；提交规范补充协作署名（DeepSeek / TRAE / Xiaomi MiMo）

## v0.26.0 (2026-12-19)

### 🐛 问题修复

- **修复移动端 Toast 遮挡底部 Tab 栏**：Toast 视口原先固定在屏幕最底（`bottom: sp-4 + 安全区`），与底部导航同位且层级更高，整条盖住导航项；≤960px 且导航可见时（`body:has(.shell-mobile-nav)`）上移让出 `--mobile-nav-h`，阅读模式隐藏导航时保持原位
- **修复 `window|set_title not allowed by ACL` 报错**：按系统语言切换窗口标题的 `setTitle()` 调用未在 Tauri capabilities 中授权（`core:default` 不含该权限），被 ACL 拦截后产生 UnhandledRejection 日志；`default.json` 新增 `core:window:allow-set-title`，并对 `setTitle()` Promise 补充 catch 兜底

### 🛠️ 工程质量

- **消除模块循环依赖**：`normalizeLocalEndpoint` 从 `aiClient.ts` 抽出为独立模块 `src/utils/localEndpoint.ts`，打破 `localModelStore → aiClient → modelLoadGate → localModelStore` 三文件循环依赖；全仓相对导入图检测确认 `src/` 内已无循环
- **README 与代码同步**：修正情感分析入口描述（已并入「语音朗读」标签页，非独立标签）、技术栈样式说明（design-tokens 分层 CSS，非 Apple Liquid Glass）；项目结构树移除已删除文件（`TaskPanel` / `appStore` / `App.css` 等）、补配有声书、音效库、多端同步等新模块；新增有声书制作、音效库、小说大事记、多端同步的亮点与功能详情
- **开启 TypeScript 严格模式**：`tsconfig.app.json` 与 `tsconfig.node.json` 启用 `strict`，为后续代码提供空值与隐式类型门禁（现有代码实测零报错）。
- **全局异常可观测性**：新增 `src/utils/globalErrorHandler.ts`，捕获未处理异常与 Promise 拒绝并写入日志、节流提示用户；`src-tauri` 新增 `panic` 钩子，将崩溃堆栈落盘到 `logs/panic.log`，补齐桌面端崩溃归因能力。
- **ErrorBoundary 不再静默吞错**：14 处 `fallback={null}` 改为可点击重试的轻量错误提示（`err-inline` 样式），弹窗或面板崩溃后不再无声消失。
- **补齐核心模块测试**：新增 `novelStorage`、`secureStorage`、`localSync`、`ttsService`、`proofreadReport`、`proofreadSnapshot` 共 6 组测试；`vitest.config.ts` 补充 `__APP_VERSION__` / `__PROOFREADER_WEB__` 编译期常量注入，修复测试中读取 `localSync` 时的报错。新增开发依赖 `fake-indexeddb`。
- **规则文档同步**：删除 `user_rules.md` 中已失效的「兼容别名」说明区块（别名已从 `design-tokens.css` 移除）。

### ✨ 校对报告与快照

- **新增校对报告导出**：校对面板工具栏新增导出按钮，支持 Markdown（错误分布 + 章节分布 + 问题清单）与 CSV（可导入 Excel 统计）两种格式，报告仅汇总当前小说的问题，按章节、段落、原文位置排序。
- **新增整章校对快照与回滚**：采纳第一条修订前自动保存章节快照（每章最多保留 10 份），可在校对面板的「整章快照回滚」中查看、回滚或删除；回滚后自动清理该章节的校对结果。快照存于独立 IndexedDB 库，删除小说与清空缓存时同步清理。

### 🧭 校对流程可靠性

- 「停止校对」语义修正：中断后不再把章节标记为已完成，残留的「检测中」段落统一复位为待处理，已完成/已出错的结果不会被覆盖
- 章节模式校对完成后会正常记录完成进度（此前只在段落模式写入完成标记，导致「隐藏已校对章节」与断点续校判定失效）
- 批量校对队列新增「停止校对」入口：中断后当前章节保持待处理，不再被误标为已完成并继续跑下一章
- 队列任务执行前校验所属小说与章节是否存在，跨书或重新断章后的失效项直接报错跳过，避免在错误章节上校对
- AI 响应为空、被截断或无法解析时不再静默按「0 个错误」完成：段落/双段落/章节批次均写入可见错误并提示重试，新增 `extractJSONResult` 与 `resolveProofreadReplyWithStatus` 区分「确实无错」与「解析失败」

### 🔐 数据安全与持久化

- 导入同名小说自动追加序号并提示，重命名撞名直接拒绝，避免书名（存储键）相同导致正文被覆盖
- 小说全文写盘与 IndexedDB 写入失败时弹出错误提示（带节流），不再出现「看起来已保存」的假反馈
- 「刷新小说列表」读取目录失败时保留现有书库并提示，仅在目录确实为空时才清空
- 单本导入增加 200MB 体积上限与导入中提示；EPUB 解压后总体积超限时中止解析，规避高压缩比压缩包拖垮内存
- EPUB 缺少 spine 时的兜底解析排除导航页、目录页与封面页，避免把目录当正文导入
- 校对结果支持持久化（刷新/重启后不再丢失），结果键改为「小说ID:章节ID」，修复不同小说同序号章节互相串结果的问题
- 校对结果与校对进度写入改为防抖合并（500ms / 300ms）并在页面隐藏时立即落盘；校对结果超过 3MB 时跳过持久化，避免撑爆 localStorage 配额
- 剧本结果全文改存 IndexedDB：localStorage 只保留元数据，切换小说时清空并按需恢复，删除小说时同步清理
- 同步包写入失败时回滚角色、配音与角色扮演的内存状态，并在错误信息中说明已回滚
- 安全存储为密文增加 `enc1:` 标记：非安全上下文读取已加密配置时返回「不可用」，不再把 base64 密文当作 API Key 发送；历史明文数据会在安全上下文中自动重写为密文

### 🖥️ 平台与性能

- 修复 Android 朗读前台服务未接通的问题：Rust 侧改为调用 `ProofreadPlugin` 的 `startTts` / `stopTts` / `updateTtsNotification`，朗读通知、媒体控制与 WakeLock 防息屏生效
- 桌面端导出/备份/同步命令增加路径校验（绝对路径、父目录存在、拒绝系统目录），并移除两处 `expect` 引起的 panic 风险
- 文本对比结果改为分批渲染（每批 800 行 + 「显示更多」），修复整本对比时一次性挂载数万行导致卡死

### 🎨 交互与可访问性

- **首页核心功能亮点更新**：`HomePage` 功能卡片由 9 张增至 12 张，新增有声书制作、音效库、多端同步三项亮点；「AI 智能校对」卡片文案改为「云端 API、本地服务与内置模型三引擎」描述，如实反映多引擎校对能力
- 修复移动端按钮在未传 `icon` 时被收敛成纯图标、渲染出空按钮的问题
- 小说卡片支持键盘选中（Enter / 空格）与 `aria-current`；章节「AI 推荐章节名」补键盘触发；角色关系中的昵称添加按钮补可访问名称
- 角色扮演悬浮按钮与 Toast 叠加底部安全区；移动端章节筛选 chip 触控区提升至 44px（新增 `--control-h-touch` 令牌）

### 🛠️ 工程与质量门禁

- 新增 CI 工作流：PR 与主分支提交时自动执行 `typecheck`、`eslint`、`vitest` 与 `cargo check`
- `package.json` 新增独立 `typecheck` 脚本
- 新增校对管线与校对结果 store 单元测试（解析状态判定、小说隔离、持久化字段）
- 版本号提升至 `0.26.0`

## v0.25.1 (2026-12-17)

### 🎨 设计体系统一对齐

- 按设计稿完成三端视觉与组件规范对齐：删除 50+ 个历史兼容令牌别名，新增 `--purple` 语义色、`--on-accent`、`--touch-min` 等令牌，统一深浅双主题的面层、描边、圆角、字号与动效；去除玻璃模糊与渐变，校对错误卡左侧色条按错误类型着色
- 按钮跨端显示统一：桌面端 / Web 端一律图标 + 文字并排；移动端常规按钮默认仅图标并补齐 `aria-label`；弹窗底部按钮与底部 Tab 保留图标 + 文字
- 弹窗体系归位：`Dialog` 统一五档尺寸（`sm` / `md` / `lg` / `xl` / `full`），各业务弹窗显式指定档位；新增 `inline` 内联模式，移动端配音与角色扮演以页面级 Tab 形式渲染（无遮罩 / 焦点陷阱），关闭时逐级返回上一个页面
- 移动端弹窗全宽适配与安全区叠加，底部按钮 ≥44px 且窄屏占满整行；修复弹窗底部操作栏按钮较少时出现异常留白的问题；修复弹窗出现动画轨迹异常
- 移动端底部导航调整为「小说 / 章节 / 阅读 / 配音 / 更多」五项，新增「更多」页面聚合导入、剧本改编、角色扮演、导出、保存与设置入口

### 🔄 小说更新与库管理

- 新增「更新小说」功能：支持导入新版本文本（TXT / EPUB）替换旧版，按章节标题与内容比对识别新增、变更、移除章节，确认后原位替换全文并保留角色、大事记、校对等既有分析数据
- 更新后自动写入待分析标记：新增 / 变更章节记为大事记待分析章节，新增内容记为角色待分析章节；小说卡片显示「待分析」徽标，大事记弹窗提供「分析更新章节」、角色设置提供「分析更新内容」入口，分析完成后自动清除对应标记；连续更新时自动保留上次尚未分析且仍存在的章节
- 小说卡片控制项整合为「小说设置」与「小说管理」：小说管理弹出菜单集中提供导出、覆盖、导出为 EPUB、更新、删除操作，删除与更新确认流程沿用原有交互
- 新增「小说信息」标签页：可编辑名称、作者、简介、连载状态、标签与封面，列表卡片展示封面、作者与连载状态；支持从正文开头离线识别名称、作者、简介、标签并自动填充，另提供「从正文识别」按钮手动重新匹配
- 角色页与大事记页的「小说更新」提示条支持通过右上角叉号关闭
- 新增章节差异比对工具与单元测试（标题归一化、卷项忽略、章号匹配、内容变更检测、待分析章节定位）

### 📱 Web 端能力裁剪

- Web 环境隐藏「完全磁盘访问权限」引导卡片（平台判定改为按构建目标 `macos`）
- Web 端隐藏本地模型加载相关选项：推理模型来源切换、本地模型设置、语音引擎选择、本地情感分析，以及首次引导中的系统资源检测、本地外部服务与下载内置模型步骤
- Web 端顶栏高度调整为 48px，与设计稿一致

### 🎧 有声书与音效增强

- 音效下载缓存：Rust 侧新增音效本地缓存目录与索引（`sfx_cache_list`），音效列表展示「已下载」徽标与本地存储路径；下载完成后各列表通过订阅自动刷新
- 环境音新增「替换」模式：展示段落原文、AI 建议名称与补充说明，支持按初始检索词搜索并替换；文本与角色页的音效候选支持试听、采用与移除已加入音轨
- 新增单段落重新分析：携带相邻段落作为上下文重新拆分说话人，并以段落原文兜底切分保证文本保真
- 「AI 智能切分」改为中文三选项弹窗（取消 / 整章分析 / 开始切分），支持选择「整章分析」跳过切片、一次性发送整章内容进行分析与音效匹配
- 「音效与导出」页各区块支持折叠展开
- 章节标题所在段落朗读结束后额外延长 0.9s 停顿（混音、PR / 达芬奇工程导出与时长估算保持一致）
- 大文件导出改为 Rust 分块会话写入（`export_file_open` / `export_file_write` / `export_file_close`），修复 Android 上一次传输超大 base64 字符串导致 OOM 崩溃的问题；有声书剪辑工程导出改用统一二进制写入接口

### 🕸️ 关系图谱交互修复

- 画布平移与节点拖拽改用 Pointer Events + 指针捕获，统一处理鼠标、触摸与触控笔并支持双指缩放，修复 Edge 下无法拖拽节点或画布的问题
- 自适应以最大显示比例渲染，缩放范围收敛为 0.3–5，拖拽起点改用 ref 避免位移抖动；修复浏览器文本选中干扰拖拽

### 🪵 日志规范化

- `logger` 自动将 `Error` 实例规范化为 `{ name, message }`，避免日志面板显示空对象 `{}`
- 补齐全项目 20 余处失败路径日志：复制失败、AI 续写 / 校对 / 关系生成、剧本生成与播放、TTS 服务启停、音效索引与分类加载、本地模型推理 / 加载 / 卸载 / 删除、配置连接测试、本地同步与文件选择器失败等；移除最后一处直接 `console.error`
- 「音效库尚未获取」属于正常初始状态，不再作为错误上报

### 🐛 其他修复

- 修复移动端角色关系编辑弹窗中「双人关系类型」复选框被压窄导致文字竖排的问题（选择器误作用于标签而非 input）
- 优化大事记弹窗与事件列表排版：收紧弹窗、卡片、列表间距及行高，缩小序号与角色标签；移动端底部操作栏改为横向图标按钮（48px 触控区并补充 aria-label）
- 移动端顶栏「设置」与主题切换旁新增「保存缓存」图标按钮，保存成功后弹出含保存时间的提示
- 修复移动端导航与顶部冗余按钮问题：移除移动端弹窗关闭按钮、保留顶部主题切换按钮、移除顶部多余入口按钮
- 修复词典管理输入框后方按钮的展示与交互问题
- 版本号提升至 `0.25.1`

## v0.24.0 (2026-12-14)

### 🎧 有声书章节配音

- 新增有声书编排面板，按「文本与角色 → 分段生成 → 音效与导出」三步完成整章配音：支持选择章节、查看段落与场景、备份草稿、返回顶部与进度悬浮球
- 「文本与角色」支持 AI 智能切分，按内容拆分多人对话并识别角色、情绪与语调；切分采用分块请求（单批不超过 1600 字、最多 8 段），后续批次自动带入前批角色名单与上文衔接，单批失败仅回退对应段落；新增文本保真校验，字符覆盖率异常（丢句/重复）的段落自动回退本地切分
- 支持手动修正段落文本、角色、场景与旁白指定；角色统计标签可点击筛选段落，按角色性别着色并试听角色 Base 参考音频；「补充情绪语调」仅对缺失情绪/语调标注的片段请求大模型补全，不改动文本与角色并重置对应音频
- 「分段生成」支持逐段 TTS 配音与整章批量生成：生成前自动合并相邻同角色短片段（单块不超过 500 字且不跨段落）以减少请求；支持并发控制、停止生成、全部重新配音、清空音频、失败段落定位与整章连贯试听（同角色连续片段使用 50% 停顿）
- 生成过程遇连续 5 段 429 限流自动暂停任务并保留未生成段落，避免持续触发限流；TTS 生成前过滤空文本/纯标点片段
- 「音效与导出」支持 AI 分析环境音候选（情绪内/全库检索范围切换，搜不到时自动降级并提示）、手动插入环境音、多环境音轨道与音量/淡入淡出编辑；支持合成章节混音、试听并导出 WAV，以及导出 PR / 达芬奇剪辑工程
- 新增有声书草稿箱：支持手动保存草稿、载入、删除，草稿带格式与内容校验；可开启定时自动保存（间隔可配置，同章节复用同一条自动草稿，仅内容变更时写入），切换章节时自动重置保存状态并避免覆盖已有草稿
- 角色专属参考音频优先于全局 Base 语音；音色提示标签仅在启用「预设音色」时显示，音色设计与音色复刻模式下隐藏；段落原文改为无输入框的纯文本展示，若首尾均为成对引号则展示时自动去除

### 🔄 多端数据同步

- 「数据管理」新增「多端同步」：可选任意书籍作为母本在局域网提供数据，另一台设备输入 6 位配对码拉取；同步角色与音色设计、Base 语音参考音频、有声书配音编排与音频、角色扮演聊天记录；拉取覆盖前有二次确认，数据不经过云端
- 支持将同步数据导出为 ZIP 离线拷贝到另一台设备导入，导入时校验清单并整体替换数据，界面展示各阶段进度及章节/关系/编排/会话数量摘要
- 新增 Rust 同步模块（`sync.rs`），实现局域网主机启停、配对码与状态查询、分阶段同步、参考音频暂存与安装、ZIP 导出/导入等命令；修复网卡 IPv4 地址字节序转换，统一使用 `Ipv4Addr::from_bits(u32::from_be(s_addr))`

### 🎨 界面与组件体系

- 样式体系重构：原单体 `App.css` 拆分为 `src/styles/` 下按模块划分的样式文件（基础、组件原语、壳层、阅读、校对、角色、弹窗、有声书、音效等）并抽取统一设计令牌；新增 `src/components/ui/` 组件原语（按钮、输入框、下拉框、弹窗、标签、进度条、滑块、开关、提示、Toast 等），各页面逐步统一按钮/表单/选择器/弹窗交互与视觉
- 移动端 / 平板适配完善：统一响应式断点、底部安全区适配、Android 返回键按层级关闭草稿箱/面板/弹窗，优化触控尺寸与面板布局
- 本地模型管理改版：推荐外部模型与内置预置模型均按 Qwen / Gemma / GLM / DeepSeek / Llama 等家族分组，推荐模型提供一键复制拉取命令；内置模型下载支持镜像回退、磁盘空间检查、存储目录打开与引擎日志开关

### 🎬 剪辑工程导出（PR / 达芬奇）

- 有声书「音效与导出」新增「导出 PR / 达芬奇工程」：生成 FCP 7 XML（xmeml v5）多轨时间轴，Premiere Pro 与 DaVinci Resolve 均可直接导入；旁白、对白分轨，每条环境音独立音轨，保留音量与淡入淡出关键帧
- 时间轴复用混音的 `layoutAudiobookTimeline`，clip 位置、段间间隔与片尾留白和导出的 WAV 成品完全一致；环境音超出源时长时按源时长循环切分为多个 clip 引用同一媒体，与混音循环行为一致
- 工程统一打包为单个 ZIP（XML + `media/` 全部媒体）：配音按文件头识别容器（wav/mp3/m4a/ogg）原样导出，音效保留 sounddino 原始 MP3 不重编码；新增 Rust 命令 `audiobook_export_project` 支持桌面普通路径与 Android SAF `content://` 流式写出，Web 端直接下载 ZIP
- 兼容 DaVinci Resolve 导入：补空视频轨避免纯音频序列报「No valid sequences」，移除 FCP 7 不允许的 track `name` 子元素（轨道语义由 clipitem 名称体现），媒体 pathurl 使用合法 file URL 形式；XML 内媒体为相对路径，导入后重新链接到 `media` 目录即可

### 🎵 音效素材多来源

- 音效素材区改为来源标签页，除原有 sounddino 目录外新增四个来源：**Freesound**（官方 API，用户自备免费 Key，支持站内检索、分页加载与高清预览试听）、**淘声网 / 爱给网**（两站存在反爬与播放鉴权，降级为一键打开系统浏览器搜索页）、**本地导入**（导入本机音频，可试听、加轨并随工程导出）
- 新增「音效素材库管理」弹窗，集中处理音效库全生命周期：概览统计（分类/条数/更新日期、情感标注覆盖率、本地音效数量与体积）、下载与更新（增量补抓、强制重新获取、分类级进度与失败不中断）、AI 匹配情感（开始/继续标注、全部重标、停止、清除标签、情绪标签分布 Top 10）、删除（逐条或全部删除本地音效、清空 sounddino 目录并联动清除情感标签与音频缓存），危险操作均带行内二次确认
- 音效库状态条改为只读摘要 + 「管理素材库」入口，抓取与标注操作统一收进管理弹窗，避免同一套逻辑在面板与弹窗中重复实现
- 本地音效通过 `sfx-local://` 伪协议复用既有音频代理管线，预览、混音渲染与工程导出无需改动即可使用；新增真实时长解析，修复本地音效在导出工程中时长被兜底为 0.1 秒的问题

### ✨ 体验优化

- 有声书音效库改为按需获取：sounddino 音效目录不再随安装包/仓库分发，在「音效素材库管理」弹窗中点击「获取音效库」后才联网抓取并保存到本地数据目录（`sfx/*.json`），已获取的分类支持增量更新、失败分类下次补抓，并提供抓取进度与「重新获取」
- sounddino 音效情感标注单批条数由 80 提升至 500，显著减少 AI 请求次数；并发保持 3，兼顾云端与本地模型的输出上限
- 环境音候选区域新增「情绪内 / 全库」检索范围切换：默认在 AI 标注的情绪范围内检索，该情绪下搜不到时自动扩大到整个音效库并提示已降级；切到「全库」可跨情绪直接搜索，检索词留空时浏览全库热门音效
- 分段生成页的角色统计标签支持点击筛选：点击角色名只显示该角色的段落（段落内也只保留该角色片段），再次点击或「显示全部」恢复；角色名下方按角色性别着色底色条（男 / 女 / 其他），选中角色后在标签下方展示该角色的 Base 参考音频试听；工具栏四个 AI 操作按钮改用不同图标区分
- 已有环境音的段落，在试听按钮旁新增「插入环境音」按钮：可按段落搜索音效库并试听，确认后以段中位置插入一条手动环境音，插入后段落标记即时更新
- 文本对比弹窗桌面端尺寸放大：宽度提升至最大 1520px，主体最小高度约 68vh，输入区与结果区高度同步增加
- 有声书长列表滚动优化：返回顶部按钮拆分为独立组件并采用被动滚动监听与 rAF 节流，仅跨越阈值时更新状态；段落卡片与配音生成行启用 `content-visibility: auto` 跳过离屏渲染，降低移动端主线程卡顿

### 🐛 Bug 修复

- 修复文本对比弹窗点击「粘贴」时把默认带入的整本小说原文塞进可编辑输入框导致卡顿的问题：内容来自小说库时，进入粘贴模式前先清空为空白待编辑状态；手动输入或文件导入的内容切换粘贴模式时保持不变
- 修复文本对比弹窗移动端布局：标题栏与底部按钮贴合状态栏/手势条被遮挡，弹窗上下补充安全区内边距；输入区与结果区由左右两栏改为上下两栏，交换按钮改为上下方向；工具栏换行显示不再挤掉「粘贴」按钮，对比按钮铺满一行并保证触摸高度；结果区各有独立标题且不再同步滚动
- 修复文本对比移动端手动输入较长文本后，结果中另一侧全是占位行、看起来像空白的问题：移动端对比结果改为单栏统一视图（增删改用颜色区分）并自动定位到第一处差异；对比完成后退出手动编辑态，输入区恢复为段落展示
- 修复文本对比弹窗窄屏下长书名挤压标题栏、操作区被压成竖列及下拉框文字竖排溢出的问题：标题单行省略、移动端标题与操作区分行显示、按钮禁止压缩并在空间不足时换行；统一下拉框触发器文本单行省略
- 修复移动端按钮默认仅显示图标导致文本对比等页面操作按钮退化为无文字窄胶囊的问题，为关键操作按钮统一启用文字展示
- 修复有声书段落卡片移动端排版异常：场景选择器在纵向弹性布局中被拉伸导致卡片大量留白、「旁白指定」标签换行错位、主要操作按钮退化为纯图标方格；改为纯文本段落展示并去除成对首尾引号
- 修复有声书音效库加载时在 effect 内同步 setState 触发的级联渲染告警，空索引分支改为异步更新状态
- 修复类型收窄问题：未开启 `strict` 时为可辨识联合类型改用 `in` 判断错误分支，消除有声书草稿载入等处的 TypeScript 报错
- 优化自定义下拉框展开体验：打开时自动把当前选中项滚动到列表中部，章节等长列表不再需要从头翻找

### 🛠️ 工程与工具链

- 新增剪辑工程导出单元测试 5 个用例（xmeml 骨架、分轨与 clip 帧位置、环境音循环切分与 file 引用、音量关键帧、容器识别）；音效模块补充 Rust 单元测试（Freesound 字段映射、许可协议归一化、音频文件名穿越防护）；补充有声书切分与保真校验、草稿导入校验、音效库、本地情感配置、Android 返回键等测试；前端 31 个测试文件、514 个用例全部通过
- 版本号提升至 `0.24.0`

## v0.23.0 (2026-12-08)

### 📱 Android 本地朗读

- Android arm64 支持内置本地 TTS：新增 `prepare-android-tts.sh` 交叉编译 llama.cpp 与 CrispASR，打入 APK `jniLibs`，通过 `ApplicationInfo.nativeLibraryDir` 定位运行时；llama-server 伪名为 `libllama_server.so` 由系统释放后执行
- Android VoiceDesign 改为 C ABI 进程内会话（无子进程、无端口），状态面板显示「内置 CrispASR（进程内）」，本地 TTS 面板提示 GPU 层数固定为 0、上下文上限 2048
- 新增 `build-local-llm` GitHub Actions 任务，产出 arm64 `local-llm` APK/AAB；构建环境升级到 NDK 29.0.13846066、build-tools 35.0.0，并加入 `verify-android-16kb.sh` 校验 APK 对齐与 ELF `p_align`（16KB page size）
- `llama-cpp-2` 依赖按平台拆分：Android 使用 `android-static-stdcxx` 静态链接 libc++，避免 APK 缺 `libc++_shared.so` 导致运行时加载失败；`build.rs` 在 Android arm64 链接 `libcrispasr`
- 引入 `vendor/gemm-common` 补丁，补齐 aarch64 fp16 向量指令的 `target_feature` 标注，修复 `instruction requires: fullfp16` 构建失败
- README 补充桌面 / Android debug 打包、`adb` 安装、WebView 远程调试（`chrome://inspect`）与 Android 模型体积建议（≤2GB）

### 💾 全量备份与恢复

- 「数据管理」新增「备份全部数据 / 导入备份」：备份包含书籍正文、角色、API 设置与密钥、本地模型、替换词等全部应用数据，打包为单个 ZIP
- Rust 端新增流式 ZIP 导出与安全恢复（`backup.rs`）：先校验应用数据清单（格式、版本、字段类型、键名前缀），恢复时限制路径穿越、同名文件覆盖，并通过临时文件原子替换
- Web 版新增 `/api/backup/export` 与 `/api/backup/import` 接口，支持浏览器下载与上传备份；导入前二次确认，完成后自动重新加载应用
- 导出前等待小说正文与文件写入队列落盘（`flushNovelTextWrites` / `flushNovelStorageWrites`），并新增 `secureStorageSetAsync`，确保 API Key 等加密配置写入完成
- 备份文件含 API Key，界面明确提示妥善保管

### 🎙️ 角色参考音频

- 角色编辑新增「使用 CrispASR 生成参考音频」：可试听、重新生成、保留或放弃，保存后作为该角色的 Base TTS 参考音频
- 本地朗读、剧本朗读与角色扮演优先使用角色专属参考音频，角色卡片支持直接播放已保存的参考音频
- VoiceDesign 指令统一通过 `buildVoiceDesignInstruction` 构造，强制在最前写明性别与年龄（含方言），AI 生成音色描述的提示词同步强化该约束，减少角色音色跑偏

### ✨ 体验优化

- 本地整段朗读支持滚动预分析：首批 4 段分析完成即开始合成播放，后续段落边朗读边补充，无需等待全章分析完成；新增「滚动预分析」开关
- 本地情感分析新增章节级角色追踪 `LocalSpeakerTracker`：利用段内连续对白、跨段继承、双人交替与场景分隔符补全说话人，减少无标记对白误判为旁白；新增「角色追踪」开关，开启时忽略旧缓存结果
- 本地 TTS 配置新增一键下载 Qwen3-TTS Q8_0 主模型（约 1.7GB）
- 平板适配：移动断点由 768px 调整为 960px，新增 961–1280px 平板断点；平板/手机顶部菜单收纳「导出修改版本 / 导出全部数据」；`viewport-fit=cover` 适配刘海屏
- 角色卡片编辑态保留头部信息与操作按钮，事件列表默认折叠，长列表操作更顺手

### 🛠️ 工程与工具链

- Docker 构建新增 `CARGO_OFFICIAL=1` 参数：境外 CI 移除 `rsproxy` 镜像替换并回退官方 crates.io；Docker 发布工作流改用官方 rustup / npm / Ubuntu 源，修复境外 runner 安装失败
- 升级 GitHub Actions 依赖：`setup-java` v6、`setup-buildx-action` v4、`build-push-action` v7、`dockerhub-description` v5、`checkout` v7、`setup-node` v7、`pnpm/action-setup` v6、`upload-artifact` v7
- 前端测试 26 个文件、421 个用例全部通过；`signing.config.json` 版本与指纹校验通过
- 版本号提升至 `0.23.0`

## v0.22.0 (2026-12-06)

### 🐛 Bug 修复

- 修复首页「文本对比」左侧粘贴外部文本后被默认当前小说覆盖的问题；默认小说仅在每次打开弹窗时初始化，粘贴或清空后不再重复回填
- 修复本地模型下载进度监听在组件卸载后可能残留的问题，并补齐 Hooks 依赖，避免过期闭包与无效订阅
- 修复 `secureStorage` 在 Web Crypto AES-GCM 不可用时误删无法解密的旧数据；新增 v0.10.x XOR 密钥的一次性迁移，只接受可打印 ASCII 结果，避免乱码覆盖已保存的 API Key
- 修复 AI 客户端重试等待无法被取消的问题：支持服务端 `Retry-After` 响应头（秒数或 HTTP 日期，上限 60s），重试等待可被 `AbortSignal` 中断，并在等待结束后移除监听器避免泄漏
- 修复 Web 端「下载应用」镜像源一直失败的问题：镜像 URL 拼接改用 gh-proxy 官方文档要求的完整前缀格式（`https://gh-proxy.com/https://github.com/...`），旧实现误用 `pathname` 导致 404；移除已失效的 `ghproxy.net` / `ghproxy.com` / `gh.api.99988866.xyz` / `mirror.ghproxy.com`，保留实测可用的 `gh-proxy.com` 与 `gh-proxy.org`；fetch 因 CORS/网络失败时自动回退浏览器原生下载，避免误报「下载失败」
- 修复文本对比弹窗「直接打字输入无效、点开始对比无反应」的问题：粘贴模式 textarea 此前只监听 `onPaste`，用户直接打字不触发 state 更新，导致按钮一直 disabled；改为受控 textarea，打字实时写入 state，粘贴仍立即生效
- 修复章节识别遗漏「〇」（U+3007）的问题：`第〇章` / `第〇卷` / `〇章` 均可正确切分为章节或分卷（`chapterSplit` 卷名与章节号正则、`isDefaultChapterTitle`），TTS 大事记按章节名匹配时去除卷前缀也兼容「〇」
- 修复批量应用校对修订时同一段落重复字词被改到错误位置的问题：`replaceParagraphTextBatch` 改用 AI 返回的 `startIndex` / `endIndex` 区间优先定位（`replaceTextInParagraph`），不再简单取首次出现的 `indexOf`
- 修复阅读面板章节列表滚动定位、校对面板高亮段落滚动的 `setTimeout` 未清理问题，快速切换章节时不再被旧定时器滚到错误位置
- 修复「整理关系」跳过列表以数组索引作 key 导致删除时可能错删/错位的问题：每条跳过关系生成稳定 id，按 id 过滤移除
- 修复 AI 请求输出预算下限被设为 131072、超过部分模型最大输出上限而被拒绝的问题，恢复为最小 65536 tokens

### ✨ 体验优化

- 「下载应用」弹窗：桌面端默认只显示当前平台的安装包，新增「显示全部平台安装包」开关（网页版默认开启全部下载项）；内置模型推理架构（`local-llm`）与标准版安装包用徽标明确区分并标注名称，标准版排序在前；下载源选择弹窗标题同步带上版本标识
- 「下载应用」弹窗：API 源选择由下拉框改为「直连 / 代理 1 / 代理 2」radio 选项，默认选中「直连」
- 首页与弹窗状态接入 URL 编码：当前页面（首页/主界面，`home` 参数）与打开的弹窗（下载应用/文本对比，`modal` 参数）写入 URL，整页刷新后自动回落原状态；点标题回首页后刷新不再被 `bookId` 拉回主界面；无弹窗时主界面的书籍/章节/阅读模式仍按原 URL 同步正确回落
- 首页按钮文案按实际运行目标显示（「立即体验 macOS App」「使用 Windows 版」等）：新增 `getBuildTarget` / `getBuildTargetLabel`，桌面端按宿主系统、网页版按编译期常量区分；同时修复普通浏览器跑 dev 时仅凭 userAgent 就被误判为桌面端的问题

### 🔐 Web 版安全加固

- Web 模式新增可选访问令牌校验（`PROOFREADER_AUTH_TOKEN`），覆盖 `/api/rpc`、`/api/events`、`/api/llm/stream` 与 `/api/fs/*`；支持 `X-Auth-Token` 请求头、`Authorization: Bearer`、`?token=` 查询参数三种携带方式；未配置时保持开放并在启动日志打印可信网络警告
- Web RPC 路径收敛为白名单：`llm_import_model`、`emotion_local_import_dir`、本地 TTS / VoiceDesign 的 `binaryPath` / `modelPath` / `mmprojPath` / `codecPath` 等路径参数改为运行时路径校验函数，防止越权读取或执行任意二进制
- 非安全上下文（HTTP + 局域网 IP）下 Web Crypto 不可用，启动时提示 API Key 等敏感配置将以明文保存在浏览器中，建议改用 HTTPS 或 localhost 访问
- 前端新增 `src/lib/backend/auth.ts`：从 URL `?token=` 读取并持久化到 `localStorage`，自动附加到 fetch 请求头与 SSE 查询参数；`docker-compose.web.yml` / `docker-compose.web-example.yml` 与 `DOCKER.md` 同步补充令牌配置说明

### ⚡ 性能优化

- `textDiff` 行级 LCS 超过 2000×2000 行时降级为块级对比，避免整本小说对比触发 O(n·m) 内存暴涨与卡死；精细配对限制位置距离（≤20）、相似度计算次数与配对数（≤200），防止差异行过多时退化为 O(n²)
- `novelStore` 小说全文落盘新增 1200ms 防抖（`scheduleNovelSave` / `flushPendingSave` / `cancelPendingSave`），频繁编辑不再每次重写整本文件；切换小说时立即落盘，删除小说时丢弃待写内容；页面隐藏 / 卸载（`pagehide` / `visibilitychange`）时立即落盘，避免防抖窗口内关闭丢失最后一次修订

### 🧪 测试

- 新增 `useAICheck` 与 `useTTS` 单元测试（27 个用例），覆盖取消 / abort 信号传播、并发信号量上限、错误与重试路径、状态机流转与事件订阅清理
- 新增 `textDiff` 大文本降级用例（10 个）、`novelStore` 落盘防抖与持久化用例（3 个）
- 新增 `runtime` 平台检测用例（9 个）与 `githubApi` 镜像 URL 拼接 / 下载兜底用例（9 个），锁定 Web 端不再误判为桌面端、镜像源拼接格式与 CORS 失败回退行为
- 新增章节切分「〇」数字用例（2 个）、URL `home` / `modal` 参数解析与回写用例（4 个）、同段落重复字词按区间替换用例（1 个）

### 🎨 样式令牌化

- `tokens.css` 新增扩展令牌：校对错误类型色 `--error-*`、红 / 绿 / 蓝 / 紫语义色与 `--*-rgb` 分量、`--sheen-*` / `--scrim-*` 补充、阅读背景预设 `--reading-*`、提供商品牌色 `--brand-*`、关系图装饰色 `--art-*`
- `ProofreadPanel` 错误类型颜色、`ReaderPanel` 阅读主题预设、`ConfigModal` 提供商品牌色均改用令牌；`App.css` 颜色字面量归零（仅保留一条历史说明注释）
- 内联样式从 99 处收敛到 20 处（剩余为进度百分比、`transform` 等必须动态计算的值），`LocalModelSettings` 等组件的静态内联样式全部迁移到 CSS 类

### 🛠️ 工程与工具链

- 升级 Tauri 前端与 Rust 依赖并统一版本：`tauri` / `@tauri-apps/api` 2.13.0、文件插件 2.8.0、对话框插件 2.9.0、通知插件 2.8.1，修复桌面构建的版本不匹配检查
- Rust 工具链切换到 stable（当前 1.100.1），满足新版 Tauri crate 的最低工具链要求；`local-llm` 完整桌面构建通过
- 升级 TypeScript 7.0.2、Vite 8.4.1、Vitest 5.1.2、ESLint 10.16.0、typescript-eslint 8.74.0、lucide-react 1.87.0、chinese-conv 4.1.0 等依赖
- TypeScript 7 与 TS 6 API 并存：构建使用 TS 7，typescript-eslint 继续使用兼容 API，消除 peer 依赖冲突
- 适配新版 ESLint 推荐规则：保留异常 `cause`，清理无效赋值与正则转义；全部 Hooks 依赖警告已修复，Lint 达到 0 错误、0 警告
- Docker 发布工作流新增 Docker Hub 仓库短描述与 Overview 同步；使用独立 Hub README 避开 25,000 字符限制，描述同步失败不阻断镜像发布
- 前端测试：404 个通过；TypeScript / Vite 构建、ESLint、`local-llm` Tauri 发布构建均通过
- 版本号提升至 `0.22.0`

## v0.21.0 (2026-11-09)

### ✨ 功能更新

**Web 版部署支持**
- 新增纯 Web 版部署方案：浏览器直接访问完整应用，无需 noVNC 远程桌面；局域网自用、无鉴权，默认监听 `0.0.0.0:8080`
- 同仓库双模式：前端按运行时自动切换 Tauri IPC / HTTP RPC，桌面版行为完全不变
- 首版覆盖全部功能：AI 校对（云端 + 本地 llama.cpp）、本地 TTS、VoiceDesign、情感分析、角色管理、文本对比
- 新增「从服务器目录导入」：小说文件来自服务端挂载目录，网页内弹窗浏览选择 txt / epub 后直接解析导入
- 服务端文件浏览 API 严格 `canonicalize` 校验，读取限定在允许根目录内（上限 200MB），防止越权访问
- 新增 `Dockerfile.web` 与 `docker-compose.web.yml` / `docker-compose.web-example.yml`：独立 Web 镜像（无需 Xvfb/VNC/音频库），`EXPOSE 8080`，带 `/api/health` 健康检查；`DOCKER.md` 同步补充 Web 部署指南

### 🛠️ 工程与工具链

- Rust 侧拆分平台无关服务层：新增 `paths.rs`（统一桌面 / Web 数据目录解析，支持 `PROOFREADER_DATA_DIR` 等环境变量）、`events.rs`（`EventSink` 抽象，桌面走 `app.emit`、Web 走 SSE 广播）、`llm/service.rs`（从 commands 迁出业务逻辑）
- 新增 `src-tauri/src/web/` 模块：axum 装配、`POST /api/rpc` 命令分发、`GET /api/events` SSE 事件推送（含心跳、禁用缓冲）、`/api/llm/stream` 流式推理、文件浏览接口；Web 入口 `bin/proofreader-web.rs` 与 `web-server` Cargo feature
- 前端新增 `src/lib/backend/` 适配层：统一 `invoke` / `listen` / 文件选择接口，新增 `ServerFilePickerModal` 服务器文件选择弹窗与 `filePickerStore`
- Web 模式默认 `PROOFREADER_LLM_GPU_LAYERS=0`，推理互斥忙时返回 409，避免打满 blocking 线程池
- 版本号提升至 `0.21.0`

## v0.20.0 (2026-11-08)

### ✨ 功能更新

**英文小说支持**
- 导入时自动检测小说语言（中文 / 英文）并记录到小说数据，校对、朗读、EPUB 导出均按语言切换
- 新增英文 txt 预处理：清理行首 `¡¡¡¡` 等电子书缩进标记，按版面宽度硬折行的文本自动重排为「一行一段」（EPUB 来源不重排）
- 英文章节识别升级：支持 `CHAPTER ONE`、`Chapter 1: Title`、`- CHAPTER ONE -`、`Prologue` / `Epilogue` 等形态，兼容 OCR 拆字与大小写混乱；自动丢弃只有标题的目录页条目；无标题时回退 `Chapter N`
- 非 UTF-8 文本按 CJK 占比区分 GBK 中文与 Windows-1252 西文，避免英文电子书被解码成乱码
- EPUB 导出按小说语言写入 `xml:lang`，改善 Kindle / Apple Books 的断词、连字与朗读发音
- AI 校对：英文小说自动使用英文系统 prompt（单段 / 章节 / 双段 / 本地模型）；用户自定义 prompt 时仍尊重自定义配置
- 本地情感分析：英文段落新增 `said Harry` / `Harry said` 等说话人识别规则

**AI 角色分析加速**
- 开始分析时先发送「小说名 + 作者」，让模型自评是否认识该作品；命中则直接生成角色与关系，跳过全文分批分析，显著节省 token
- 严格判定门槛：同名作品、译名不确定、模糊印象一律返回未知，禁止编造角色、关系与章节出处
- 未命中或请求失败时自动回退原有全文分析流程，用户无感知
- 角色字段输出语言跟随小说语言（中文 / 英文），枚举值保持统一的英文枚举
- 命中已知知识时，完成通知、Toast 与确认弹窗会标注来源，提示建议抽查

**本地情感分析（离线朗读标注）**
- 集成 `liudev/roberta-multilabel-28-3-classes`：中文 RoBERTa 多标签模型，覆盖 28 种细粒度情绪 + 3 种情感基调
- 新增 Rust 侧 candle 推理模块 `emotion.rs`：直接加载 safetensors 并在 CPU 上运行 BERT，无需 Python / ONNX Runtime
- 新增「设置 → 情感分析」独立标签页与模型下载（约 390MB，支持 HuggingFace 镜像回退）、状态查询、测试分析与释放内存
- 阅读模式「语音设置」面板新增「情感分析」入口，可直接跳转到对应设置页
- 支持「导入本地模型」：选择包含 config.json / tokenizer.json / model.safetensors 的本地目录，校验后复制到应用模型目录，解决 HuggingFace / hf-mirror 下载失败时无法使用的问题
- 「测试分析」支持自定义输入：可直接输入/粘贴段落并填写可选上文，测试本地情感模型的实时判断结果
- 测试结果新增「标注后文本」预览：按情感朗读的真实流程输出 `(情绪,语调)` 标签、逐段说话人/情绪/语速，并可一键复制
- 测试结果同时展示「敏感词替换后」文本，便于确认 TTS 请求阶段实际使用的正文；未命中规则时明确提示
- 开启后，阅读模式的逐段朗读与整段朗读改为本地情感分析：按引号切分旁白/对话、结合角色名与说话动词识别说话人，并映射为情绪/语调/语速标签
- 本地分析自动使用当前段落前两段作为上文，与模型训练时的双句输入保持一致；无上文时传空字符串
- 采用模型作者推荐的高查准率阈值，低置信度回退「平静」，避免过度演绎
- 本地情感分析不依赖 AI API Key；配合本地 TTS 引擎可完全断网、零成本生成语音

### 🐛 Bug 修复

- 修复本地 VoiceDesign 朗读中个别句子音频生成失败后播放队列卡死、后续音频被当作过期项丢弃的问题；失败句会自动重试一次并跳过，不再中断整段朗读
- 切换章节 / 停止朗读导致的中止不再误报为「生成音频失败」，并在日志中补充真实错误信息

### 🔐 依赖与安全

- 更新前端依赖：Vite 8.3.6、Vitest 5.1.0、jsdom 31.0.0、lucide-react 1.70.0、Tailwind CSS 4.3.5（含 `@tailwindcss/vite`）、Zustand 5.1.0、`@vitejs/plugin-react` 6.2.1 等
- TypeScript 降至 6.0.3：typescript-eslint 尚不支持 TS 7 原生版，恢复 ESLint 可用性并消除 peer 依赖告警
- 更新 Rust 依赖（`cargo update`），桌面与 Android 目标均重新通过编译检查
- `pnpm audit` 清零：升级 vite / jsdom(undici) / eslint(zod) / postcss(source-map-js) 相关依赖，并通过 `pnpm-workspace.yaml` 的 override 将 `minimatch` 提升到 11.0.1，修复 glob 放大 DoS
- 新增 README 平台与构建版本支持矩阵，说明正常版 / LLM cmake 版在各平台的能力差异
- 修复 Android x86_64 / Windows x64 构建失败：`candle-core 0.11.1` 的 x86 量化内核在非 `unsafe` 块调用 `__cpuid_count`；通过 `src-tauri/vendor/candle-core` 本地补丁 + `[patch.crates-io]` 修复
- 修复 Android 端本地情感模型加载失败：兼容 `bert.` / `roberta.` / `model.` / 无前缀权重，pooler 与分类头同步适配；失败时输出模型键名诊断
- 下载/导入情感模型时校验 safetensors 头、必需键与文件长度，提前拦截不完整或错误文件

### 🛠️ 工程与工具链

- 新增 `src/utils/language.ts`：小说语言检测、英文缩进符清理与软换行重排
- 新增 `Dockerfile` / `docker-compose.yml` / `docker/entrypoint.sh`：容器化运行 Linux 版，通过 noVNC 在浏览器访问，默认编译内置推理
- 新增 `DOCKER.md` 部署指南，覆盖推理配置、数据持久化、反向代理、安全与故障排查
- 修复 Docker 构建因 pnpm 9 不识别 `pnpm-workspace.yaml` 中的 overrides 导致 `--frozen-lockfile` 失败；统一 pnpm 版本为 12.18.0
- 新增 GitHub Actions 工作流 `docker.yml`，在发布流程中随 `v*` 标签构建镜像并推送 GHCR，可选同时推送 Docker Hub
- 新增语言、英文章节识别、编码区分与 AI 角色识别的单元测试
- 修复发布签名自检失败：版本更新后未重新计算 `signing.config.json` 的 `configKey`，导致 `--strict` 校验中止所有构建
- 前端测试：339 个通过
- 版本号提升至 `0.20.0`

## v0.18.0 (2026-11-03)

### ✨ 功能更新

**本地 TTS 引擎体系**
- 新增「本地 Base」引擎：常驻 `llama-server` 加载主 GGUF + `mmproj`，逐句调用 `/tts` 离线合成，无需 API Key
- 新增「本地 VoiceDesign」引擎：常驻 CrispASR，支持自然语言音色描述，无需参考音频
- 新增「外部本地 TTS 服务」引擎：兼容任意 OpenAI 风格 `POST /v1/audio/speech` 服务
- 三种引擎可在「设置 → 语音朗读 (TTS) → 本地引擎」中切换，切换时自动释放另一套服务的内存
- 本地合成支持播放倍率语速、音量控制、WAV/MP3/OGG 自动识别与逐句缓存

**音色与情感**
- Base 引擎支持参考音频克隆音色；未提供参考音频时自动生成并缓存默认音色，避免逐句换声
- VoiceDesign 支持角色卡「音色设计描述」，情感朗读/剧本/角色扮演时优先使用角色自己的描述
- 外部服务支持按角色性别自动分配男/女音色（默认长乐/白芷，可自定义）
- 外部服务支持情感标签透传：`<laugh>`、`<sigh>`、`<chuckle>`、`<cough>`、`<sniffle>`、`<groan>`、`<yawn>`、`<gasp>`
- 支持将 `[叹气]`、`（轻笑）` 等括号提示转换为对应情感标签
- 外部服务设置新增「试听文本」与「替换后实际发送」预览

**模型与运行时管理**
- 支持自动检测应用模型目录中的主模型、`mmproj`、VoiceDesign talker/codec
- 支持自动下载缺失的 `mmproj`、VoiceDesign talker/codec
- 支持自动安装 llama.cpp `llama-server` 与 CrispASR 运行时
- 本地 TTS 不再自动扫描 `~/Downloads`，模型统一从应用数据目录读取，避免 macOS 反复请求下载目录权限
- LM Studio 模型列表支持 `/api/v1/models` 的 `models[].key` 结构，模型下拉框可正常填充；保留 `/v1/models`、`/api/v0/models` 回退

### 🐛 Bug 修复

- 修复本地 TTS / 外部 TTS 在设置页试听等直接调用路径未执行敏感词替换的问题
- 敏感词替换统一到所有 TTS 合成入口，并避免重复替换
- 敏感词规则前后误带空格导致正文不匹配的问题；录入、读取和使用时自动 `trim`，并迁移旧规则
- 音频缓存键加入敏感词规则指纹，规则变化后自动失效，避免继续播放旧规则音频
- 修复外部 TTS 服务缺少 CORS 头时 WebView 报 `Load failed` 的问题；外部请求改由 Rust `reqwest` 代发
- 修复 `ScriptPanel`、`RoleplayModal` 在本地/外部模式仍检查 MiMo API Key 的问题
- 修复播放器把本地 WAV 固定按 MP3 类型播放的问题
- 修复 LM Studio 扫描/模型列表解析与旧版 TTS 配置缺少新字段时的迁移问题

### ♻️ 优化

- 大模型文件迁移到应用数据目录（硬链接，不额外占用磁盘），应用不再需要下载目录权限
- 本地 TTS 服务加载失败时展示服务日志尾部，便于排查
- 本地服务启动失败、进程退出、退出应用时统一清理子进程
- 设置页对模型、codec、运行时的检测状态与缺失项给出明确提示
- 「数据管理」新增 macOS 完全磁盘访问权限引导：一键打开系统设置，说明手动添加方式与权限失效场景

### 🛠️ 工程与工具链

- 新增 `local_tts.rs`、`voice_design.rs`、`external_tts.rs` 后端模块
- 新增 `localTts.ts`、`ttsVoice.ts`、`LocalTTSConfigSection.tsx`、`VoiceDesignTTSConfigSection.tsx`、`ExternalTTSConfigSection.tsx`
- 新增本地/外部 TTS 单元测试、敏感词替换测试、音色分配测试、LM Studio 模型列表测试
- 前端测试：297 个通过；Rust 单测：11 个通过，本地/外部 TTS 端到端测试通过
- 版本号提升至 `0.18.0`

## v0.17.0 (2026-10-14)

### ✨ 功能更新

**EPUB 导出升级**
- 正文前新增目录页 `toc.xhtml`，章节跳转更直观
- 支持附加附录内容：角色信息、大事记、角色关系，导出时从 `characterStore` 自动采集

**角色扮演·消息分支**
- 编辑或重新生成消息不再覆盖原文，改为创建独立分支，原对话链完整保留
- 消息气泡显示 `‹ n/N ›` 切换器，切换分支时整条后续回复链随之切换
- 新增「分支预览」弹窗，展示总消息数、我的发言数与全部分支点
- 取代原先的「修改前 / 修改后」两态切换

**角色扮演工具栏重构**
- 在场角色改为左侧下拉菜单，右侧新增「重新开始新对话」「分支预览」「聊天设置」
- 「聊天设置」内集中管理邀请 / 移除角色与删除聊天
- 邀请角色入场时立即生成一条入场发言，衔接更自然

**变体字 / 繁体字检查支持勾选**
- `CJKVariantsModal` 新增复选框与全选，可逐条挑选要替换的条目
- 主操作按钮变为「替换选中 (N 处)」，扫描入口移至底部

**移动端 Header 改版**
- 收纳为「搜索 / 主题 / 设置 / 更多菜单」，更多菜单内含导出小说、导出 EPUB、保存、缓存、角色扮演

**错误边界**
- `ErrorBoundary` 从内联样式改为结构化错误页（图标 + 标题 + 重试按钮），风格与全局设计系统统一

### 🐛 Bug 修复

- 修复本地模型设置页在引擎未就绪时仍展示详细配置项的问题
- 修复下拉选择器（`Select`）无法正常关闭的问题：改用 `pointerdown` 触发，并支持点击触发按钮切换开合

### ♻️ 优化

- **按钮体系统一**：`Button.tsx` 移除 `primary` 变体，全站 `btn-primary` 统一为 `.btn`，消除主 / 次按钮样式冗余
- 统一空状态与列表结构：空状态图标由 48px 缩至 24px，多处列表头布局归一
- ConfigModal 中「管理替换规则」入口移至底部操作栏，与其它设置项入口对齐
- **AI 请求缓存友好**：角色扮演与大事件生成不再截断历史对话（原 `slice(-20)` / 单轮 messages），改为累积完整上下文，命中大模型前缀缓存，降低重复计费

### 🛠️ 工程与工具链

**包体积优化**
- Rust `[profile.release]` 启用 `opt-level="s"`、`lto="thin"`、`codegen-units=1`、`strip=true`，桌面可执行文件体积下降约 30%
- Android 启用 R8 资源压缩（`isShrinkResources = true`），并同步更新补丁模板避免 CI 重新生成配置时被覆盖
- `public/icons` 图标瘦身（favicon 264KB → 17KB、icon 310KB → 29KB）
- Android 通用包默认排除 x86 / x86_64 模拟器专用 ABI，仅保留 arm64-v8a 与 armeabi-v7a，通用包体积由约 57MB 降至约 24MB

**Android 打包管线修正**
- 明确 `tauri android build --target` 只决定包内容，不影响产物路径：AGP 默认装配 `universal` 风味，仅传 `--target aarch64` 时产物仍落在 `apk/universal/release/app-universal-release.apk`
- CI 与 `build:release` 脚本统一追加 `--split-per-abi`，改用按架构命名的风味，路径与文件名同架构对应
- `rename-android-artifacts.mjs` 新增 `resolveArchFromPackage`，从包内实际 `lib/<abi>/` 目录（AAB 为 `base/lib/<abi>/`）推导架构后缀，避免两个架构产出同名文件
- `RustPlugin.kt` 中 universal 默认 ABI 移除 x86 / x86_64
- `build.yml` 移除 x86_64 构建任务，release job 补充 `DSH_ALLOW_UNSIGNED`
- 修复 `build-release.mjs` 默认架构值 `arm64` 被 CLI 拒绝的问题，改为 `aarch64`（取值同 `tauri android build --target`）

**其它**
- 版本一致性：`package.json`、`tauri.conf.json`、`Cargo.toml`、`signing.config.json`、`Cargo.lock` 统一为 `0.17.0`
- `.gitignore` 新增 `graphify-out`
- 更新 `README.md` 构建章节与 `docs/RELEASE_SIGNING.md` 产物命名说明，补充 Android 签名测试用例

---

## v0.16.0 (2026-10-03)

### ✨ 功能更新

**本地大模型集成（Rust 原生 llama.cpp 推理）**
- 支持三种模型来源：云端 API、本地外部服务（Ollama / LM Studio / vLLM）、内置模型（Rust 原生推理）
- 内置推理引擎基于 llama-cpp-2 v0.1.158，通过 `cargo build --features local-llm` 启用，macOS 默认启用 Metal GPU 加速
- 新增 11 个 Tauri Command：`llm_get_status`、`llm_load_model`、`llm_unload_model`、`llm_inference`、`llm_inference_stream`、`llm_download_model`、`llm_delete_model`、`llm_get_system_info`、`llm_scan_models`、`llm_import_model`、`llm_open_models_dir`
- 首次启动引导：新用户首次打开时自动弹出引导窗口，三选一快速上手（配置云端 API / 连接 Ollama / 下载内置模型）
- `sendChatCompletionAuto` 统一路由：根据 `modelSource` 自动分流云端 fetch / 本地外部覆盖 / 内置 Tauri invoke

**内置中文文本纠错模型**
- 预置 `QuantFactory/chinese-text-correction-1.5b-GGUF`（Q4_K_M 量化，约 1.1 GB），擅长语法和语义纠错
- 新增预置 `Qwen3.8-4B-Distill (Q6_K)`（约 4.2 GB），提供更强的通用纠错能力，可选下载
- 支持从 HuggingFace 流式下载，实时进度通过 `llm-download-progress` 事件推送
- 支持用户手动导入本地已下载的 `.gguf` 文件，同名冲突自动加 `_1` 后缀
- 自动扫描模型目录，识别用户导入模型与预置模型
- 系统资源检测（内存/磁盘可用空间），智能推荐适配模型（≥16GB 推荐 7B，否则 1.5B）
- 「导入模型」区域新增「打开文件夹」按钮，一键在系统文件管理器中打开模型存储目录（macOS/Windows/Linux）

**本地外部服务增强**
- 支持 LM Studio 启用 API Key 鉴权（"Server → Require API Key"），留空则不携带 Authorization 头，不影响 Ollama 等无鉴权服务
- 服务地址自动规范化：剥离误粘贴的 API 路径后缀（如 `http://localhost:1234/api/v1/chat`、`http://localhost:1234/v1/chat/completions` → 恢复为 `http://localhost:1234`），兼容非标准端口
- 服务连接检测遇 401/403 时提示「服务要求 API Key，请填写正确的密钥」

**设置页布局重构**
- 标签页从 6 个精简为 5 个：「AI 模型」「校对引擎」「语音朗读」「数据管理」「开发者工具」
- 原「设置」标签页拆分：校对相关配置（并发/熄屏）并入「校对引擎」，调试开关与日志并入「开发者工具」
- Prompt 模板从独立标签页降级为「校对引擎」的子区域（Prompt 是校对的上游配置，关系紧密）
- API 使用统计从「设置」页迁入「数据管理」
- 原「日志」独立标签页并入「开发者工具」（调试开关 + 日志列表 + 关于区域）
- 底部操作栏统一为「关闭」+「保存所有设置」，减少条件分支，简化交互逻辑
- 提供商网格精简：移除 lmstudio / ollama / vllm，统一归入「本地服务」来源选择

**开发者工具**
- 合并原「调试开关」与「日志」标签页，统一展示
- 新增「关于」区域，显示应用版本号

### 🐛 Bug 修复

- 修复 Rust `engine.rs` 中 `InferenceConfig` 字段在默认构建（未启用 `local-llm` feature）下误报 dead_code 的问题（条件豁免，feature 开启时仍保留完整检查）
- 修复非标准端口本地服务端点（如 `127.0.0.1:61843`）URL 拼接缺少 `/v1` 路径的问题
- 修复 Android 端无法访问局域网明文 HTTP 本地服务（如 Mac 上运行的 LM Studio `http://192.168.x.x:1234`）的问题，release 构建同步启用 `usesCleartextTraffic`
- 修复 Android 端下载模型时报「创建模型目录失败: Read-only file system」的问题，模型存储目录改用 Tauri `app_data_dir` 应用私有目录（`/data/data/<包名>/files/novel-proofreader/models`）
- 修复内置纠错模型（ChineseErrorCorrector 等）在「按章批量校对」「双段落校对」下错误漏检的问题：内置模型路径统一改为逐段处理，Prompt 明确要求只输出纠正后的完整句子，并正则清洗 `<RichMediaReference>...</RichMediaReference>` 思考过程块后再做 diff 分析

### ♻️ 优化

- 新增 `normalizeLocalEndpoint` 工具函数，统一规范化本地服务端点（去除尾部斜杠、剥离误粘贴的 API 路径后缀），覆盖服务检测、模型获取、推理测试、校对路由、流式调用全链路
- 本地模型模式使用简化版校对 Prompt，降低本地模型推理负担
- 预置模型下载采用临时文件（`.download` 后缀）+ 原子重命名，避免下载中断导致文件损坏
- 模型下载韧性增强：HuggingFace 主站请求失败时自动回退 `hf-mirror.com` 镜像；HTTP 客户端改用 `rustls-tls`（纯 Rust TLS，规避 Android 交叉编译缺少 OpenSSL 的问题），设置 30 秒连接超时与 10 分钟总超时；错误日志通过 `format_error_chain` 输出完整错误链（DNS/TLS 握手/超时等根因一目了然）
- 内置模型日志降噪：默认静默 llama.cpp 的技术细节输出（llama_context 构建、ggml_metal 初始化、KV 缓存分配、调度保留过程等），仅保留带 `[LLM]` 标记的输入/输出业务日志
- **校对模块架构重构**：段落 / 按章 / 双段落三种校对模式的错误处理收敛为统一管线（新增 `utils/proofreadPipeline.ts`），过滤（无错误标记/空文本/相同文本/忽略词）、定位（column→精确→空白不敏感→模糊→跨段落 fallback）、`anomaly_no` 本地验证、结果去重合并各只维护一份，消除原先三处重复实现；`checkChapter` 从约 670 行拆分为章节/段落两个模块级执行函数
- 三个校对 Prompt（段落/章节/双段落）中重复的类型说明、上下文完整性规则、变体字精校规则提取为共享常量，规则变更只需修改一处
- 章节批量校对补齐与段落模式一致的客户端防护：忽略词二次过滤、`anomaly_no` 本地验证与修复文本覆盖；双段落响应对象/数组两种格式由同一解析器统一处理

### 🛠️ 工程与工具链

- llama-cpp-2 作为可选依赖（`local-llm = ["dep:llama-cpp-2"]`），默认关闭以保 Android/CI 兼容
- 新增 `src-tauri/src/llm/` 模块：`engine.rs`（推理核心）、`memory.rs`（系统资源检测）、`model_manager.rs`（模型列表/下载/导入/扫描）
- 新增 Rust 单元测试（engine feature 门控、memory 资源检测、model_manager 模型列表）
- 前端新增 4 个 `normalizeLocalEndpoint` 单元测试，覆盖常见误粘贴场景
- 新增 29 个校对管线单元测试（三种模式的过滤/定位/解析、内置模型纠正文本 diff、统一响应入口、store 合并去重），前端测试总数达 246 个
- CI 发布矩阵扩展：`build.yml`、`macos.yml`、`windows.yml`、`linux.yml` 新增 `build-local-llm` 任务，以 `--features local-llm` 构建内置模型推理版本，产物统一加 `-local-llm` 后缀并生成独立 manifest，标签推送时随标准版一同签名发布（Android 与可复现构建因交叉编译复杂度暂不包含）
- 版本一致性：`package.json`、`tauri.conf.json`、`Cargo.toml` 统一为 `0.16.0`

---

## v0.15.2 (2026-09-21)

### 🛠️ 工程与工具链

**可复现发布签名与多平台构建管线（全新）**
- 新增 `setup-release-signing` Composite GitHub Action，支持 macOS/Windows/Linux/Android 四平台代码签名
- macOS：从 Keychain 导出开发者证书与私钥，通过 `APPLE_CERTIFICATE_BASE64`/`APPLE_CERTIFICATE_PASSWORD` 环境变量注入
- Windows：通过 `WINDOWS_CERTIFICATE_BASE64`/`WINDOWS_CERTIFICATE_PASSWORD` 导入 PFX 证书
- Linux：GPG 签名支持，`GPG_PRIVATE_KEY`/`GPG_PASSPHRASE` 环境变量配置
- Android：v2/v3 签名方案，从 Keychain 提取 keystore 并配置到 `gradle.properties`

**可复现构建工作流**
- 新增 `reproducible.yml` 工作流，支持全平台可复现构建与签名验证
- 新增 `scripts/build-release.mjs` 构建脚本，统一各平台构建参数与环境配置
- 新增 `scripts/verify-artifacts.mjs` 产物验证脚本，校验签名、哈希与 manifest 一致性
- Rust 工具链锁定：`rust-toolchain.toml` 固定 stable channel，`release` profile 启用 `codegen-units = 1` + `lto = true`

**产物清单与验证系统**
- 新增 `scripts/artifact-manifest.mjs`，构建后自动生成产物清单（JSON 格式，含文件名、哈希、大小）
- 新增 `scripts/lib/manifest.mjs`，清单格式定义与校验工具
- 新增 `scripts/lib/platforms.mjs`，平台检测与产物路径映射

**APK 签名工具**
- 新增 `scripts/lib/apk.mjs`，支持从 Keychain 导出 keystore 并配置 Android 签名
- `src-tauri/gen/android/app/build.gradle.kts` 签名配置改为从 `gradle.properties` 读取

**密钥管理**
- 新增 `scripts/ci/push-secrets.sh`，CI 环境密钥注入脚本
- 新增 `scripts/lib/secrets.mjs`，密钥状态检查与安全清理工具
- 新增 `scripts/secrets-status.mjs`，本地密钥配置状态一览

**签名配置**
- 新增 `signing.config.json`，集中管理各平台签名参数
- 新增 `signing.config.schema.json`，JSON Schema 验证签名配置格式

**macOS 权限声明**
- 新增 `src-tauri/entitlements.plist`，声明 `com.apple.security.network.client` 等运行时权限

**构建脚本**
- 新增 `scripts/lib/core.mjs`，核心构建工具库（日志、文件操作、命令执行）
- 新增 `scripts/lib/project-files.mjs`，项目文件路径与版本号注入
- 新增 `scripts/lib/prompt.mjs`，交互式提示与确认工具
- 新增 `scripts/setup-signing.mjs`，签名环境初始化脚本
- 新增 `scripts/signing-check.mjs`，签名配置校验脚本
- 新增 `scripts/rename-android-artifacts.mjs`，Android 产物重命名工具

**CI 工作流优化**
- `build.yml`：接入 `setup-release-signing` Action，构建产物自动签名
- `android.yml`：签名配置从环境变量注入，产物重命名后上传
- `macos.yml`：Keychain 证书注入，DMG 签名与公证
- `windows.yml`：PFX 证书导入，MSI/NSIS 签名
- `linux.yml`：GPG 签名支持

**文档与测试**
- 新增 `docs/RELEASE_SIGNING.md`，完整的发布签名指南（691 行）
- 新增 `scripts/__tests__/release-signing.test.mjs`，签名流程单元测试（777 行，覆盖证书解析、密钥管理、清单生成、APK 签名等）
- ESLint 配置新增 Node.js 脚本规则

**其他**
- `.npmrc` 新增 publishConfig 配置
- `.gitignore` 补充签名临时文件与构建产物忽略规则

---

## v0.15.0 (2026-09-16)

### ✨ 功能更新

**新增阿里通义千问 & 智谱GLM 大模型服务商**
- AI 设置新增「通义千问」（百炼 DashScope OpenAI 兼容端点），默认模型 `qwen3.8-flash`
- AI 设置新增「智谱GLM」（bigmodel OpenAI 兼容端点），默认模型 `glm-5.3`
- 两家服务商均使用标准 `Authorization: Bearer` 鉴权，无需特殊适配
- 按官方错误码文档完善了通义千问（9 个状态码）和智谱 GLM（6 个状态码）的错误提示映射
- 智谱 GLM 429 错误新增永久性错误识别：账户欠费（1113）、套餐到期（1309）、额度上限（1308/1310）等 14 个业务码直接抛出不重试，避免无意义等待

**新增 OpenRouter 大模型服务商**
- AI 设置新增「OpenRouter」（聚合 400+ 模型），默认模型 `deepseek/deepseek-flash`
- 按官方错误码文档完善错误提示映射（400/401/402/403/413/429/502/503）

**大模型服务商支持 OpenAI / Anthropic 双 API 格式**
- 支持双格式的服务商（DeepSeek、OpenRouter、自定义）在「API 配置」中新增「API 格式」切换，可在 OpenAI 与 Anthropic 之间选择，请求按所选模板发送
- Anthropic 格式下自动使用 `/messages` 端点、`x-api-key` 鉴权与顶层 `system` 字段（OpenRouter 使用 `Authorization: Bearer`）
- DeepSeek 的 Anthropic 端点自动切换为 `https://api.deepseek.com/anthropic/v1`，无需手动改 Base URL
- 「测试 AI 连接」与全部 AI 调用链路（校对、TTS 情感分析、关系图谱布局等）均按所选格式发起请求
- 响应结构与所选格式不匹配时直接报错并提示切换格式，不再静默返回空内容

**Android 熄屏模式**
- 校对设置新增「熄屏模式」开关（仅 Android 显示，持久化保存），启用后校对期间启动前台服务并持有 WakeLock，锁屏后仍可持续检测
- 前台服务常驻低优先级通知「AI 校对进行中...」，校对结束或取消时自动停止并释放唤醒锁

**繁体字扫描与转换**
- 变体字检查弹窗新增「繁体字」Tab，支持扫描小说中的繁体字并一键转换为简体
- 新增 `traditionalToSimplified.ts` 工具模块及单元测试

**整段朗读模式（批量 TTS 情感分析）**
- 阅读模式新增「整段朗读」入口：选择起始段落后，一次性分析从该段至章节结束的所有段落（对话角色判断 + 情感分析），再逐段朗读
- 新增 `READING_MODE_BATCH_TTS_ENHANCE_SYSTEM_PROMPT` 及对应的自定义 Prompt 配置项
- 流式/整段朗读新增已播放时长计时显示，暂停期间不累计

**关系图谱 AI 绘制节点布局**
- 关系图谱新增「AI 绘制关系布局」按钮：以主角与反派为两大中心，AI 自动排列节点位置，实现最佳观看效果
- 新增 `RELATIONSHIP_GRAPH_LAYOUT_SYSTEM_PROMPT` 及对应的自定义 Prompt 配置项
- 关系图谱改用 `forwardRef` + `useImperativeHandle`，AI 操作按钮移至底部浮动操作区（FAB）统一渲染，通过 `onAIStateChange` 上报实时状态
- 缩放控制、角色聚焦选择器移至图谱内嵌工具栏

**自定义 Prompt 扩展**
- 新增 `readingModeTtsBatch`（整段朗读）、`graphLayout`（关系图谱布局）两个可自定义 Prompt

### 🐛 Bug 修复

**角色卡片编辑表单位置错误**
- 修复点击角色卡片「编辑」后，编辑表单渲染在 `config-body` 最底部而非当前卡片下方的问题（编辑表单改为内联到对应角色卡片之后渲染，并自动滚动到可视区域）

**大事记编辑窗口位置错误**
- 修复点击大事记「编辑」后，编辑表单固定在列表顶部、需要手动滚回的问题（编辑已有事件时表单内联到对应事件下方，新增事件仍在顶部，均自动滚动到可视区域）

**移动端底部 Tab 双选**
- 修复移动端点击「角色扮演」Tab 后，原 Tab 仍保持高亮的问题（`MobileTab` 类型新增 `"roleplay"`，点击时同步设置 `mobileTab`）

**新增角色表单按钮样式异常**
- 修复手动新增角色表单的保存/取消按钮使用 `reader-search-btn` 导致的图标尺寸和 padding 异常（改用标准 `.btn` 样式）

**章节标题生成失败后状态残留**
- 修复 AI 生成章节标题失败后 `suggestingChapterId` 未清除、候选窗口不弹出的问题（失败时清除加载状态和候选缓存）

**DeepSeek 峰谷定价周末判断**
- 修复高峰时段判断未排除周末的问题（2026-08-23 起 DeepSeek 周末全天统一按低谷时段价格计费）

### ♻️ 优化

- 为所有非 `.btn` 体系按钮统一添加 `:active` 点击缩放动画（`scale(0.95)`），参考 `graph-toolbar-actions` 中 `.btn` 的交互反馈
- 关系图谱内嵌工具栏布局优化，缩放与聚焦控件合并展示
- 变体字检查弹窗改为 Tab 切换式（变体字 / 繁体字），切换时重置扫描状态
- 首页功能卡片与章节导航栏的变体字检查文案更新（增加"繁体字"描述）

## v0.14.5 (2026-08-17)

### ✨ 功能更新

**大事记卷/章拆分自动适配**
- 导入旧版小说设置文件后，大事记自动拆分适配新格式：`chapter` 存纯章节名、`volume` 单独存卷标题，无需手动同步
- AI 生成/补全/合并/排序的 Prompt 全面适配新格式：AI 直接返回"纯章节名 + 卷标题"，并强制从章节结构提取卷标题原文，避免"第2卷"与"第2卷 正文2"不一致导致的匹配问题
- 现有事件参考、章节标题生成、TTS 情感朗读的大事记上下文均按"卷·章"展示

**角色卡片分卷信息展示**
- 角色大事件时间线的章节标识改为显示"卷标题·章节名"（如"第2卷 正文2·第1章"），无分卷时保持仅章节名

**自定义 Prompt 扩展**
- 新增 `dualProofread`（双文本对比）、`roleplayMulti`（多角色扮演）、`continuation`（AI 续写）、`novelEventsMerge`（大事记合并）、`bridge`、`characterFragmentSummarize` 等 Prompt 可在 AI 设置中自定义

**系统通知**
- 新增 `notifications.ts` 通知工具，角色关系生成/关系梳理完成后发送系统通知

**桌面端窗口标题**
- 窗口标题改为"AI排版校对助手 - 智能小说校对工具"，并按系统语言自动切换中/英文标题

**TTS 接口适配**
- MiMo 新版接口改用 `api-key` 请求头鉴权

### 🐛 Bug 修复

**大事记补全误报缺失（重点）**
- 修复事件卷名"第2卷"与章节结构卷标题"第2卷 正文2"不一致时卷定位失败、已覆盖章节被误判为缺失的问题（卷匹配改为宽容匹配：精确相等 / 互相包含 / 卷号一致，并支持从 chapter 前缀解析卷号定位）

**章节标题候选窗口无法弹出（重点）**
- 修复 AI 返回多行格式化 JSON 时 `response.match(/\[.*\]/)` 解析失败、静默返回空数组导致候选窗口不弹出的问题（改用健壮的 `extractJSON` 解析，支持多行 JSON、代码块与包装对象）

**变体字检查弹窗无法滚动**
- 修复变体字 & 半角全角字符检查弹窗中列表被 flex 布局压缩、超高时不触发滚动的问题（`flex-shrink: 0`）

**代码质量**
- 修复 `NovelEventModal`、`ReaderPanel` 多处 `react-hooks/exhaustive-deps` 告警，`pnpm lint` 完全清零

### ♻️ 优化

- 章节匹配逻辑（`chineseToArabic`、`normalizeChapterTitle`、`parseChapterInfo`、`findMatchedChapter`、`normalizeEventChapter`）抽为可复用纯函数 `chapterMatch.ts`，并新增 18 个单元测试覆盖卷名不一致、中文/阿拉伯数字互通、导入拆分等场景
- 大事记工具栏"同步"与"AI 排序"按钮图标区分（排序改用上下箭头图标）
- 大事记"同步章节"功能复用统一的章节归一化逻辑，兼容拆分旧格式数据

## v0.14.0 (2026-08-16)

### ✨ 功能更新

**AI 角色扮演（全新功能）**
- 新增角色扮演弹窗 `RoleplayModal`，与小说角色沉浸式对话
- 支持选择扮演角色、设定用户身份（局外人/扮演某角色）、绑定当前剧情位置（章节）
- AI 系统提示词自动注入角色设定、人物关系、世界观与最近剧情片段，确保角色言行贴合原著
- 对话支持流式发送、重新生成、清空会话、会话管理（多会话列表、删除、标题）
- 消息支持编辑：修改用户输入后重新生成 AI 回复，保留修改历史（原始内容可对比查看）与旧回复链，编辑后自动截断后续消息
- 实现多角色群像对话模式，AI 可同时扮演多个角色，按格式输出多段发言
- 新增 `roleplayStore` 状态管理，会话与消息按小说持久化
- 新增 `RoleplayProfileModal` 角色小传预览，`characterRoles.ts` 角色类型中文映射
- 数据管理 Tab 支持单小说角色扮演数据清除，清除所有数据时同步清理角色扮演缓存
- 桌面端顶部工具栏与移动端 Tab 均新增「角色扮演」入口

**AI API Key 重启恢复**
- 应用重启后自动从安全存储恢复当前提供商对应的 API Key，避免提示"请设置 AI Key"
- TTS 情感朗读使用 AI Key 兜底读取逻辑（`getEffectiveAiApiKey`），重启后无需重新配置

**DeepSeek 账户余额查询**
- 新增账户余额查询展示组件 `BalanceSection`，支持自动刷新与加载/成功/失败状态展示

**章节标题生成关联大事记**
- AI 生成章节标题时自动关联小说大事记作为参考，标题更贴合剧情发展

**IndexedDB 全文持久化兜底**
- 新增 `saveNovelText`，小说导入与保存缓存时同步写入 IndexedDB（Web 端全文持久化依赖 IndexedDB，Tauri 端作为防丢失兜底）

**默认模型更新**
- 默认 AI 模型调整为 `deepseek-flash`

### 🐛 Bug 修复

**TTS 播放器竞态重构（重点）**
- 修复暂停后快速恢复导致双播放循环并发、双音频同时出声的问题（`play()` 增加重入保护）
- 修复上一句/下一句跳转时因 `currentIndex` 自增竞态导致跳两句或原地重播的问题
- 修复停止/暂停时音频队列 `dequeue` 挂起导致 promise 链泄漏、`onComplete` 永不触发的问题（队列支持 `cancelAll`）
- 修复 TTS 网络请求挂起时取消机制整体失效的问题（fetch 接入 AbortSignal + 60s 超时）
- 修复切换方言后命中旧方言缓存音频的问题（缓存 key 加入 dialect）
- 修复情感朗读段落缓存仅以段落索引为 key 导致跨章节串用情感/方言/角色标签的问题（key 加入章节 ID）

**AI 校对**
- 修复批量校对队列闭包过期：队列中每个章节实际校对的是"启动时当前章节"而非目标章节的问题（改为从 store 实时读取）
- 修复请求重试退避期间取消被误判为"网络错误"污染校对结果的问题（统一抛 `AbortError`）
- 修复主面板与队列面板并发校对同一章节时结果互相覆盖的问题（共享 AbortController）
- 修复切换章节不取消进行中的检查导致旧章节段落永久停留在"检测中"的问题
- 修复单段落校对无法被取消/切章中断的问题（接入共享 signal）
- 修复卸载后进行中的请求仍继续写 store 的问题（卸载时自动 abort）

**角色与关系图**
- 修复合并角色时关系数据未迁移导致悬空关系、合并角色孤立的问题（自动迁移并去重合并关系）
- 修复删除角色后其相关关系残留的问题（`removeCharacter` 同步清理关系）

**文件与编码**
- 修复小说文件名未消毒导致路径穿越（`../` 可写出存储目录外）的安全问题（新增 `sanitizeNovelFilename`）
- 修复 UTF-8 文件含少量坏字节时整体回退 GB18030 导致中文乱码的问题（坏字节容错 + 绝对/比例双阈值）
- 新增 UTF-16 LE/BE（含 BOM 与无 BOM 启发式）解码支持

**存储**
- 修复多次编辑后异步写盘完成顺序与发起顺序不一致导致旧内容覆盖新内容的问题（IndexedDB 与 Tauri FS 均增加串行写队列）
- 修复 IndexedDB 每次操作新建连接导致的连接泄漏（改为单例连接）
- 修复 `loadNovelText` 中数据库事务未正确关闭的问题
- 完善小说列表从多源（Tauri FS 与 IndexedDB）恢复的逻辑，避免刷新后小说丢失

**其他**
- 修复 DiffModal 在 `useMemo` 中调用 `setState` 可能触发无限循环的问题（改为事件回调中设置折叠状态）
- 修复 CharacterSettings 导出时动态 import 失败路径的未使用变量与 any 类型问题

### ♻️ 优化

- 新增 `useElapsedTime` Hook 实现任务计时，多处添加执行耗时显示
- 重构大事记匹配逻辑，支持分卷精确匹配，避免跨卷章节误判
- 优化 AI 提示词与数据格式，统一章节存储为纯章节名 + 卷字段
- 优化移动端布局适配，修复底部导航栏样式问题
- 更新高峰时段定价说明，修正价格倍率描述
- 优化校对单行检测时的 UI 状态同步，检测结果反馈更及时
- `ProofreadPanel.displayResults` 由 O(n²) 线性查找改为预建 Map，千段级章节校对滚动明显更流畅
- 校对相关函数统一从 store 实时读取最新章节，消除多处闭包过期隐患
- 编码检测采样限制在前 64KB，避免大文件全量扫描

### 🛠️ 工程与工具链

- 拆分章节与卷字段，新增 `chapterMatch` 工具类统一处理章节匹配，移除组件内重复的章节处理逻辑
- 新增大量单元测试覆盖章节匹配场景（`chapterMatch.test.ts`）
- 新增多项工具函数与测试用例，完善类型定义与状态管理
- 修复 `pnpm lint` 完全无法运行的问题：TypeScript 从 7.0 降至 6.0.3（typescript-eslint 尚不支持 TS7 原生版），typescript-eslint 升级至 8.67
- 清理从未生效的自动更新死代码：移除 `useAppUpdate.ts` 及 `@tauri-apps/plugin-updater` / `tauri-plugin-updater` 依赖（主页版本检测走 GitHub API 不受影响）
- CSP `connect-src` 放行所有 HTTPS 域名，自定义 OpenAI 兼容 API（通义千问、vLLM 等）不再被 WebView 拦截
- 新增 `decodeText.test.ts` 编码检测单元测试（6 用例），测试总数 70 个全部通过

---

## v0.13.5 (2026-08-07)

### ✨ 功能更新

**文本对比弹窗（全新功能）**
- 新增 `DiffModal` 组件，支持双文本逐字符对比，高亮显示所有差异
- 基于逐字符 LCS 算法（`textDiff.ts`），精确到单个字、标点
- 支持从文件导入、从小说库选择、粘贴三种输入方式
- 双列对齐显示，同步滚动，支持"仅显示差异行"过滤
- 新增「精细对比」模式：对所有有变化的段落按相似度配对后做逐字符 diff，即使删除行与新增行不相邻也会尝试配对

**半角/全角字符检查**
- `normalizeCJK.ts` 新增半角↔全角互转功能（`halfwidthToFullwidthChar` / `fullwidthToHalfwidthChar`）
- 变体字检查弹窗升级为「变体字 & 半角全角字符检查」，新增"半角字符"区块
- 章节导航按钮提示同步更新为「检查变体字及半角全角字符」

**高峰时段提示横幅**
- 新增 `PeakHourBanner` 组件，自动检测 DeepSeek 等模型的峰谷定价时段并提示用户

**章节字数显示**
- 章节列表中每个章节标题下方以灰色小字显示该章节字数（非空白字符数）

**首页功能卡片扩展**
- 新增「AI 角色分析」「情感朗读」「文本对比」「变体字检查」四张功能卡片
- 文本对比卡片支持从首页直接打开对比弹窗

### 🐛 Bug 修复

**段落合并相关**
- 修复段落合并后校对结果索引错位导致无法定位段落的问题（`handleAcceptMerge` 重建索引）
- 修复合并段落后点击校对建议无法跳转到问题位置的问题（清除 stale refs + 高亮触发修复）
- 修复合并段落后采用固定索引偏移导致后续段落校对建议无法采纳的问题，改用文本内容匹配定位
- 修复段落合并时默认使用 `\n` 连接导致 `splitParagraphs` 再次拆分的问题
- 修复点击"采纳合并段落"后重新校对合并段落时，因 `checkSingleLine` 闭包过期读取到合并前章节，触发结果重建导致其他段落合并建议被清除的问题（改为从 `useNovelStore.getState()` 获取最新章节）

**校对定位相关**
- 新增 `locateTextWithFallback` 跨段落回退搜索：当目标文本不在当前段落时，自动搜索相邻段落（前后各 3 段）并按距离优先匹配
- 修复双段落校对时 prompt 构建与响应解析使用不一致忽略词列表导致漏检的问题
- 修复单段落校对时忽略词列表不对齐的问题

**AI 客户端**
- `extractJSON` 支持解析 JSON 对象格式（兼容 `{ errors: [...] }` 包装响应）
- 新增 `normalizeErrors` 统一规范化对象/数组两种响应格式

### ♻️ 优化

**双段落校对 Prompt 强化**
- 明确"首要任务：逐段校对"与"附加任务：评估分割"的优先级
- 新增上下文完整性要求：错误靠近句末时 `find` 必须包含句末标点，禁止截断词语
- 新增变体字精校规则，列出常见变体字示例（丼→井、氼→溺、仌→冰等）
- 强调即使某段无错误也必须完整返回另一段错误

**章节分割正则改进**
- 章节标题/卷名正则支持全角空格（U+3000）、不间断空格（U+00A0）等 CJK 常见空白字符
- 统一使用 `WS`/`WS_PLUS`/`WS_OPT` 常量构建正则，提升可维护性

**校对面板**
- 校对面板切换章节时立即调用 `saveCurrentNovel()` 保存当前小说，避免切换章节时丢失未持久化的编辑内容

---

## v0.13.3 (2026-08-03)

### ✨ 功能更新

**双段落合并校对**
- 按段落校对时自动将相邻两个段落配对，合并为一个 AI 请求
- AI 同时核查段落拆分是否合理，给出合并建议（含原因和建议文本）
- 校对面板展示合并建议卡片，支持一键合并段落或忽略
- 合并后自动重新校对新段落，并重建校对结果索引

**超大文件 IndexedDB 存储**
- 新增 IndexedDB 存储工具 `novelStorage.ts`，支持大文本分块存储
- Zustand persist 添加 `partialize`，持久化时排除 `fullText` 和章节内容，只存元数据
- 导入时双写 Tauri FS + IndexedDB，加载时逐级回退
- 彻底解决 localStorage 容量限制导致大型小说无法读取的问题

**无分章小说段落结尾断章**
- `chunkSize` 强制分割时在最近的换行符处断章，避免在句子中间截断
- 限制最短段落长度，防止极端情况下生成过短的分段

### 🐛 Bug 修复

- 修复双段落配对时 `startFrom` 为奇数导致段落被跳过或重复处理的问题
- 修复 `checkSingleLine` 错误处理缺少 `finally` 块，未捕获异常时 `onComplete` 不被调用
- 修复章节标题规范化时前导零未统一的问题（`第01章` 与 `第1章` 匹配失败）
- 修复 `vite.config.ts` 使用 `__dirname` 触发 Vite 兼容性警告

---

## v0.13.1 (2026-08-02)

### ✨ 功能更新

**AI 角色关系去重合并**
- AI 生成角色关系后自动合并同名角色关系，避免重复记录
- 双人关系复选框内容合并：将两条关系中分别勾选的关系类型、称呼等全部合并并去重
- 使用标准化关系键（角色名排序）确保 A→B 与 B→A 视为同一对关系

**移除请求超时机制**
- 全面移除 AI 大模型请求的超时逻辑和功能
- 移除设置面板中的超时时间配置项
- 移除校对面板中的超时计数显示和一键重试按钮
- 移除 `ErrorType` 中的 `timeout` 类型及相关 CSS 样式
- 请求不再有超时限制，避免大模型响应较慢时被误判为超时

### 🐛 Bug 修复

- 修复无分章小说点击分段标题跳转偏移的问题：强制分割路径中章节 `id` 从 1 开始导致点击"第 1 段"跳转到"第 2 段"，改为从 0 开始与数组索引一致
- 修复中文数字转换算法缺陷：
  - 修复 `current = current * 10 + digit` 将中文数字当作十进制拼接的根本性错误
  - 修复"五千万"等万级乘法失败（结果为 5000 而非 50000000）
  - 新增"亿"、"两"、"〇"字符支持
  - 重写为 section 分段累加算法，正确处理万/亿进位

---

## v0.13.0 (2026-07-15)

### ✨ 功能更新

**TTS API Key 持久化修复**
- 修复 Android 应用重装后 TTS API Key 丢失的问题
- 根因：`secureStorageGet` 是同步 API 而 AES 解密是异步操作，导致应用初始化时返回 null
- `secureStorage.ts` 新增 `preloadSecureStorage()` 函数，异步解密并缓存所有 `secure-` 前缀的数据
- `configStore.ts` 和 `aiConfigStore.ts` 使用 `onRehydrateStorage` 钩子，在加载 API Key 前调用 `preloadSecureStorage()`
- 确保 API Key 在应用启动时从加密存储中正确恢复

**TTS 语速系统升级**
- 新增语速建议系统，支持 1-10 语速范围（5=日常对话约220字/分钟，3=舒缓叙述，7=激动急切）
- AI 剧本 TTS 情感增强提示词新增语速标注格式：`(标签|语速)`，如 `(平静|5)`
- `_synthesizeSpeech` 支持 `speedOverride` 参数，允许根据情感标签动态调整语速
- 计算朗读时长的算法优化，贴近现实语速（5=220字/分钟，3=160字/分钟，7=280字/分钟）

**情感标注原则优化**
- 新增"贴近生活、自然真实"核心原则，强调克制内敛，避免舞台腔/播音腔
- 日常对话优先使用"平静""温柔""无奈"等克制标签，真正激动时才使用"愤怒""恐惧""动情"
- 语速必须与情绪匹配：平静=5，激动=7-8，抒情=3-4

**并发工具模块**
- 新增 `src/utils/concurrent.ts` 文件，提供 Queue 并发队列工具
- TTS 服务引入队列机制，优化音频合成并发处理

**HomePage 移动端设计优化**
- 移动端按钮仅显示图标（隐藏 `<span>` 文本），桌面端保留图标+文本
- 修复 CSS 级联规则问题，确保移动端样式正确生效
- 优化 Header 玻璃态设计和按钮样式

### 🐛 Bug 修复

- 修复 Android 端安全存储初始化时序问题，确保 API Key 在 Store 加载前完成解密
- 修复非 Tauri 环境下 `optimize_text_preview` 参数导致的 400 错误（移除该参数）

### 🔧 改进优化

- 安全存储初始化流程优化，异步解密操作前置到 Store 加载之前
- `aiClient.ts` 剧本 TTS 增强提示词全面升级，新增语速选择指南和情感原则
- `ttsService.ts` 新增现实语速说明和自然朗读要求
- `useTTS.ts` 传递 `segment.speed` 参数到 `addDialogueStream`，支持按段落动态语速

---

## v0.12.5 (2026-07-12)

### ✨ 功能更新

**小说大事记系统**
- 新增「小说大事记」配置面板，采用 glass 态设计（700px 宽度、85vh 最大高度）
- 支持 AI 自动生成事件：读取小说章节和角色列表，调用大模型生成 5-15 个关键事件
- 事件包含标题、描述（20-50字）、时间顺序、涉及角色等字段
- AI 生成支持大体积小说切片处理：自动按段落分割为 80K 字符批次，合并结果后去重
- 优化 AI 提示词，提取 10-30 个事件，包含具体时间描述和发生章节信息

**时间信息详细分析**
- NovelEvent 接口新增 `timeInfo`（具体时间描述）和 `chapter`（发生章节）字段
- 事件卡片显示蓝色章节标签和橙色时间信息标签
- AI 分析小说时自动提取时间点、时间段、时间跨度等信息

**小说列表刷新功能**
- 小说列表新增「刷新」按钮，点击重新加载 storage 目录下的所有 .txt 文件
- 刷新后自动选择第一个加载的小说

**角色信息优化**
- 移除角色设置中的「关键经历」字段，优化布局结构
- 外貌、出身、弧光字段改为内联网格布局，空间不足时自动换行

**Prompt 管理中心化**
- NOVEL_EVENTS_SYSTEM_PROMPT 移入 aiClient.ts 统一管理
- promptConfig.ts、configStore.ts、ConfigModal.tsx 支持中心化配置管理

**AI分析进度可视化**
- AI 分析小说事件进度显示从 Toast 通知改为在 `novel-event-modal` 内显示
- 新增 `generationProgress`、`generationPhase`、`generationStatus`、`generationMessage` 状态变量
- 添加进度展示区域，包含阶段指示器、进度条和状态消息
- 进度条根据状态显示不同颜色（蓝色进行中、绿色成功、红色失败）

**文本替换逻辑重构**
- `replaceParagraphText` 方法拆分为五个独立函数：`normalizeWhitespace`、`findExactMatch`、`findLocalMatch`、`findGlobalMatch`、`replaceTextInParagraph`
- 原 100+ 行方法精简至约 30 行，提升可维护性和可测试性
- 支持精确匹配、局部匹配、全局匹配三级匹配策略
- 支持空白字符归一化的模糊匹配

### 🐛 Bug 修复

- 修复角色设置导出在非 Tauri 环境下 `window.__TAURI__` 未定义的问题，添加 `isTauri()` 检查和浏览器 Blob 降级方案
- 修复小说事件导出/导入功能缺失问题，添加 `novelEvents` 在 exportData 和 import 解析逻辑中的处理
- 修复 ESLint `react-hooks/exhaustive-deps` 错误（CharacterSettings.tsx、NovelEventModal.tsx）
- 修复 AI 生成事件时全局 `majorEvents` 与小说事件的冲突，统一使用 `involvedCharacterIds` 过滤
- 修复刷新功能删除已导入小说问题：`novelStore.ts` 的 `refreshNovels` 方法修复为按名称匹配保留现有 ID、导入时间和章节数据，不再生成新随机 ID 导致角色设置、关系、世界观、事件记录关联丢失
- 修复 ESLint `no-useless-assignment` 错误：修复 `NovelEventModal.tsx` 和 `novelStore.ts` 中未使用变量赋值问题

### 🔧 改进优化

- 统一模态框样式规范：使用 `.modal-overlay`、`.config-modal`、`.config-header`、`.close-btn` 类名
- 统一操作按钮样式：`action-btn` 悬停效果包含渐变背景、颜色变化、边框变色、阴影和缩放
- 角色操作按钮（新增、导入、导出、扫描、清空全部）改为固定悬浮按钮（FAB），位于屏幕右下角
- 优化 AI 事件生成错误处理：区分网络错误、API Key 错误、余额不足、速率限制等场景
- 大体积小说 AI 生成容错增强：单批次失败不中断处理，合并失败时返回原始批次数据
- API Key 安全加固：`aiConfigStore.ts` 排除 `apiKeyMap` 持久化，`configStore.ts` 使用 `secureStorage` 加密存储 TTS API Key，导出文件自动脱敏敏感字段
- 音频缓存优化：移除 `localStorage` 持久化，改用内存 `Map` 存储，清理遗留的 localStorage 缓存数据
- CharacterSettings 组件拆分：将超大组件拆分为 `CharacterCard`、`CharacterEditForm`、`RelationshipManager`、`CharacterImportExport` 四个子组件，提升可维护性
- TTS 服务重构：提取 `_synthesizeSpeech` 私有函数消除代码重复，创建抽象 `BaseTTSPlayer<T>` 类统一 `TTSPlayer` 和 `ScriptTTSPlayer`，将 `waitForResume` 轮询机制替换为 Promise + resolve
- 异步操作加载状态：`CharacterSettings` 新增 `isImporting`、`isReanalyzing` 加载状态，优化 AI 分析和数据导入的用户体验
- CSS 清理：清理 124 个未使用的 CSS 类，减少文件体积约 469 行

---

## v0.12.3 (2026-07-05)

### ✨ 功能更新

**剧本格式升级为 JSON**
- `SCRIPT_SYSTEM_PROMPT` 全面升级，AI 返回格式改为结构化 JSON，包含场景、角色、情绪标签等完整信息
- JSON 格式包含 `scenes`（场景列表）和 `characters`（角色列表），每个场景包含 `title`、`time`、`location`、`atmosphere`、`blocks` 字段
- `time.period` 标准化为 9 种时段（清晨/上午/正午/下午/黄昏/傍晚/夜间/深夜/凌晨）
- `location.scope` 标准化为内景/外景/内外三种类型
- `atmosphere` 包含核心氛围词（≤4字）和强度（弱/中/强）
- 对话内容强制使用单引号包裹，禁止双引号/中文引号及转义字符

**旁白角色检测增强**
- 旁白角色检测逻辑扩展，除检查 `role === "narrator"` 外，同时检测角色的 `aliases`（别称）和 `relationTerms`（代称）中是否包含"旁白"属性
- 支持小说中已有角色同时作为旁白出现的场景，当角色的别称或代称包含"旁白"时，该角色会被识别为旁白角色
- `script-action`（动作描述）和 `script-narration`（内心独白/叙述性文字）交给旁白角色进行情感朗读

**场景卡片元数据展示**
- 场景卡片新增时间、地点、氛围三栏表格展示，提取自场景标题中的 `｜` 分隔内容
- 表格采用两列网格布局，渐变背景，带图标（⏰、📍、✨）和边框

**活动对话滚动居中**
- `ScriptRenderer` 新增 `useEffect`，当 `currentDialogueIndex` 变化时自动将活动对话滚动到视口垂直中心
- 使用 `scrollIntoView({ block: "center", behavior: "smooth" })` 实现平滑滚动效果
- 通过 `data-dialogue-index` 属性精确定位当前活动的对话元素

**剧本解析索引一致性修复**
- 修复 `script-action` 和 `script-narration` 加入情感朗读列表时，`script-dialogue-active` 无法正确高亮显示当前朗读段落的问题
- 问题根因：`TaskPanel` 中调用 `convertNonDialogueToNarrator` 将非对话块转为对话块，但 `ScriptRenderer` 只解析原始 blocks，导致索引不匹配
- 修复方案：`ScriptRenderer` 新增 `narratorName` 属性，应用相同的转换逻辑，确保两边索引计算一致

**剧本重新解析功能**
- TTS 工具栏新增「重新解析」按钮，点击触发修复 JSON 引号混用等问题后重新渲染
- 调用 `repairScriptContent` 修复内容，验证能否解析为 JSON，成功则更新显示

**Prompt 设置重构**
- Prompt 设置面板重构，状态提升到 `ConfigModal`，支持实时编辑
- 底部按钮改为「恢复默认」和「保存 PROMPT」两个独立按钮
- `PromptSettingsSection` 组件改为纯展示组件，通过 `onChange` 回调更新状态
- 新增 `promptConfig.ts` 文件，包含 `PromptConfig` 接口、`DEFAULTS` 和 `LABELS` 常量

**script-action 和 script-narration 样式升级**
- `script-action` 采用琥珀色渐变背景和左边框，添加悬停效果（背景加深、边框变色、位移、阴影）
- `script-narration` 采用紫色渐变背景和左边框，同样添加悬停效果
- 图标添加背景和圆角，文字去除斜体样式

**AI 请求 max_tokens 动态计算**
- `sendChatCompletion` 中 `max_tokens` 改为动态计算：输入 tokens × 1.5，最小 65536
- 防止长章节因 tokens 不足导致响应被截断

### 🐛 Bug 修复

- 修复 `aiClient.ts` 中 `buildScriptTTSEnhanceUserPrompt` 函数参数类型缺失 `aliases` 和 `relationTerms` 字段导致的 TypeScript 错误
- 修复 `aiClient.ts` 中 `promptTokens` 变量重复声明问题，重命名为 `responsePromptTokens`
- 修复对话文本中多余的单引号显示问题，在 `ScriptRenderer.tsx` 中使用正则去除首尾单引号
- 修复 ESLint 'no-useless-escape' 错误，将 `\、` 改为 `\\、`
- 修复 `ScriptRenderer.tsx` 中 `react-hooks/exhaustive-deps` 警告，添加 eslint-disable 注释
- 修复 `ScriptRenderer.tsx` 中未使用变量 `titlePart`，重命名为 `_`

### 🔧 改进优化

- 统一旁白角色检测逻辑，确保 `TaskPanel.tsx`、`aiClient.ts`、`useTTS.ts` 三处使用相同的检测规则
- `ScriptRenderer.tsx` 中 `extractSceneTitle` 优化，支持提取场景标题中 `｜` 前的部分
- `TaskPanel.tsx` 中 `getVoiceDesignPromptForCharacter` 增加详细日志输出，便于调试
- `repairTruncatedJson` 函数导出为公共函数，便于其他模块调用

---

## v0.12.0 (2026-07-03)

### ✨ 功能更新

**剧本页面渲染全面升级**
- 对话区域新增性别头像（男蓝/女粉/其他紫渐变色），显示角色首字
- 角色名按性别着色，已设置音色设计的角色名旁显示金色闪烁徽章
- 情绪标签改为粉色胶囊样式 + 星光图标，对话序号徽章显示「当前/总数」
- 场景卡片新增氛围标签（自动提取场景标题末尾的氛围词），渐变场景徽章
- 角色列表标签支持性别配色圆点，与小说角色设置中的性别信息关联
- 章节标题改为双分隔线装饰 + 发光文字效果
- 场景描述采用渐变背景 + 左边框，动作描述增加场记板图标
- `ScriptRenderer` 组件新增 `characters` 属性，传入当前小说角色信息用于性别识别

**剧本 Markdown 格式化渲染**
- `ScriptBlock` 类型新增 `markdown-header`，支持解析 AI 返回的 `#`~`######` 标题
- 支持 h1~h6 不同字号和样式（h1 居中、h2 带下划线、h3 左边框等）
- 章节标题（`第N章`）在 Markdown 标题中仍解析为 `title` 类型以统一渲染

**剧本角色与小说角色设置关联**
- `buildScriptUserPrompt` 新增可选 `characters` 参数，在 prompt 中注入角色名、别名和角色类型
- 明确要求 AI 生成的剧本角色名必须与小说角色设置完全一致
- `handleGenerate` 调用时传入当前小说的角色列表

**数据管理统计重建功能**
- 数据管理 Tab 新增统计一致性检测：总角色数与小说列表角色数之和不一致时显示琥珀色横幅
- 横幅中提供「重建统计数据」按钮，点击后弹窗确认
- `characterStore` 新增 `rebuildStatistics(validNovelIds)` 方法，过滤 `novelCharacters` 及关联的 5 个 state（关系、节点位置、忽略名、世界观、大事记），仅保留现存小说的条目

**Web 端版本号支持**
- `githubApi.ts` 新增 `WEB_VERSION` 同步常量（来自 `package.json`，由 Vite 编译时注入）
- `getCurrentVersion()` 在 Web 端 fallback 到 `WEB_VERSION`，Tauri 端返回 Tauri 版本
- HomePage 按钮显示「立即体验网页版 v0.12.0」

### 🐛 Bug 修复

**剧本解析器对话误识别修复**
- 修复角色介绍列表项（如 `- 胡八一（也可称：胡爷、老胡）—— 前工程兵，主角。`）被误识别为对话的问题
- 根因：列表项中的中文冒号 `：` 被 `plainMatch` 正则误识别为对话分隔符
- 新增角色介绍列表项识别（`- 角色名（别名）——描述` / `- 角色名：描述`），优先于对话识别
- 对话识别增加严格排除条件：Markdown 列表项、角色名含中间括号、含破折号、角色名过长（>15字）等

**章节标题正则修复**
- 修复章节标题正则 `\b`（单词边界）对中文字符无效导致 `第十九章 关东军地下要塞` 无法识别的问题
- 改用 `(?:\s|$|：)` 匹配「章」字后的边界

**TTS 音色设计数据修复**
- 修复 `playDialogue` 方法未将 `voiceDesignPrompt` 传递给 `synthesizeSpeechWithVoice` 的问题
- 修复 `loadScript` 未设置 `voiceDesignPrompt` 的问题，新增可选 `getVoiceDesignPrompt` 回调
- 修复 `AudioCacheManager.generateKey` 缓存键未包含 `voiceDesignPrompt` 导致缓存冲突的问题

**TypeScript 类型错误修复**
- 修复 `handleEmotionTTS` 直接赋值给 `onClick` 导致 MouseEvent 被传入 `startDialogueIndex` 的问题
- 修复 HomePage 中 `{{WEB_VERSION}}` 双花括号被解析为对象字面量的语法错误

**ESLint 警告修复**
- 移除 `ScriptRenderer.tsx` 中未使用的 `sceneIndex` 变量

### 🔧 改进优化

**校对 Prompt 上下文完整性**
- 段落级别校对 Prompt 字数限制从 10-20 字扩展到 10-40 字
- 章节级别校对 Prompt 字数限制从 8-20 字扩展到 8-40 字
- 新增上下文完整性要求：错误靠近句末时 `find` 必须包含句末标点；禁止为满足字数限制而截断词语

---

## v0.11.5 (2026-06-28)

### ✨ 功能更新

**角色卡片AI完善功能**
- 编辑表单按钮组新增「AI完善」按钮，一键请求大模型对角色卡片所有字段进行完善更新
- 覆盖字段：音色设计、别称、关系代称、年龄、身份职业、社会地位、核心性格、外貌特征、出身背景、角色弧光、备注/角色小传、角色大事件
- 以现有信息为基础进行合理扩展，不覆盖 name/gender/role 等关键标识字段
- 支持容错 JSON 解析，兼容 AI 返回的各种格式

**角色大事件分析系统**
- CharacterInfo 新增 majorEvents 字段，支持存储角色在全文中的关键经历总结
- 新增「角色大事件」AI 自动分析功能：基于整本小说分批提取角色经历，经合并去重后生成所有核心事件
- 编辑表单新增角色大事件 textarea，支持手动编辑和 AI 一键生成
- AI 分析小说时同步生成角色大事件，支持导入导出

**CJK 变体字处理**
- 新增 CJK 变体字扫描与一键替换功能，支持统一异体字形
- 优化变体字识别算法，提升检测准确率

**角色卡片展开/折叠**
- 角色卡片改为可展开/折叠的交互样式，折叠态仅显示头像、姓名、性别、角色类别、操作按钮
- 展开后完整展示音色设计、方言、别称、代称、角色大事件、备注等信息
- 以头像为基准水平居中排列，整体布局更紧凑美观

**角色方言配置与 TTS 方言支持**
- 新增角色方言配置，支持为角色指定方言（粤语、东北话、四川话等）
- TTS 情感朗读自动识别角色方言标签，按方言朗读对话

**ConfirmModal 统一弹窗组件**
- 新增 ConfirmModal 组件，统一应用内所有确认弹窗的交互样式
- 支持自定义标题、确认/取消文案、危险操作提示等

**小说全文加载逻辑优化**
- 优化 restoreFullTextFromStorage 逻辑，支持从文件系统恢复小说全文
- 优化数据持久化策略，fullText 和 chapters 不保存到 localStorage，减少存储占用

**单段检测按钮状态整合**
- 将「检测中…」「未发现问题」「检测失败」状态提示整合到 btn-single-check 按钮中
- 检测成功/失败后依然可点击重新检测
- 按钮新增背景模糊（backdrop-filter）效果，状态区分更清晰

**AI 校对与 TTS 逻辑优化**
- 重构 TTS 请求逻辑，优化标签处理与参数配置
- 优化 AI 校对检测 Prompt，提升检测质量

### 🐛 Bug 修复

- 修复浏览器翻译插件（Google Translate 等）翻译后点击检测导致 DOM 操作异常的问题，为校对面板添加 translate="no" 和 notranslate 保护
- 修复角色卡片姓名、性别、角色标签与其他元素不在同一水平中线的问题
- 修复段落跳转与断章相关问题

### 🔧 改进优化

- 优化角色卡布局，移除 character-header margin-bottom，折叠态元素以头像中轴对齐
- 音色设计/方言信息移入展开区域，折叠态更精简
- 统一按钮样式，移除冗余 btn-primary 类名
- 调整网页默认语言为中文（lang="zh-CN"）
- 升级项目依赖版本
- 更新 README 文档与项目结构

---

## v0.11.2 (2026-06-27)

### ✨ 功能更新

**数据管理 Tab**
- 在设置弹窗中新增独立的「数据管理」Tab，从设置中分离数据管理功能
- 新增小说列表展示，显示每本小说的名称、章节数和角色数
- 支持单独处理每个小说：清除单本小说的角色、关系、世界观等关联数据
- 支持删除单本小说及其所有关联数据

**Tab 栏统一设计**
- 统一所有 Tab 为图标在上、文字在下的垂直布局设计
- 桌面端：6 个 Tab水平排列，移动端分为两行显示，每行 3 个，边框分隔清晰

**AI 配置图标优化**
- 将 AI 配置 Tab 图标从 Database 更换为 Brain 图标，更贴合 AI 功能定位
- 日志 Tab 图标从 FileText 更换为 History 图标，更贴合日志功能

**API 使用统计柱状图**
- 新增近七天 Token 用量堆叠柱状图显示功能
- 每根柱子由输入 Token（浅蓝）和输出 Token（深蓝）两部分堆叠组成
- 鼠标悬停显示详细数据（日期、总量、输入/输出拆分）
- Y 轴自动适配数据范围，支持 K/M 单位转换
- 底部显示输入/输出图例说明

### 🐛 Bug 修复

- 修复移动端 AI 配置 Tab 之间分隔线显示不一致的问题
- 修复 DataManagementSection 中 novel.chapterCount 属性不存在的问题

### 🔧 改进优化

**空值保护增强**
- formatLargeNumber 函数添加空值检查，参数类型支持 number | undefined
- 所有 Object.keys() 和 Object.entries() 调用添加空值保护，使用 ?? {} 提供默认值

---

## v0.11.1 (2026-06-25)

### ✨ 功能更新

**敏感词替换系统**
- 新增完整的敏感词替换功能，用于规避 TTS 大模型敏感词拒绝生成的问题
- 创建词组替换状态管理 `wordReplacementStore`，支持持久化存储
- 新增敏感词替换弹窗组件，支持增删改查替换规则
- 在 TTS 请求前自动执行文本替换，确保语音合成顺利完成
- 在顶部导航栏添加「敏感词」入口按钮

**重新断章功能**
- 章节列表头部新增「重新断章」按钮，支持一键重新识别章节标题并分割小说
- 解决部分小说因章节标题格式特殊导致只识别部分章节的问题
- 断章过程中显示加载状态，完成后 Toast 提示章节总数

### 🐛 Bug 修复

- 修复阅读提醒设置持久化问题
- 修复批量操作面板相关已知问题
- 修复角色设置导入时世界观设定无法正确导入的问题（空对象判断不严格导致）
- 修复 Select 下拉组件点击选项无法选中的问题（createPortal 导致点击外部判断错误）
- 修复阅读区搜索功能失效的问题（useSearch hook 参数传入空数组）
- 新增角色关系图谱放大/缩小按钮（桌面端替代触摸缩放）

### 🔧 改进优化

**章节识别算法增强**
- 扩展章节标题正则匹配规则，新增支持更多康熙部首数字字符变体
- 添加 U+2F0B（亻，被用作八）等之前遗漏的特殊字符支持
- 使用 Unicode 转义序列替代直接输入特殊字符，避免编码问题
- 解决部分小说使用康熙部首变体字符导致章节无法识别的问题

**界面交互优化**
- 重构多处界面布局与样式，统一按钮样式规范
- 优化下拉选择组件的弹窗定位与响应式表现
- 新增角色关系图谱双指捏合缩放支持（安卓端触摸缩放）

**Toast 通知优化**
- 修复 Toast 通知点击关闭按钮无法消除的问题
- 使用 React hooks 正确订阅状态，确保组件响应式更新
- 点击关闭时清除自动关闭定时器，避免竞态问题

---

## v0.11.0 (2026-06-22)

### ✨ 功能更新

**日志系统增强**
- 为小说管理关键操作添加详细日志记录（打开小说、切换章节、替换段落文本等）
- 新增 `novelStore.ts` 中 `selectNovel`、`setChapters`、`setCurrentChapter`、`addNovel`、`removeNovel`、`replaceParagraphText`、`clearFile` 等函数的日志输出
- 新增 `App.tsx` 中 `trySelect` 函数的完整流程日志，便于追踪小说选择逻辑

**敏感词替换功能**
- 新增敏感词替换功能，用于规避 TTS 大模型敏感词拒绝生成的问题
- 新增 `wordReplacementStore` 管理词组替换数据，支持持久化存储
- 新增 `WordReplacementModal` 组件，采用 config-modal 窗体模版
- 在 TTS 请求前自动进行词组替换（`synthesizeSpeech` 和 `synthesizeSpeechWithVoice` 函数）
- 在顶部导航栏添加"敏感词"入口按钮

### 🐛 Bug 修复

**安卓端章节跳转问题修复**
- 修复点击采纳校对后跳转到第一个小说第一章的问题
- 问题根因：`setChapters` 函数每次调用都会将 `currentChapterIndex` 重置为 0
- 修复方案：修改 `setChapters` 保持当前章节索引，不重置
- 修复文件：`src/stores/novelStore.ts`

**非 Tauri 环境存储错误修复**
- 修复 `saveNovelToStorage` 在非 Tauri 环境下调用 `invoke` 导致的错误
- 添加环境检查，在非 Tauri 环境下跳过存储操作并记录警告日志
- 修复文件：`src/utils/fileExport.ts`

**按钮动画移除**
- 移除 `btn-single-check` 按钮的悬浮下沉动画（`transform: translateY(-1px)`）
- 移除按钮点击缩放效果（`transform: scale(0.98)`）
- 修复文件：`src/App.css`

**阅读提醒设置持久化修复**
- 修复阅读模式阅读提醒开关设置没有做持久化存储的问题
- 在 `appMetaStore.ts` 的 `partialize` 函数中添加 `readingReminderEnabled` 和 `readingReminderMinutes` 字段
- 修复文件：`src/stores/appMetaStore.ts`

### 🔧 改进优化

**状态管理优化**
- `setChapters` 函数改为使用函数式更新，保持当前章节索引
- 优化 `trySelect` 函数中的状态检查逻辑，确保条件判断使用最新状态

---

## v0.10.5 (2026-06-13)

### ✨ 功能更新

**角色音色设计系统**
- 新增角色音色设计条目生成功能，通过人物小传、角色信息自动生成音色设计描述
- 音色设计中包含地域特征、方言特征等信息，提升 TTS 朗读真实感
- AI 分析小说时同步生成角色音色设计字段，无需手动配置
- 导入/导出角色数据同步携带音色设计描述

**移动端全面升级**
- 重构移动端底部导航栏，4个标签页（小说、章节、阅读、剧本）各占全屏
- 新增 `.mobile-fullscreen` 全屏样式，各面板占据 header 与导航栏之间的完整空间
- 小说列表与章节列表在移动端全屏宽度显示（`width: 100%`）
- 隐藏侧边栏与内容区域滚动条，视觉更清爽
- 阅读模式底部补白 140px，避免内容被底部工具栏遮挡
- 新增桌面端 `max-width: 1024px` 下底部导航栏适配

**AI 连接测试**
- 新增 AI 连接测试功能，支持自定义测试文本
- 实时显示 API 响应状态与耗时

### 🔧 改进优化

**安全存储重构**
- 用 AES-GCM 加密算法替换旧的 XOR 加密，提升数据存储安全性
- 升级 CSP 配置，增强应用安全性
- 移除泄露的签名密钥，新增密钥忽略规则

**TTS 播放逻辑优化**
- 修复 abort 信号失效问题，确保中断及时响应
- 优化音频元素管理，防止重复播放
- 修复情感朗读生成内容中包含「前文」「后文」等标签的问题
- 优化 AI Prompt 模板，明确输出格式要求

**AI 提示词增强**
- 优化角色分析提示词，确保 AI 输出包含音色设计字段
- 优化阅读模式 TTS 增强提示词，避免上下文内容混入输出
- 优化校对提示词模板，提升检测质量

**GitHub 下载优化**
- 增加下载文件大小限制，防止下载过大文件
- 优化镜像源下载逻辑

**导出功能优化**
- 优化导出提示文案，增加敏感数据安全提醒
- 角色导出数据包含 voiceDesignPrompt 字段

**UI 样式优化**
- 调整校对工具栏布局，优化检测项区域显示
- 优化校对区与阅读区右侧面板宽度
- 修复检测项区域错误的 CSS 样式导致的视觉问题

### 🐛 Bug 修复

- 修复角色音色设计数据导入后未正确显示的问题
- 修复 `useCallback` 依赖项缺失导致 ESLint 警告的问题（多处）
- 修复 `@typescript-eslint/no-explicit-any` 类型错误
- 修复 `react-hooks/immutability` 直接修改 ref 对象的错误
- 修复 `react-hooks/set-state-in-effect` 级联渲染警告
- 修复 `useAppUpdate` 中 `installUpdate` 不存在于模块的错误
- 修复 `suggestingChapterIndex` 属性名错误
- 修复 PromptSettingsSection 中 `useConfigStore` 未使用的警告
- 修复 `useTTS` 中 `paragraphs` 条件依赖导致 useCallback 变化的性能问题

---

## v0.10.1 (2026-06-04)

### ✨ 功能更新

**AI模型优化**
- 优化模型选择界面，提供更清晰的模型分类

**错误提示重构**
- 替换alert为全局Toast通知，统一错误处理流程
- 新增Toast组件，支持成功、错误、警告、信息四种提示类型

**角色系统增强**
- 新增旁白角色类型，扩展关系枚举类型
- 新增角色重新分析功能，支持更新角色信息

**章节识别优化**
- 完善正则匹配规则，支持更多格式的章节标题
- 优化分卷小说识别逻辑，提升章节分割准确性

**移动端体验优化**
- 重构移动端导航按钮，优化下拉框布局
- 优化关系图缩放限制，改善移动端交互

**TTS服务升级**
- 支持音色设计模型，优化音频队列管理
- 改进音色配置逻辑，支持更灵活的语音设置

**工具库完善**
- 新增安全存储工具，提升数据存储安全性
- 新增类型守卫工具，增强类型安全性
- 新增统一错误处理工具，规范错误处理流程

**配置扩展**
- 新增校对配置项，扩展提示词模板
- 优化AI提示词模板，提升生成质量
- 改进角色分析提示词，提高识别准确率

### 🔧 改进优化

**配置存储完善**
- 完善配置存储逻辑，提升数据持久化可靠性
- 优化角色关系同步逻辑，确保数据一致性

**性能优化**
- 优化文本提取算法，提升处理速度
- 优化高频词检测性能，降低内存占用

---

## v0.9.9 (2026-06-01)

### ✨ 功能更新

**AI章节名推荐**
- 新增AI章节名自动生成功能，支持多面板调用
- 新增 `classmate` 同学关系类型及对应展示
- 扩展关系类型定义，完善界面展示逻辑

**下载与版本检测**
- 重构GitHub下载与API请求逻辑，添加镜像源选择
- 新增版本检测与更新提示，自动检测新版本
- 优化下载体验与错误处理

**样式完善**
- 完善全局样式与类型定义
- 优化玻璃卡片、模态框等基础组件视觉效果

### ♻️ 重构

**移动端适配**
- 新增移动端判断工具函数和 `useMobile` 状态 Hook
- 重构全局 CSS，抽离通用按钮、玻璃面板等基础样式
- 替换多处硬编码类名，统一使用新的通用样式类
- 移除 App.tsx 中重复的移动端检测逻辑

**样式系统整理**
- 抽离通用玻璃卡片、模态框、按钮基础样式为通用类
- 删除冗余的重复样式定义，统一项目 UI 组件样式规范
- 删除废弃的 `styles.css` 和 `index.css` 文件
- 重构 ReaderPanel 搜索按钮类名，统一使用 `btn` 样式

**组件优化**
- 添加全局错误边界组件并接入主应用
- 重构 Select 组件为函数式写法并使用内置图标
- 统一 CharacterSettings 弹窗的 UI 结构，使用统一的 `config-*` 类名
- 整理 App.css 代码，合并重复样式

### 🐛 Bug 修复

- 修复部分弹窗的交互细节和样式细节
- 修复 `promptConfig` 依赖项缺失问题
- 修复隐藏已校对章节设置按钮样式问题

## v0.9.8 (2026-05-31)

### ✨ 功能更新

**小说管理增强**
- 新增删除小说前的二次确认弹窗，防止误操作导致数据丢失

**分卷小说支持**
- 新增分卷小说章节分割识别，支持"第X卷"等卷名格式
- 章节列表新增分卷折叠展示结构，点击卷名可展开/折叠章节
- 无分卷小说直接以章节列表形式展示，简化导航

**角色分析功能**
- 新增角色分析功能及相关 API
- 支持从小说文本中自动检测角色（高频词汇分析、共现网络增强、别名归并）
- 支持角色关系图可视化展示

**下载体验优化**
- 新增 GitHub 镜像源下载支持，优化下载体验
- 优化移动端初始页面和下载按钮交互

### 🐛 Bug 修复

**章节分割修复**
- 修复章节标题后无实际名称时错误捕获下一行段落的问题
- 问题原因：`\s` 包含换行符，导致正则匹配跨越行边界
- 修复方案：将 `\s+` 改为 `[ \t]+`，仅匹配空格和制表符，不匹配换行符

**UI 样式与交互修复**
- 修复多处 UI 样式和交互细节问题

**错误处理增强**
- 新增 timeout 错误类型支持，完善网络请求错误处理

### 🔧 改进优化

**日志系统统一**
- 所有 `console.log` 替换为统一的 `logger` 工具
- 日志输出通过 `AIConfig.enableLogging` 控制开关
- 根据日志类型自动选择对应的 logger 方法（file、debug、info、warn、error、proofread、search、tts、ui）

**移动端体验优化**
- 优化移动端初始页面布局和下载体验

---

## v0.9.7 (2026-05-29)

### ✨ 功能更新

**主页页面**
- 新增主页页面，支持显示更新日志和多平台下载

**自定义提示词配置**
- 新增自定义系统提示词配置功能，支持校对、剧本生成、TTS增强等场景
- 重构部分逻辑移除默认 prompt 硬编码
- 新增 GitHub Release 获取工具类

### 🔧 改进优化

**TTS 队列优化**
- 优化 TTS 音频队列，添加索引校验避免播放过期音频

**UI 优化**
- 更新 lucide-react 到 v1.17.0 并新增多个图标
- 调整网页标题增加副标题

### 🐛 Bug 修复

**TypeScript 类型检查修复**
- 修复 `App.tsx` 中 `params.bookId` 可能为 undefined 的类型错误
- 修复方案：将 `params.bookId` 保存到局部常量，使 TypeScript 能够正确收窄类型

---

## v0.9.6 (2026-05-27)

### ✨ 新功能

**关系图聚焦功能**
- 新增角色筛选下拉框，支持聚焦特定角色的关系网络
- 聚焦模式下视图自动缩放至相关节点范围
- 优化关系图 viewBox 计算，仅基于可见节点计算画布区域

**角色导入/导出增强**
- 导出数据新增 order（排序顺序）、ignoredWords（忽略单词）、proofreadProgress（校对进度）、novelCategory（小说分类）、ignoredCharacterNames（忽略角色名）等字段
- 修复关系导入逻辑，避免重复添加关系数据

**角色排序支持**
- CharacterInfo 接口新增 order 字段，支持自定义角色排序

**TTS 功能增强**
- 情感朗读状态同步至全局 Store，供校对面板使用
- 情感朗读新增上一段/下一段跳转功能
- 切换章节时自动重置当前段落索引

**忽略角色名功能**
- 新增忽略角色名管理（addIgnoredCharacterName、setIgnoredCharacterNames）
- 支持在导入/导出时携带忽略角色名数据

**隐藏已校对章节设置**
- 新增 hideProofread 全局设置项

### 🔧 改进优化

**时间格式化函数升级**
- `formatDateTime` 函数升级为带秒的完整时间格式（YYYY-MM-DD HH:mm:ss）

**移动端校对面板优化**
- 移除收起/展开按钮，校对面板始终显示

**数据导出格式优化**
- 导出数据中的时间字段改为格式化字符串而非时间戳

---

## v0.9.5 (2026-05-25)

### ✨ 新功能

**角色关系图功能**
- 新增 `CharacterRole` 枚举，定义角色类型（男主、女主、反派、男配、女配、导师、对手等）
- 新增 `RelationType` 枚举，定义人物关系类型（夫妻、父子、恋人、朋友、竞争对手等）
- 新增 `CharacterRelationship` 接口，支持存储角色之间的关系数据
- 角色设置组件增强，支持管理角色关系和关系图
- 新增关系图节点位置持久化功能

### 🔧 改进优化

**Token 使用量显示样式优化**
- Token 使用量统计中括号内的详细数字现以小两节的字号和灰色字体显示
- 便于用户快速识别主要数值的同时，不会被冗长的详细数字干扰阅读

**格式化工具升级**
- `formatters.ts` 升级为 `formatters.tsx`，支持返回 JSX 元素
- 为 `formatLargeNumber` 函数添加样式化输出支持

---

## v0.9.4 (2026-05-21)

### 🐛 Bug 修复

**小说导入安卓端存储问题修复**
- 修复导入新小说时无法在 `novels` 目录下保存副本的问题
- 问题根因：`saveNovelToStorage`、`loadNovelContent`、`loadNovelsFromStorage`、`deleteNovelFromStorage` 函数在 Tauri 存储失败时静默回退到 localStorage，导致文件未正确保存到安卓文件系统
- 修复方案：移除静默回退逻辑，当 Tauri 存储失败时正确返回错误状态，确保问题能被及时发现

**角色设置导出功能优化**
- 优化 `saveCharacterConfigToStorage` 函数，优先使用 Tauri 文件系统保存到 `characters/` 目录
- 保留 localStorage 作为 fallback，确保数据不因 Tauri 存储失败而丢失
- 添加详细日志输出，便于排查存储问题

### 🔧 改进优化

**存储模块日志增强**
- 为 `saveNovelToStorage` 添加保存路径、内容长度等调试日志
- 为 `saveCharacterConfigToStorage` 添加相同的调试日志

---

## v0.9.3 (2026-05-19)

### 🐛 Bug 修复

**起始行选择器行号显示问题修复**
- 修复 `start-line-select` 显示的行号与实际高亮段落不一致的问题
- 问题根因：选择器显示的行号基于过滤后的非空段落数，而高亮段落使用原始索引（包含空段落）
- 修复方案：统一使用原始段落索引，确保显示的行号与用户界面上的段落编号一致

**阅读区起始行高亮问题修复**
- 修复 `reader-paragraph` 中 `line-number start-line` 高亮显示不对的问题
- 问题根因：`ProofreadPanel` 点击段落时设置的是过滤后索引，但 `ReaderPanel` 期望的是原始索引
- 修复方案：统一使用原始段落索引进行比较和显示

**取消检测功能优化**
- 修复点击「取消检测」后大模型请求未立即断开的问题
- 修复取消后段落状态未立即更新的问题
- 优化方案：取消时立即调用 `AbortController.abort()` 中断请求，并将所有段落状态重置为 `pending`

### 🔧 改进优化

**调试日志增强**
- 在 `handleStartCheck` 和 `cancelCheck` 函数中添加详细日志输出
- 便于追踪检测过程中的选中行数和请求发送情况

---

## v0.9.2 (2026-05-17)

### ✨ 新功能

**剧本TTS流式播放优化**
- 新增流式添加对话功能，支持边生成边播放
- 新增音频队列机制，实现平滑的连续播放体验
- 新增根据段落索引跳转到对应对话的功能
- 支持播放中断和恢复，提升用户交互体验

**剧本角色管理增强**
- 优化角色音色配置，支持更精细的语音差异化
- 改进角色信息管理界面，提升配置效率

### 🔧 改进优化

**阅读面板交互优化**
- 优化阅读区段落点击与TTS播放的联动效果
- 改进阅读进度同步逻辑，提升流畅度

**章节导航体验优化**
- 优化章节列表的加载和渲染性能
- 改进章节状态标记的视觉反馈

**AI客户端优化**
- 优化AI请求的错误处理和重试机制
- 改进API调用的稳定性和响应速度

**代码质量提升**
- 优化TTS服务的错误处理和日志记录
- 完善TypeScript类型定义，提升代码健壮性

### 🐛 Bug 修复

**剧本播放中断问题修复**
- 修复TTS播放过程中中断不及时的问题
- 修复音频队列处理中的边界条件问题

**章节列表显示修复**
- 修复章节列表在特定情况下显示异常的问题

---

## v0.9.1 (2026-05-15)

### 🐛 Bug 修复

**阅读区滚动同步问题修复**
- 修复点击校对区后阅读区无法正确滚动到对应位置的问题
- 优化滚动定位逻辑，使用更精确的元素位置计算

### 🔧 改进优化

**代码结构优化**
- 新增角色管理功能，支持为小说配置角色信息与音色
- 新增剧本/小说AI情感增强TTS朗读功能
- 重构TTS播放逻辑，支持角色音色差异化配音
- 优化移动端阅读模式布局与播放控制
- 升级API使用统计与配置表单体验

## v0.9.0 (2026-05-14)

### 🐛 Bug 修复

**阅读区搜索按钮搜索弹窗样式修复**
- 修复 search-modal 与 config-modal 设计不一致的问题
- 统一了头部、关闭按钮和内容区域等结构和样式

### 🔧 改进优化

**阅读进度组件重新设计**
- reading-progress 现在显示当前章节的阅读进度百分比
- 新增进度条可视化，直观展示阅读进度
- 新增基于当前阅读速度的预计剩余时间显示
- 阅读进度随页面滚动自动更新（Intersection Observer）
- 不再依赖段落点击来更新进度

**全局搜索弹窗优化**
- global-search-modal 现在像 config-modal 一样居中显示
- 统一了 modal-overlay 结构和样式
- 优化移动端显示，修复挤压问题

**校对队列面板可视化升级**
- queue-stats 现在采用类似 usage-stats 的卡片式设计
- 不同状态使用不同颜色：pending（默认）、running（加载中）、done（成功）、failed（失败）
- 优化 queue-section 和 queue-actions 的可视化效果

**导出功能优化**
- ExportData 函数现在导出到单独的文件
- 设置导出为单个文件
- 每部小说数据分别导出为单独文件
- 更便于管理和查看导出数据

**遮罩层样式统一**
- modal-overlay、global-search-overlay、queue-panel-overlay、chapter-list-overlay 全部统一
- 使用 React Portal 在 document.body 层级渲染，解决 z-index 和定位问题

## v0.8.9 (2026-05-13)

### 🐛 Bug 修复

**阅读区搜索功能修复**
- 修复搜索按钮消失的问题（被错误地限制为仅阅读模式显示）
- 修复搜索结果行号与阅读区显示行号不匹配的问题
- 问题根因：搜索结果存储使用原始索引，但阅读区高亮和滚动使用过滤后索引，导致空行存在时行号不一致
- 修复方案：搜索结果统一使用原始索引存储，`paragraphIndexMap[filteredIndex]` 获取原始索引，确保搜索结果行号与阅读区显示一致

### 🔧 改进优化

**搜索按钮重新显示**
- 将搜索按钮从仅阅读模式显示改为在所有模式下都可访问
- 搜索按钮移至 reader-toolbar 区域，不再隐藏在悬浮操作按钮中

**ChapterNav 布局优化**
- 优化 nav-header 水平内边距，增加元素间距
- 改善 nav-header-actions 内部元素布局，解决拥挤问题

**日志系统增强**
- 扩展 logger.ts 增加多种功能模块专用日志方法：`proofread`、`search`、`tts`、`file`、`ui`、`debug`、`warn`、`errorGeneric`
- 统一日志开关控制，通过 ConfigModal.tsx 的 toggle-switch 控制

**剧本改编功能简化**
- 移除转换粒度选择功能，直接按章节转换
- 移除段落选择功能，简化为整章内容转换
- 代码复杂度降低，用户操作更简洁

## v0.8.8 (2026-05-10)

### 🐛 Bug 修复

**校对区段落索引错位问题**
- 修复点击 btn-check 后校对区第一、第二行无法显示检测状态和结果的问题
- 问题根因：当 `granularity !== "chapter"` 时，初始化结果数组只包含非空段落，但后续调用 `updateParagraphResult` 时使用原始段落索引（包含空段落），导致数组索引与段落索引不匹配
- 修复方案：修改 `useAICheck.ts` 中 `checkChapter` 函数，在非章节模式下也初始化所有段落（包括空段落），确保数组索引与原始段落索引一致

**采纳修改时高亮位置错误问题**
- 修复段落中有多个相同字符时，采纳修改会错误地高亮第一个匹配项而非正确位置的问题
- 问题根因：`ReaderPanel.tsx` 的 `getHighlightInfo` 函数在 `highlight-new` 阶段使用 `para.indexOf(newText)` 查找位置，当文本中有多个相同字符时会返回第一个匹配项
- 修复方案：优先使用精确位置，验证位置处文本是否与新文本匹配，只有位置不匹配时才降级使用 `indexOf`

**移动端滑动误触发点击问题**
- 修复在移动端滑动页面时意外选中高亮段落的问题
- 问题根因：滑动结束后会触发 `onClick` 事件，导致用户只是滚动页面却意外选中了段落
- 修复方案：在 `ReaderPanel.tsx` 中添加滑动检测逻辑（`isScrolling`），在 `touchMove` 时检测移动距离超过阈值则标记为滚动操作，点击时不触发选中

**移动端点击同步滚动定位偏差问题**
- 修复在移动端点击校对区后阅读区滚动定位不准确的问题
- 问题根因：`scrollToElement` 函数使用 `el.offsetTop` 计算滚动位置，在有工具栏的布局中会不准确
- 修复方案：使用 `getBoundingClientRect()` 获取容器和元素的精确位置，计算元素相对于容器顶部的偏移量来计算目标滚动位置

**ReaderPanel 滚动行为与 ProofreadPanel 不一致问题**
- 修复阅读区点击后校对区无法正确居中显示对应段落的问题
- 修复阅读区和校对区滚动同步逻辑过于复杂的问题
- 问题根因：ReaderPanel 和 ProofreadPanel 的 ref 索引逻辑不一致；ReaderPanel 使用了不必要的滚动同步逻辑
- 修复方案：统一 ReaderPanel 的 ref 索引逻辑使用 `originalIndex`；简化滚动逻辑移除不必要的同步滚动，保留点击选中后的同步滚动功能

### ✨ 新功能

**error-count 点击跳转功能**
- 新增点击错误计数快速跳转到第一个未处理错误所在段落的功能
- 当有未处理错误时，error-count 区域显示为可点击状态（鼠标悬停显示手型和颜色变化）
- 点击后自动选中并滚动到第一个包含未处理错误（未采纳且未跳过）的段落

### 🔧 改进优化

**proofread-toolbar 固定显示**
- 修改校对区工具栏为固定显示，不再跟随滑动消失
- 使用 `position: sticky` 配合背景色实现固定效果
- 修复了因 `overflow: hidden` 阻止 sticky 生效的问题

**TaskPanel 样式优化**
- 优化 `segment-index` 和 `segment-title` 的布局对齐
- 添加 `display: inline-flex` 和 `align-items: baseline` 使图标和文字并排显示并与标题持平

**同步滚动功能移除**
- 移除了阅读区和校对区滑动时的同步滚动功能
- 保留点击选中某行后另一个区域滚动到对应段落的功能

**AI Prompt 模板优化**
- 更新了 PROOFREAD_SYSTEM_PROMPT（段落校对提示词）
- 更新了 PROOFREAD_SYSTEM_PROMPT_CHAPTER（章节校对提示词）
- 更新了 SCRIPT_SYSTEM_PROMPT（剧本改编提示词）
- 更新了 DEFAULT_PROMPT（默认提示词，指向 SCRIPT_SYSTEM_PROMPT）
- 优化了校对和剧本转换的 AI 提示词，提升输出质量

**ReaderPanel 高亮滚动逻辑重构**
- 简化 `scrollToParagraph` 函数，与 ProofreadPanel 保持一致的实现方式
- 使用 `el.scrollIntoView({ behavior: "smooth", block: "center" })` 实现居中滚动
- 添加 `setTimeout(50ms)` 确保 DOM 渲染完成后再滚动
- 移除不再需要的 `scrollLock` 机制

---

## v0.8.7 (2026-05-10)

### 🐛 Bug 修复

**动画高亮定位偏差问题**
- 修复 `anim-highlight-old` 和 `anim-highlight-new` 高亮定位存在偏差的问题
- 问题根因：新文本高亮时直接使用原始索引，但 `correctedText` 与 `originalText` 长度可能不同
- 修复方案：在 `ReaderPanel.tsx` 中，新文本高亮阶段使用 `para.indexOf(newText)` 动态查找新文本在实际段落中的位置，而非使用固定索引
- 旧文本高亮（`highlight-old` / `replacing` 阶段）继续使用原始索引，因为此时段落内容尚未改变
- 添加降级处理：如果新文本在段落中找不到，则使用原始索引作为备选方案

---

## v0.8.6 (2026-05-09)

### ✨ 新功能

**校对操作反馈**
- 新增文件：`src/components/Toast.tsx`（Toast消息组件）
- 添加了 Toast 消息提示组件，为采纳修改、撤销、跳过等操作提供明确的成功/失败反馈
- Toast 组件支持成功、错误、警告、信息四种类型，自动3秒后消失

### 🔧 改进优化

**AI校对结果显示问题**
- 修复了AI大模型返回数据后，错误信息无法在对应段落的校对区正确显示的问题
- 问题根因：`checkSingleLine` 函数在初始化结果数组时，未考虑现有结果数组长度小于实际段落数的情况，导致索引错位
- 修复方案：优化初始化条件，当现有结果数组长度不足时重新初始化，并保留已有数据
- 优化了 `useAICheck.ts` 中的索引映射逻辑，确保段落索引与结果数组正确对齐
- 完善了 `proofreadStore.ts` 中 `updateParagraphResult` 的索引处理，强制使用正确的段落索引
- 清理了调试日志，保持代码整洁
- 样式更新：`src/App.css`（添加Toast组件样式）

---

## [0.8.5] - 2026-05-08

### ✨ 新功能

**忽略单词管理**
- 新增忽略单词管理弹窗，支持按章节管理校对时需要跳过的单词（如人名、地名、特殊术语等）
- 校对工具栏新增"忽略单词管理"按钮（⚙️），点击打开管理弹窗
- AI 校对时自动将忽略列表中的单词排除，不再标记为错误
- 支持添加、删除、批量管理忽略单词
- proofreadStore 新增 ignoredWords 状态管理（add/remove/get/clear）

### 🔧 改进优化

**忽略单词管理弹窗 UI**
- 采用 Liquid Glass 设计风格，带毛玻璃背景（backdrop-filter: blur(20px)）
- 忽略单词标签（word-tag）采用圆形 pill 设计，删除按钮为圆形
- 弹窗 z-index 层级优化，确保内容始终在遮罩层上方
- 新增 `--r-full: 9999px` CSS 变量，统一圆形设计语言

**校对工具栏按钮样式统一**
- 取消按钮（btn-cancel）样式从红色改为与整体风格一致的灰色
- 新增忽略单词管理按钮（btn-ignored-words），悬停时显示蓝色高亮效果

### 🐛 Bug 修复

**忽略单词管理弹窗交互修复**
- 修复点击弹窗内容区域无法交互的问题（z-index 层叠冲突）
- 修复全局 modal-overlay 的 backdrop-filter 泄漏到忽略单词弹窗的问题
- 修复忽略单词删除后列表不立即更新的问题（getIgnoredWords 改为响应式选择）

---

## [0.8.3] - 2026-05-05

### ✨ 新功能

**通知服务模块**
- 新增通知服务模块，用于发送校对进度和完成通知
- 在 ProofreadPanel 中添加进度跟踪和通知发送逻辑

**跳过错误功能**
- 新增跳过错误功能及相关 UI 组件

### 🔧 改进优化

**依赖更新**
- 更新依赖，添加 tauri 通知插件

**样式适配**
- 修改样式适配新功能

**阅读面板编辑模式优化**
- 高亮段落进入编辑模式时字体缩小（13px），提升编辑视野与专注度

---

## [0.8.0] - 2026-05-04

### ✨ 新功能

**移动端章节校对状态标记**
- 新增章节左滑标记为"已校对"功能
- 新增章节右滑取消"已校对"标记
- 章节列表右侧显示校对状态图标（lucide-circle-check-big）
- 新增 useSwipeGesture 自定义 Hook 支持触摸滑动手势检测

**阅读面板互斥逻辑**
- TTS 面板与阅读设置面板互斥，同时只能开启一个
- 点击打开一个面板时自动关闭另一个面板

### 🔧 改进优化

**按钮图标更新**
- 设置按钮（btn-settings）图标更换为 Bolt
- 语音设置按钮（reader-settings-btn）图标更换为 BookAudio
- 阅读设置按钮（reading-settings-toggle）图标更换为 LineStyle
- TTS 按钮（reader-tts-btn）图标更换为 BookHeadphones

**移动端浮动按钮优化**
- reader-floating-actions 按钮改为横排布局
- 按钮形状统一为正圆形（36px × 36px）
- 按钮图标完美居中显示
- 样式与 header-right 按钮保持一致

**面板样式优化**
- reading-settings-panel 添加模糊背景效果（backdrop-filter: blur(20px)）
- TTS 面板与阅读设置面板样式统一
- 移动端面板位置调整至浮动按钮上方（bottom: 180px）

**UI 细节优化**
- 自定义颜色标签颜色跟随深色/亮色模式变更（var(--text-secondary)）
- 移动端点击标题自动切换到小说标签页

---

## [0.7.5] - 2026-05-03

### ✨ 新功能

**使用 lucide-react 统一图标系统**
- 全面替换项目中的所有图标为 lucide-react 图标库
- 新增自定义 Select 组件，使用 lucide-react 封装 select 选项
- 新增 Icons.ts 组件支持多种新图标（plus、file、calendar、clock、close 等）

### 🔧 改进优化

**阅读区按钮布局优化**
- 调整 floating-actions 按钮间距统一为 12px
- TTS 面板和阅读设置面板位置调整至按钮组上方，保持统一间距
- 移动端设置按钮只显示图标，完美居中显示

**Select 组件优化**
- 新增 Select 组件支持 ChevronDown 下拉箭头
- 选中项显示 Check 图标
- 选项文字居中显示
- 支持点击外部关闭
- 玻璃效果与整体风格一致

**校对工具栏优化**
- 桌面端与移动端文字大小统一为 12px
- 按钮间距从 10px 减至 6px
- granularity-select 和 start-line-select 间距从 4px 减至 2px
- 标签和 Select 组件图标文字大小统一

**小说列表 UI 优化**
- novel-item-meta 图标文字并排显示
- 文件大小、导入时间、缓存时间均使用 lucide-react 图标
- novel-item-remove 使用 Icons.close 替换 ×
- btn-import-novel 使用 Icons.plus 替换 +

**UI 细节优化**
- btn-theme-toggle 移动端隐藏文字，只显示图标
- mobile-proofread-toggle 图标文字并排显示
- right-tabs 标签图标文字并排显示
- header-left 图标文字并排显示
- app-title 链接点击可跳转到首页（无参状态）

### 🐛 Bug 修复

**ConfigModal 修复**
- 修复 ConfigModal.tsx 语法错误，补齐缺失的闭合括号
- API Key 输入框 toggle-visibility-btn 统一使用 Icons.eye 和 Icons.eyeOff

**Select 组件修复**
- 修复 Select 组件 width 问题，确保占据完整宽度
- 修复 Select 组件 relative 元素居中显示

---

## [0.7.1] - 2026-05-02

### ✨ 新功能

**阅读模式字体大小调整**
- 在纯阅读模式的设置面板中添加字体大小滑块
- 支持 12px - 28px 范围调节
- 实时预览字体大小变化

### 🔧 改进优化

**代码质量提升**
- 修复 ReaderPanel.tsx 中 `readingTextColor` 变量声明顺序问题
- 移除未使用的 `paragraphSpacing` 变量引用

---

## [0.7.0] - 2026-05-02

### 🔧 改进优化

**移动端界面精简**
- 移除移动端快捷操作栏（mobile-action-bar）
- 调整移动端布局底部 padding，从 120px 缩减至 64px

**剧本改编功能优化**
- 移除"按行"粒度转换选项，仅保留"按段落"和"整章"
- 简化剧本转换流程

### 🐛 Bug 修复

**TypeScript 编译错误修复**
- 修复 fileExport.ts 缺少闭合括号导致的语法错误
- 移除 NovelList.tsx 中未使用的函数和变量

**localStorage 配额问题修复**
- 将 chapters 从持久化存储中移除，避免小说内容过大导致 QuotaExceededError
- 章节内容仅保留在内存中，选择小说时从文件系统重新加载

**Tauri 版本同步**
- 同步 Cargo.toml 与 package.json 的 Tauri 依赖版本至 2.11.0
- 修复 tauri-plugin-fs 构建错误

---

## [0.6.6] - 2026-05-02

### 🐛 Bug 修复

**撤销操作高亮显示修复**
- 修复点击撤销后阅读区恢复的原始文本没有高亮显示的问题
- 移除了 `undo-restore` 阶段的高亮限制，确保撤销内容始终可见
- 为 `undo-restore` 阶段添加红色高亮样式，与撤销前的绿色采纳样式形成对比
- 便于用户直观查看哪些内容被成功撤销恢复

---

## [0.6.5] - 2026-05-01

### 🔧 改进优化

**Android 状态栏适配**
- 使用 CSS `env(safe-area-inset-*)` 变量适配 iOS 和 Android 状态栏
- 更新 index.html 添加 `viewport-fit=cover` 支持边缘到边缘显示
- 添加 `theme-color` 和 Apple 移动端相关 meta 标签
- `.app-header` 添加顶部安全区域 padding
- `.mobile-tab-bar` 添加底部安全区域 padding 和高度
- `.app-body` 移动端布局正确计算安全区域

**Android 文件存储路径优化**
- 配置 Tauri fs 插件使用 `BaseDirectory.Document` 存储路径
- 文件保存到 `Android/data/cn.helilab.proofreader/documents/novels/` 目录
- 用户可通过文件管理器直接访问导出的小说文件
- 更新 capabilities 配置，添加 `$DOCUMENT` 路径访问权限
- 更新 file_paths.xml 扩展 FileProvider 路径配置

**Android 构建配置**
- `minSdkVersion` 设置为 24 (Android 7.0)
- AndroidManifest.xml 配置存储权限

**调试日志增强**
- 添加文件保存操作的详细日志输出
- 便于排查 Android 端文件同步问题

### 🐛 Bug 修复

**采纳修改后错误消失问题**
- 修复 `ProofreadPanel` 中 `useEffect` 依赖数组导致的内容变更后 results 被重置的问题
- 将依赖从 `chapter` 改为 `chapter?.id`，避免章节内容更新时误触发 results 重置

---

## [0.6.1] - 2026-05-01

### 🔧 改进优化

**校对 Prompt 优化**
- 减少对引号、省略号全角/半角混用等次要标点问题的提示
- 优先关注错别字、语法错误、逻辑不通的句子、严重排版问题
- 仅检查重大标点错误（如明显错用导致语义混淆、重复标点、严重空格问题）

**剧本转换 Prompt 优化**
- 明确场景编号规范（【场景 1】、【场景 2】等）
- 角色对话格式优化：角色名单独一行，对话单独一行
- 新增【内心独白】格式，专门处理心理描写
- 强调保持原文完整性，不添加或删减重要内容
- 场景之间空一行，结构更清晰
- 明确禁止输出 Markdown 或代码块

---

## [0.6.0] - 2026-05-01

### ✨ 新功能

**阅读区搜索功能**
- 在非纯阅读模式下显示搜索按钮（📍），点击可搜索当前章节内容
- 搜索结果列表展示匹配内容（高亮显示），点击结果自动跳转到对应段落
- 支持 prev/next 导航按钮切换匹配项
- 修复搜索跳转问题，确保点击结果后正确滚动到目标行

**文件导出保护**
- 导出文件时如果文件名已存在，弹出确认对话框
- 用户可选择「覆盖保存」或「自动生成新文件名」
- 新文件名格式：原名 + 时间戳后缀

### 🔧 改进优化

**移动端按钮样式统一**
- 统一移动端所有圆形按钮尺寸为 36x36px，border-radius 50%
- 统一 btn-export-mobile、btn-save-mobile、btn-theme-toggle、btn-settings 按钮尺寸

**按钮风格统一**
- 统一 btn-export、btn-import、btn-save-original 按钮样式
- 移除冲突样式，统一使用 "Liquid Glass" 按钮风格

### 🐛 Bug 修复

**Android 导出问题**
- 修复安卓端导出文件为空的问题
- 改用 Tauri dialog 和 fs 插件处理文件保存
- 添加 TextEncoder 正确编码文件内容

---

## [0.5.5] - 2026-04-30

### 🔧 改进优化

**移动端 UI 布局优化**
- 移动端导出按钮移至顶部 header-right 区域，方便操作
- proofread-toolbar 修复 sticky 定位问题（添加 `overflow: visible`）
- proofread-toolbar 背景添加毛玻璃效果，与 app-header 保持一致风格
- proofread-toolbar 内部三个元素（检测粒度、起始行、检测按钮）改为单行显示
- 移动端收起/显示校对按钮位置调整，紧靠校对区顶部

**移动端阅读区优化**
- 减小阅读区字体大小（768px: 14px → 13px，480px: 13px）
- 减小段间距（8px → 6px，6px → 4px）
- 减小行间距（1.85 → 1.6，1.6 → 1.5）
- 优化阅读区内边距，让内容显示更紧凑

**导出功能优化**
- 移动端导出按钮功能从「导出当前章节」改为「导出整本小说」

---

## [0.5.3] - 2026-04-30

### 🔧 改进优化

**Android 图标尺寸规范化**
- 按照 Tauri 官方文档调整 Android 应用图标尺寸
- 修复 Android 项目生成问题，重新初始化 Android 项目
- 适配多分辨率设备（mdpi/hdpi/xhdpi/xxhdpi/xxxhdpi）

### 🐛 Bug 修复

**Android 构建错误修复**
- 删除失效的 `gen/android` 目录，使用 `tauri android init` 重新生成
- 修复 CI 环境中的 Android 构建路径问题

---

## [0.5.2] - 2026-04-30

### 🔧 改进优化

**阅读背景颜色优化**
- 新增 4 种阅读背景颜色：薰衣草、桃色、鼠尾草、石板
- 背景选项整体居中显示，优化布局
- 所有背景颜色搭配相应的文字颜色，确保在亮色/暗色模式下清晰可读
- 按钮尺寸优化（36px），确保圆形按钮美观

**段间距调整优化**
- 将段间距调整功能扩展到校对模式（非阅读模式）
- 阅读模式下默认使用 50% 的段间距（最小 4px），让阅读更紧凑
- 校对模式下保持完整段间距，便于段落区分和修改定位

**章节标题显示优化**
- 章节标题超出显示区域时自动截断并显示省略号
- 避免长标题覆盖阅读模式开关按钮
- 添加 `flex: 1` 和 `min-width: 0` 确保 flex 容器中的文本截断正常工作

---

## [0.5.0] - 2026-04-30

### 🎉 新增功能

**API Key 可视化改进**
- 将 API Key 输入框改为换行显示，单独占用完整宽度
- 添加眼睛按钮，点击可切换密码显示/隐藏状态
- 使用内嵌 SVG 图标实现睁眼/闭眼状态切换

**自定义选项图标优化**
- 将"自定义"AI 模型配置的 logo 从外部图片改为内嵌 SVG 齿轮图标
- 提升页面加载速度和图标显示可靠性
- 使用灰色系配色，与整体 UI 风格保持一致

### 🔧 改进优化
**配置模态框布局优化**
- API Key 和模型名称输入框改为各自换行显示
- 提升表单填写体验，减少视觉拥挤感

### 🐛 Bug 修复

**React Hooks 警告修复**
- 修复 `ProofreadPanel.tsx` 中 `chapterResults` 的条件赋值导致依赖变化问题
- 将其包装在 `useMemo` 中优化性能
- 为 `useEffect` 添加缺失的依赖 `chapter`, `setResults`, `setStartLine`

**ESLint 配置警告修复**
- 将 `.eslintignore` 文件内容迁移到 `eslint.config.js` 的 `globalIgnores` 配置中
- 删除不再受支持的 `.eslintignore` 文件

### 📦 技术栈

- Tauri: 2.x
- React: 18.x
- TypeScript: 5.x
- Vite: 8.x

---

## [0.3.0] - 2026-04-XX

### 🎉 新增功能

**Windows ARM64 支持**
- 添加 Windows ARM64 构建目标（aarch64-pc-windows-msvc）
- 支持 ARM 架构设备（Surface Pro X、骁龙笔记本等）
- 同时生成 x86_64 和 ARM64 两个版本

**阅读区与校对区联动高亮**
- 点击阅读区段落时，校对区自动高亮对应行
- 点击校对区段落时，阅读区自动高亮对应行
- 无需先进行校对检测即可联动

### 🔧 改进优化

**UI 高亮样式优化**
- 移除蓝色渐变背景，改用纯色深色/浅色背景
- 深色模式：使用较浅的深灰色背景
- 亮色模式：使用较深的浅灰色背景
- 行号与段落使用统一的高亮样式

**MiSans 字体**
- 全局字体更换为小米 MiSans
- 提升中文显示效果

**GitHub Actions 优化**
- 添加 FORCE_JAVASCRIPT_ACTIONS_TO_NODE24 适配 Node.js 24
- 移除 Node.js 20 弃用警告
- Artifact 上传禁用压缩（compression-level: 0），加快上传和下载速度

**Android 构建优化**
- 产物命名格式：ProofReader-v{版本号}-{架构}.apk
- 明确指定 release 版本路径
- 支持版本号自动注入

### 🐛 Bug 修复

**阅读区-校对区联动问题**
- 修复点击阅读区后校对区无法高亮对应行的问题
- 使用 useMemo 确保即使没有校对结果也能显示段落列表

**移动端布局修复**
- 修复章节、校对、剧本面板只显示半屏的问题
- 修复提示词输入框提前换行的问题
- 优化 flex 布局层级

**设置按钮溢出修复**
- 移动端设置按钮只显示图标，不显示文字
- 防止文字溢出圆角框

### 📦 技术栈

- Tauri: 2.x
- React: 18.x
- TypeScript: 5.x
- Vite: 8.x
- Node.js: 24（GitHub Actions）

---

## [0.2.5] - 2026-04-XX

### 🎉 新增功能

**Windows ARM64 支持**
- 添加 Windows ARM64 构建目标
- 支持 ARM 架构设备（如 Surface Pro X、骁龙笔记本等）
- 同时生成 x86_64 和 ARM64 安装包

**应用名称优化**
- 英文名称：Novel Proofreader → Proof Reader
- 中文名称：小说校对助手 → 校对助手
- 统一产品标识，更简洁专业

### 🔧 改进优化

**移动端布局修复**
- 修复章节、校对、剧本面板只显示半屏内容的问题
- 修复提示词输入框在屏幕 40% 宽度位置换行的问题
- 优化 flex 布局层级，确保内容正确填充可用空间
- 添加 min-height: 0 解决嵌套 flex 容器高度计算问题

**GitHub Actions 配置优化**
- build.yml：保留自动触发（push tags）
- macos.yml、windows.yml、linux.yml、android.yml：改为仅手动触发
- 支持按需构建，避免不必要的资源消耗

**Android 设置按钮修复**
- 修复移动端设置按钮文字溢出圆框问题
- 仅显示图标（⚙️），不显示文字
- 优化按钮尺寸和圆角

**代码质量提升**
- 修复 React Hooks 问题（useMemo、useCallback）
- 添加 ESLint 忽略配置
- TypeScript 编译通过，零类型错误

### 🐛 Bug 修复

**布局问题修复**
- 修复 .app-body 高度计算问题
- 修复各面板 overflow-y: auto 不生效问题
- 修复提示词输入框宽度问题

**构建问题修复**
- 修复 Tauri 配置验证错误
- 修复 Android 状态栏重叠问题

---

## [0.2.0] - 2026-04-29

### 🎉 新增功能

**Apple Liquid Glass 设计风格**
- 实现了动态渐变背景效果
- 添加磨砂玻璃视觉效果
- 流畅的动画过渡效果

**响应式布局适配**
- 桌面端：左右分屏布局
- 移动端（< 768px）：上下分屏布局
- 底部标签栏导航

**AI 模型配置页面优化**
- 重新设计配置弹窗 UI
- 支持多种 AI 提供商选择（OpenAI、DeepSeek、SiliconFlow、Mimo、LM Studio）
- 新增调试日志开关

**剧本改编功能**
- 支持按段落/按行/整章转换
- 可选择起始位置
- 自定义提示词支持

### 🔧 改进优化

**React Hooks 最佳实践**
- 使用 useMemo 优化计算性能
- 使用 useCallback 优化回调函数
- 修复 useEffect 中 setState 导致的级联渲染问题

**代码质量提升**
- ESLint 检查通过（零警告）
- TypeScript 类型安全增强
- 删除未使用的变量和导入

**Android 平台支持**
- 添加状态栏安全区域支持
- 修复设置按钮溢出问题
- 优化移动端按钮布局

**应用名称更新**
- 英文：Novel Proofreader → Proof Reader
- 中文：小说校对助手 → 校对助手

### 🐛 Bug 修复

**构建错误修复**
- 修复 Tailwind CSS 依赖问题
- 修复 Tauri 配置验证错误
- 修复 Android 构建配置问题

**UI 修复**
- 修复移动端设置按钮文字溢出圆框问题
- 修复章节切换时状态重置问题
- 修复文本区域高度自适应问题

**GitHub Actions 修复**
- 修复 workflow 语法错误
- 修复签名配置问题
- 修复 artifacts 上传配置

### 📦 技术栈更新

- Tauri: 2.x
- React: 18.x
- TypeScript: 5.x
- Vite: 8.x

### 🚀 部署说明

支持以下平台构建：
- macOS (dmg)
- Windows (exe/msi)
- Linux (deb/AppImage)
- Android (apk/aab)
