---
alwaysApply: true
---

# 基本要求

- 使用中文回复
- 代码注释用中文

# 项目概述

小说校对工具（novel-proofreader），基于 Tauri + React 19 + TypeScript 的桌面应用，支持 AI 校对、角色管理、TTS 朗读、文本对比等功能。

## 技术栈

- **框架**: React 19 + TypeScript（严格模式）
- **构建**: Vite 8
- **状态管理**: Zustand 5（含 persist 中间件）
- **样式**: 分层 CSS（`design-tokens.css` 单一令牌源 + `primitives.css` 的 `ui-*` 原语 + 各功能 css），深浅双主题；禁止裸色值与玻璃/渐变
- **桌面壳**: Tauri 2
- **图标**: lucide-react（统一通过 `src/components/Icons.tsx` 导出）
- **测试**: Vitest 4 + Testing Library

# 代码风格

## 文件组织

- 每个文件顶部用注释块标识用途，格式统一：
  ```ts
  // ============================================================
  // 文件用途简述
  // ============================================================
  ```
- 组件文件使用 PascalCase（如 `DiffModal.tsx`）
- 工具/Hook 文件使用 camelCase（如 `useAICheck.ts`、`textDiff.ts`）
- 测试文件放在对应目录的 `__tests__/` 子目录下

## TypeScript 规范

- 始终启用严格类型（`strict: true` 已开启），避免 `any`，必要时用 `unknown` 替代
- 接口与类型定义放在文件顶部或 `src/types/index.ts`
- 组件 Props 必须显式定义 `interface Props`
- 优先使用 `type` 导入：`import type { ... }`

- 始终启用严格类型，避免 `any`，必要时用 `unknown` 替代
- 接口与类型定义放在文件顶部或 `src/types/index.ts`
- 组件 Props 必须显式定义 `interface Props`
- 优先使用 `type` 导入：`import type { ... }`

## React 规范

- 函数组件 + Hooks，不使用 class 组件
- 状态更新使用 `useCallback` 包裹事件处理函数
- 派生状态用 `useMemo`，避免不必要的重计算
- 大型弹窗组件用 `lazy()` 动态导入
- 副作用清理：`useEffect` 必须返回清理函数（如有订阅/定时器）

## Zustand Store 规范

- Store 文件放在 `src/stores/`，每个 store 职责单一
- 使用 `create` + `persist` 中间件持久化需要的状态
- 选择器用法：`useNovelStore((s) => s.novels)`，避免整 store 订阅
- 跨 store 调用用 `useXxxStore.getState()`（非 React 上下文内）

# 设计系统（统一设计语言）

## 单一来源与底线

- 唯一令牌源：`src/styles/design-tokens.css`。颜色、字号、间距、圆角、阴影、层级、动效一律引用变量；**禁止裸十六进制色值、裸圆角 px、裸 `rgba()`**。
- 视觉基调：**极简中性**，深色为默认主题，`[data-theme="light"]` 为亮色主题。**禁止玻璃模糊、渐变、发光（glow）**；层级靠边框与面层区分，阴影仅用于浮层。
- 旧版「Apple Liquid Glass」规范已废弃：不再使用 `.btn` / `.config-modal` 玻璃态、`--glass-*` 背景、10/14/20/28px 大圆角。

## 令牌速查

- 面层与前景：`--bg`、`--surface` / `--surface-2` / `--surface-3` / `--surface-hover` / `--surface-active`、`--fg` / `--fg-2` / `--fg-3`；描边 `--line` / `--line-strong`。
- 强调与语义：`--accent`（`--accent-hover` / `--accent-soft` / `--accent-line`）、`--red` / `--green` / `--yellow`。校对错误按类型用 `--error-typo` / `--error-format` / `--error-grammar` / `--error-punctuation` / `--error-variant` / `--error-network`。
- 圆角阶梯：`--r-xs` 4 / `--r-sm` 6 / `--r-md` 8 / `--r-lg` 12 / `--r-xl` 16 / `--r-xxl` 20 / `--r-full` 9999。
- 字体：`--font-ui`（系统字体 + Noto Sans SC / PingFang SC）、`--font-reading`（Songti SC / Noto Serif SC）、`--font-mono`；字号 `--fs-2xs` … `--fs-7xl`。
- 间距：`--sp-1` … `--sp-24`（以 4 的倍数为主）；控件高 `--control-h-sm/md/lg`；顶栏 `--header-h`（52px）；移动导航 `--mobile-nav-h`。
- 层级与浮层：`--z-ground` … `--z-max`；遮罩 `--scrim-*`；安全区 `--safe-top` / `--safe-bottom`。
- 动效：`--duration`（140ms）/ `--duration-slow`（220ms），缓动 `--ease`。

## 令牌使用约定

- **禁止引用兼容别名**：历史遗留的 `--glass-*`、`--bg-surface`、`--text-primary`、`--border`、`--danger`、`--on-accent` 等别名已全部从 `design-tokens.css` 删除，引用会导致样式失效。
- 一律使用上面的新语义令牌（`--bg` / `--surface-*` / `--fg*` / `--line*` / `--accent*` / `--red` 等）。
- `ReaderPanel` 的动态阅读参数使用 `--reader-*` 前缀，不占用全局令牌命名空间。
- 新增样式若需要 `rgba()` 形式的透明色，使用令牌文件内提供的 `--*-rgb` 分量变量组合，不得在业务 CSS 里写裸 `rgba()`。

## 组件结构约定

- 优先复用 `src/components/ui/` 下的 Radix 原语（CVA 管理变体），不要新造 `.btn` / `.config-modal` 等旧玻璃类名。
- 按钮：`ui-btn` + `ui-btn--primary` / `--outline` / `--ghost` / `--danger` / `--icon`，尺寸 `--sm` / `--lg`；图标 `<Icons.xxx size={16} />`，新增图标先在 `Icons.tsx` 注册。
- **按钮跨端显示约定（唯一标准，见设计稿画板⑥）**：
  - 桌面端 / Web 端：按钮一律 **图标 + 文字并排**，图标在左、文字在右；入口裁剪只影响「有哪些按钮」，不改变按钮形态。
  - 移动端（≤640px）：常规按钮默认 **只显示图标**，用 `ui-btn--icon`（触控区 ≥44px），必须提供 `aria-label` / `title` 作为可访问名称。
  - 唯一例外：**底部 Tab** 必须图标 + 文字同时显示（文案 ≤4 字，选中态 `--accent`，叠加 `--safe-bottom`）。
  - 关闭 / 刷新 / 更多等明确的图标工具按钮，三端均可保持纯图标；除此之外不得在移动端省略按钮文字。
- 弹窗：统一用 `<Dialog>`（`components/ui/dialog.tsx`，`Modal` 仅为其别名；底层 Radix 提供焦点陷阱/Esc/滚动锁/ARIA）。结构固定为 `ui-overlay`（scrim 遮罩）+ `ui-dialog--{size}` + `ui-dialog-header`（52px）/ `ui-dialog-body` / `ui-dialog-footer`（60px）+ `ui-dialog-close`，**无玻璃态、无背景模糊**。`footerAlign="between"` 时用 `ui-dialog-footer--split`（辅助操作在左、主操作在右）；长表单/全屏弹窗 `bodyClassName="ui-dialog-body--flush"` 去掉内边距。
- 弹窗尺寸档（唯一标准，见设计稿画板⑤）：`sm` 400px（确认/提示）、`md` 520px（表单/选择器）、`lg` 720px（默认值，设置/常规）、`xl` 980px（对比/管理）、`full` `calc(100vw − 32px)`（角色扮演/沉浸）。宽度用 `min(档位宽, calc(100vw − 32px))`；高度上限含 `--safe-top` / `--safe-bottom`。**新建弹窗须显式传 `size`，不得依赖默认 lg。**
- 现有 14 个业务弹窗归位：sm=`ConfirmModal`/`ModelLoadPromptModal`/`RoleplayProfileModal`；md=`WordReplacementModal`/`CJKVariantsModal`/`ServerFilePickerModal`；lg=`ConfigModal`/`NovelEventModal`/`FirstRunGuideModal`/`AudiobookDraftModal`；xl=`DiffModal`/`SfxLibraryManagerModal`；full=`RoleplayModal`/`AudiobookAmbienceModal`。`Modal.tsx` 只是 `Dialog` 的通用外壳别名，新弹窗直接用它即可，不要另起一套 overlay 样式。
- 移动端弹窗（≤640px）：宽度 `calc(100vw − 32px)`，叠加安全区；底部按钮 ≥44px，窄屏占满整行；长表单改全屏 sheet（头部固定、主体滚动、底部操作吸底）。
- 卡片与空态：`ui-card` / `ui-card-header` / `ui-card-body`、`ui-empty` 系列；表单用 `ui-field` / `ui-input` / `ui-textarea`。
- 面板（Panel）：`tts-panel`、`reading-settings-panel` 等沿用 `.panel-header` + `.panel-title` + `.panel-body` + `.close-btn`，但样式只引用令牌。
- 浮动操作按钮（FAB）：当前为 `.roleplay-picker-fab`（右下角，`--z-elevated`）；移动端底部偏移须叠加 `--safe-bottom`，触控区 ≥44px。旧的 `character-actions-fab-wrapper` 已无对应样式。
- 移动端：触控区 ≥44px；所有底部浮层与导航必须叠加 `--safe-bottom`。

## 三端设计稿规范

统一外壳 = 顶栏 + 工作区；三端只裁剪布局与入口，不换配色、字体、圆角。设计源文件：https://ardot.tencent.com/file/758603901994529 （桌面 / Web / 移动 / 令牌规范 / 弹窗体系 / 按钮规范六画板，深浅双主题已验证）；PNG 快照与说明落盘在 `docs/design/`（`README.md` + 01–07，团队可直接查阅）。弹窗体系规范见画板⑤，含 5 档尺寸、结构解剖与全部 14 个业务弹窗归位；按钮跨端显示约定见画板⑥。

| 端 | 布局 | 特有处理 |
|---|---|---|
| 桌面端 | 1440×900：顶栏 + 小说/章节/阅读/校对四区；侧栏宽 `--sidebar-novel-w` / `--sidebar-chapter-w` / `--aside-w` | 完整导出 EPUB、存回原文件、有声书、角色扮演入口 |
| Web 端 | 1280×900：浏览器内同款外壳（顶栏 48px） | 原生文件对话框改为「从服务器目录导入」弹窗（路径列表 + 取消/导入）；隐藏桌面专有入口 |
| 移动端 | 390×844 ×2：单栏 + 五 Tab 底部导航（`--mobile-nav-h`） | 小说列表页（FAB + 进度卡）；阅读/校对上下分栏，五 Tab 中「阅读」高亮；常规按钮仅图标，底部 Tab 图标+文字 |

- 阅读区用 `--font-reading`，15px / 30px 行高；界面用 `--font-ui`，13/14px。
- 校对错误卡按红/黄/蓝/绿/紫语义色分级：卡片面层 `--surface-2` + `--r-sm`，左侧色条标类型，标题用对应错误语义色。

## 断点阶梯（唯一标准）

- `sm = 640px`（手机单列）、`md = 960px`（移动端上界，进入平板/桌面多栏）、`lg = 1280px`（平板上界，进入完整桌面四栏）。
- TS 唯一来源：`src/utils/mobile.ts` 的 `BREAKPOINTS`；`isMobileDevice()` ≤960、`isTabletDevice()` 961–1280、`getDeviceType()` 三段式。
- CSS `@media` 只允许 640 / 960 / 1280 三档；`min-width: 961px` 仅作 md 的反向条件。禁止再出现 480 / 600 / 900 等散值。
- 改断点必须同步 `BREAKPOINTS` 与全部 CSS 媒体查询，并回归三端布局。

# 日志规范

- 使用 `src/utils/logger.ts` 的 `logger` 对象，不直接 `console.log`
- 日志方法：`logger.request()` / `logger.response()` / `logger.error()` / `logger.info()` / `logger.warn()` / `logger.debug()` / `logger.errorGeneric()`
- 日志标签用方括号前缀，如 `[DiffModal]`、`[TTS]`、`[AI]`
- TTS 服务日志用 `logger.tts()`，由 ConfigModal 调试设置控制开关

# 工程约定

## 修改原则

- 最小化改动：只改必要的代码，不顺手重构无关代码
- 不主动新增文档文件（.md），除非用户明确要求
- 优先编辑现有文件，不随意创建新文件
- 删除代码时彻底删除，不留 `// 已移除` 之类注释

## 测试

- 改动 `utils/`、`stores/` 下的逻辑后运行 `npx vitest run` 确认测试通过
- 测试文件与源文件同名，放在 `__tests__/` 目录

## 性能注意

- 大文本（>2000 字符）的逐字符 diff 会降级处理，避免 O(n*m) 性能问题
- 大列表渲染注意虚拟化或分页
- Zustand persist 的数据注意控制体积，超大内容（如小说全文）单独存储

## 变更日志（强制）

- **每次代码改动都要在 `CHANGELOG.md` 顶部的 `## 未发布` 区块追加条目**，按「新增 / 修复 / 优化」等分类归入对应小节，并写明影响的功能与文件行为变化
- `## 未发布` 区块常驻，多次改动持续累加到同一区块，不重复新建
- **只有用户明确说明「提升版本号」时**，才把 `## 未发布` 改名为 `## vX.Y.Z (YYYY-MM-DD)`，并同步更新 4 处版本号（见下节）；在此之前不得自行改版本号
- 纯讨论、代码审查、诊断且未改动代码时无需写日志

## 版本号更新

- 更新版本号时必须同步 4 处：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`signing.config.json` 的 `app.version`（`Cargo.lock` 由 `cargo check` 自动同步，Android versionName 由 tauri.conf.json 生成，无需手改）
- 版本号更新后一律验证签名配置：运行 `node scripts/signing-check.mjs --strict`，确认「全部关键项通过」；`configKey` 随配置内容变化，失效时先跑 `npm run signing:apply`，若仍不一致则按自检输出「按内容应为 sha256:...」的值回填 `signing.config.json` 的 `configKey` 后复检
- 不要为修版本一致性运行 `npm run setup:signing`（交互式向导，会重新生成密钥）；`updater.publicKey` 为空属既有告警，不阻塞校验

# 提交规范

详见 `git-commit-message.md`，要点：

- 格式：`<type>: <中文简述>`（不超过 50 字，不以句号结尾）
- 类型：`feat` / `fix` / `refactor` / `perf` / `style` / `chore` / `docs` 等
- 仅在用户明确要求时才创建提交
