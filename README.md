# Pi Desktop

基于 [pi agent SDK](https://github.com/earendil-works/pi-coding-agent) 构建的 Electron 桌面端 AI 编码助手：把 pi 的 agent 能力（工具调用、技能、子 agent、MCP、长任务）放进一个图形化工作台 —— 对话、会话树、代码 / diff 面板、内置终端与浏览器、多供应商模型管理。

- **配置目录完全独立**：使用 `~/.pi-desktop/`，与 pi CLI 的 `~/.pi/agent/` 互不影响，不做迁移
- **SDK 进程内集成**：主进程直接创建 pi 的 `AgentSession` / `ModelRuntime`，不依赖外部 `pi` 可执行文件
- **跨平台**：macOS（主目标）、Windows、Linux

## 功能特性

### 对话与输入

- 流式输出、Markdown 渲染（highlight.js 语法高亮）、思考块折叠、工具调用卡片（展开查看参数与结果，一键在面板打开文件 / diff）；`path:line` / `path:start-end` 形式的行内代码可点击跳转到右侧文件预览并定位行区间
- 连续工具活动自动折叠成组；消息操作栏（复制 / 从此处分叉 / 编辑上一条用户消息 / 时间戳）；编辑上一条用户消息会先回退会话树到该消息之前再以新内容重新发送，取消或切换会话自动丢弃
- **Command Center**（`⌘K`）：统一搜索并执行动作 / 设置页各 tab / 会话 / 项目文件 / 斜杠命令；空查询展示常用动作与最近会话，支持键盘上下选择与回车执行
- **对话内查找**（`⌘F`）：查找栏在消息文本节点中高亮全部命中并自动滚动当前项（不回改消息 DOM，流式期间也可用）；跳转到历史轮次继续使用左侧用户消息书签栏
- 输入框：自动增高、图片粘贴 / 拖拽 / 上传（可拖拽排序多张图片）、文本文件追加、长文本自动折叠为附件（可展开编辑，避免误折叠）、按会话记录输入历史（`↑` / `↓` 浏览，持久化到 `~/.pi-desktop/composer-state.json`）、`+` 快捷菜单、`@文件`（分组、输入高亮、目录逐层下钻、IME 选词确认后回填但不关菜单）`$技能` `/命令` 分组补全、模式切换（标准 / Plan / Goal）、权限策略与模型选择、上下文占用圆环
- **代码评论**：助手代码块右上角或 Monaco 编辑器选中代码（`⌘⌥M`）发起评论卡片，填写意见后随消息一起作为带文件/行号/代码片段的提示词块发给模型
- 待发送队列：steer / followUp 分区，拖拽排序、跨区切换、撤回回输入框（可带附图，队列编辑不丢图）
- 用户消息书签栏：按比例定位、悬停预览、点击跳转
- **引用批注**：选中回复里的一段文字，选区上方浮出「添加到对话」，点一下变成输入框上方的引用卡片，可补一句「想改哪儿」；发送时与正文一起拼成提示词块（配合浏览器「标记页面元素」，就是指着页面/指着回答提需求）
- **本次改动预览**：每轮回复末尾列出 agent 这轮改过的文件（`+/-` 统计，写文件带「写入」标注），点文件名在右侧打开该文件 diff，点「审核」打开审核面板（左侧文件列表 + 右侧整份前后内容 diff）；支持「还原本轮」（按工具调用前快照恢复本轮改动的文件）
- **轮级折叠与失败卡片**：每个回复轮次可整体折叠中间步骤（只保留最终回复与改动卡片，完成后自动折叠、流式/失败时自动展开）；失败回合显示错误分类卡片，带错误码 / HTTP 状态 / 请求 ID 与「继续」按钮；用户中止的回合会在下一轮附带隐藏的 system-reminder，避免模型误以为任务已完成
- 交互面板：`ask` 提问（支持结构化选项）、权限审批（含危险命令标记与决策模型判定）、Plan 审批、TODO 面板与悬浮进度胶囊

### 会话管理

- 按项目分组的会话列表：搜索、排序、重命名、复制、删除、导出，右键菜单操作
- 自动标题：首轮结束后由会话模型轻量生成中文标题（限制 24 字、仅一次，不覆盖用户自定义名称）
- 全屏会话树：覆盖所有 entry 类型（消息 / 工具 / 分支摘要 / 压缩 / 模型切换 / 计划 / 目标 / 子 agent / 自定义），支持选中导航、分叉、摘要
- 分叉（按 entry 或按时间点）、跨项目会话全文搜索
- 会话属性弹窗（系统提示词（只读 Monaco）/ 工具 / 技能 / MCP）与项目属性弹窗（项目级技能 / MCP / 记忆）
- 导出 JSONL 与 HTML（HTML 由 SDK 模板渲染成可分享的单文件报告）

### 模型与供应商

- 内置供应商 42 个（Anthropic / OpenAI / Google / DeepSeek / xAI / Mistral / Groq / Bedrock / Vertex / OpenRouter 等），填入 API Key 即用其内置模型清单
- 自定义 OpenAI 兼容 / Anthropic Messages 供应商，可从 `/v1/models` 拉取模型列表
- 模型预设：按模型 ID 自动带出上下文窗口、最大输出、价格、视觉 / 推理能力与思考等级（数据来自 SDK 内置目录，离线可用）
- 思考等级切换、默认模型设置、可搜索的模型选择器

### 上下文与压缩

- 上下文占用圆环 + 明细弹窗（按角色拆分 token、近期消息估算、已测量 / 估算用量区分、自动压缩阈值线与压缩参数展示）；模型配置保存后已有会话的上下文窗口热更新（只改窗口上限、保留已用量；清空自定义窗口回退根据实际用量推断容量，不再回落写死值）
- 上下文压缩请求只发送纯文本（图片附件不进入摘要请求），普通请求按模型 `input` 能力降级不支持的媒体（含工具结果中的图片）
- 手动压缩、自动压缩开关、`reserveTokens` / `keepRecentTokens` 配置
- 压缩增强：支持自定义压缩关注项（`settings.json` → `compaction.customInstructions`）、自动保留当前 TODO 清单与会话恢复指针（session 文件 + 当前分支节点 + tokens）、摘要最小长度校验与超长时递归缩量重试，失败自动回退 SDK 默认压缩
- 全局自定义指令（`~/.pi-desktop/AGENTS.md`）

### 长任务：Goal / Plan / TODO

- **Goal 模式**：带 token 预算的长期目标，agent 自主推进直至完成或受阻，可暂停 / 恢复 / 编辑 / 清除，状态条展示预算消耗
- **Plan 模式**：只读探索 → `propose_plan` → 审批面板逐条批注（评论 / 删除）+ 全局备注 → 批准后执行
- **TODO 面板**：分阶段任务清单（待办 / 进行中 / 已完成 / 已放弃）与悬浮进度胶囊

### 子 Agent 与后台任务

- 子 agent 委派（扁平 / 批量 / 异步），运行面板在右侧工作区的「子 agent」标签里（与记忆面板同一套标签区，可拖宽、可与 diff 并存），可查看运行状态、当前工具、轮次与 token 消耗，支持停止与引导；设置页「智能体配置 → 子智能体」可整体关闭（关闭后不注入 `task` 工具）
- 运行详情弹窗：对话 / 结果 / 工具调用三个视图，运行中实时刷新，结束后可回放子会话
- 内置 4 个 agent 定义（generalist / reviewer / scout / worker），支持用户级（`~/.pi-desktop/agents/`）与项目级（`<cwd>/.pi-desktop/agents/`）自定义
- 后台任务：`bg_run` 启动长命令，面板查看状态 / 时长 / 输出字节 / 退出码，可停止与删除；完成通知会自动唤醒 agent 继续处理

### 代码工作区

- 右侧工作区：代码 tab + 浏览器 tab 统一管理，读取 / 编辑自动路由到文件或 diff，可拖拽宽度与最大化；标签支持拖拽排序、关闭后从历史重开、全屏查看，文件标签可在预览 / 源码之间切换
- **文件预览**：图片 / Markdown / HTML / JSON / CSV / 纯文本 / SVG 内嵌预览（SVG 以 `<img>` 白底渲染，HTML 仅在未截断时用 iframe），超过 512KB 自动截断并提示，可切源码或外部应用打开
- Monaco 编辑器：文件树（懒加载、过滤）、面包屑（可展开目录树，支持 `文件:行号` 定位）、Markdown 源码 / 预览切换、用外部应用打开
- Diff 查看器：从 unified patch 重建原文 / 修改后，双栏对比
- 改动审核面板：按轮汇总 agent 改动过的文件，右侧展示「这一轮开始时 / 当前」的整份文件对比（从当前文件倒序反应用 patch 还原，计算放在 Web Worker 中避免阻塞；失败退回 patch 片段并可打开实际文件；Diff 自动滚到首个变化处）；文件预览标签重新激活时自动刷新内容
- **内置浏览器**：WebContentsView 标签页，地址栏与导航控制；agent 通过内置 `pi-browser` MCP 工具操作页面（打开 / 导航 / 点击 / 输入 / 截图 / 网络与控制台捕获，默认关闭）；权限 / 设备 / 屏幕捕获请求一律拒绝（fail-closed），页面 `beforeunload` 不阻塞自动化导航（主进程统一拦截 `will-prevent-unload`）
- **标记页面元素**：浏览器工具栏的十字准星按钮进入元素选择模式（悬停高亮 + 元素信息卡，Esc 取消），点选后只截该元素矩形（按 CSS 坐标系与缩放换算，与页面可视区域裁剪对齐），在输入框上方生成批注卡片；元素引用失效时返回可行动提示（重新 snapshot / 重新点选）；发送时元素信息与批注拼成提示词块、截图作为图片附件一起发出，适合「这个按钮颜色不对」「这块像素图怎么来的」这类指着页面提的需求

### 终端

- node-pty + xterm.js 底部面板：多标签、新建 / 关闭 / 清屏、高度拖拽
- Shell 自动探测（Windows 优先 PowerShell）、字体 / 字号 / 主题跟随设置

### 键盘快捷键

- 设置页「键盘快捷键」tab：按分类（会话 / 视图 / 对话）列出全部可配置动作，点按键胶囊后按下新组合即改绑，可单条恢复默认或清除（未分配），支持搜索与「全部重置为默认值」
- 默认绑定：`⌘N` 新建会话、`⌘K` Command Center（动作 / 会话 / 文件 / 命令统一搜索）、`⌘F` 对话内查找、`⇧⌘T` 会话树、`⌘B` 会话侧栏、`⇧⌘E` 右侧工作区、`⌘J` 终端、`⌘,` 设置、`⌘L` 聚焦输入框、`⌘.` 中止回合（Windows / Linux 为 `Ctrl`）
- 数字快捷键 `⌘1-9`（macOS）可设为「切换右侧工作区标签页」或关闭
- 绑定写入 `~/.pi-desktop/ui-config.json` 并立即生效；系统 / 窗口占用的组合（`⌘W`、`⌘Q`、`⌘Tab`、`Alt+F4` 等）与重复绑定会被拦截并提示原因

### 设置页

- 左栏按「界面与交互 / 模型与智能体 / 能力扩展 / 数据与诊断」四组分组导航，顶部常驻设置搜索
- 搜索支持别名（如「字体」「api key」「token」「权限」），结果按 tab 分组，可用 `↑` / `↓` 选择、`Enter` 打开、`Esc` 清空
- 命中分区后在右侧自动滚动到该分区标题并短暂高亮，切换 tab 时内容区自动回到顶部

### MCP / 技能 / 钩子

- **MCP**：stdio / HTTP / SSE 三种传输，全局（`~/.pi-desktop/mcp.json`）与项目（`<cwd>/.mcp.json`）两级配置，连接状态与工具列表可视化，可设置自动连接；agent 通过单个 `mcp` 代理工具按需连接调用；保存配置后热生效（自动断开已删除 / 禁用 / 变更的服务器并重连，开启自动连接时连接新增服务器，并提示变更摘要）
- **技能**：内置 / 用户 / 项目 / 插件 / 临时五种来源，启用禁用、编辑、删除、从目录或 zip 导入，支持禁用模型自动调用
- **钩子**：18 个 SDK 事件（输入 / 智能体 / 工具 / 会话 / 供应商），执行 shell 命令，可阻断或改写输入。支持用户级 `~/.pi-desktop/hooks.json` 与项目级 `<cwd>/.pi-desktop/hooks.json`；每条钩子可配 `matcher`（工具名精确 / `|` 多选 / 正则，仅 `tool_call` / `tool_result`）、失败策略 `onError`（`continue` / `block`，`block` 时失败对可阻断事件按阻断处理）、`async` 后台执行（观察型事件不等待完成）；观察型事件的钩子并发执行，阻断/改写事件按配置顺序串行以免改写结果竞态。项目级钩子默认不受信任、失败即拒绝（fail-closed），需在 设置 → 钩子 中逐个信任（直接调用脚本按脚本内容绑定，脚本改动后重新变为未信任），输入框有未信任 / 未读提示徽标

### 记忆系统

- 跨会话长期记忆：`USER.md` / `MEMORY.md` / `LESSONS.md` / `STANDING.md` + 项目记忆
- 自动 / 审核 / 显式三种写入策略，提取与合并流水线，候选审核、历史回滚与旧数据迁移
- 右侧工作区：代码 / diff / 审核 / 记忆 / 子 agent / 后台任务 / 浏览器都以标签页共存，关掉最后一个标签时面板自动收起
- 记忆工作区：聊天头部的记忆按钮打开右侧「记忆」标签页（概览 / 注入 / 审核三段），有候选待审核时按钮显示橙色角标数字；概览里能看到自动沉淀触发条件、检索索引状态与失败会话原因
- 历史会话检索：`session_search` 在过往会话的对话文本里按相关度检索（默认当前项目，可跨项目），命中后用 `session_read` 展开前后原文；索引按会话文件 mtime/size 增量维护，180 天前的消息自动淘汰
- 自动沉淀：每 12 轮对话 / 20 次工具调用、捕获到你的纠正（「不对 / 应该是…」）、或上下文压缩前，在后台提取一次；产物只进候选，需审核后写入
- 检索走本地 SQLite FTS5 索引（`node:sqlite` 内建，无额外依赖）：按相关度排序，中文两字词与英文缩写也能命中；索引是派生数据，可在设置页一键重建
- 查看入口：聊天头部「记忆」面板会展示本会话注入明细与候选；全局记忆文件在设置页「记忆系统」，项目记忆（含候选审核、检索来源、变更历史）在侧栏项目的「项目属性」弹窗 → 记忆页

### 权限与安全

- 五种审批策略：全部询问 / 自动放行安全操作（默认）/ 决策模型判定 / 帮我审批 / 全部放行
- **持久化权限规则**：设置页「智能体配置 → 权限沙箱」可维护 `~/.pi-desktop/permission-rules.json` 中的 allow / deny 规则（bash 按命令前缀 token 匹配，其余工具按整工具通配）；审批面板支持「始终允许 / 始终拒绝」一键写入规则（根据当前调用给出保守前缀建议），并可填写可选的拒绝原因随结果返回给模型。
  - 优先级：持久化 deny 规则在除「全部放行」外的所有策略中最先拦截，不弹审批；持久化 allow 规则在全部询问 / 自动放行安全操作中跳过审批，但危险命令仍会弹审批；决策模型判定 / 帮我审批分支不因 allow 规则短路（含模型审批时「始终允许」自动降级为单次允许、不落盘）
  - allow 规则对 bash 的每个命令段都严格匹配（出现重定向、变量展开、管道/分号等结构时不匹配），不信任通配；deny 规则对任一段匹配即可命中
- **帮我审批（reviewer-auto）**：需要审批时起一个只读的评审员子会话（能读对话转录 + `read/grep/find/ls` 查证），判断「风险等级」与「用户是否真的授权了这件事」后自动放行或拒绝；放行/拒绝都会在审批面板留下结论条，可事后追溯
  - 只审「本来会问你的」：白名单内的安全调用（read / ls / git status / 项目内写文件等）直接放行，不惊动评审员；命中危险规则的调用不会被白名单或会话放行短路
  - 评审员拿不到 `bash`（只读），不加载任何扩展（不会递归审批），会话用 `inMemory`（不落盘、不进会话列表）
  - 评审员会把用户通过 ask 工具给出的回答视为可信授权依据（仅当工具确实收到用户回答，不从工具结果或助手消息推断授权）；ask 结构化选项问题会保留选项文本
  - 结构化证据：请求中附带本会话最近 8 条评审 / 人工审批结果（含用户拒绝反馈）、用户 replyTo 引用批注块，以及危险 / 破坏性命令前的 `git status --short --branch` 快照；评审提示词要求严格 JSON 输出并可识别历史拒绝模式
  - 安全底线：`critical` 与「高风险且无授权」由代码层强制改写为拒绝，不听模型自觉；磁盘级写入与自毁类命令直接跳过评审员交人工
  - 韧性：超时 / 未配模型 / 输出不合规 / 连续拒绝达阈值都默认**回退人工审批**（可改为直接拒绝），评审放行只对本次调用生效、不写入会话放行
- 安全工具与 Bash 命令白名单、结构化危险命令检测（rm / git 破坏性操作 / 提权 / 关机 / 删除类命令等，包装器解包后识别）、按会话放行、异常时失败即拒绝
- 决策模型（classifier）：自定义端点、注册表管理、试跑面板（可改状态 / 问题 JSON 并查看判定概率），可为自动审批提供置信度阈值
- renderer 禁用 `nodeIntegration`，所有 Node 能力经 IPC 暴露；项目文件读取以真实路径校验边界，凭证文件禁止通用读取

### Git 与改动溯源

- 分支显示与切换（聊天区与状态栏）；非 Git 项目在「非 Git 仓库」右侧提供一键 `git init` 建仓库按钮
- **工作树管理**：分支下拉中列出 `git worktree` 列表，可新建工作树（默认在仓库同级 `<repo>-worktrees/<分支>`，也可在设置页「工作树」指定根目录；创建前可选 `git fetch --prune`；已有分支直接检出、远端分支自动 `-b --track`，否则 `-b` 新建）、在会话中打开（切换 cwd 并重建 runtime）、移除（可按设置跳过确认，脏工作树需确认强制移除，拒绝主工作树与当前目录）。设置页「工作树」tab 管理创建/清理选项与受管工作树列表（由 pi-desktop 创建、可在此移除/刷新）
- **git-ai 改动溯源**：把 edit / write / bash 的 checkpoint 上报给 `git-ai`，使 `git-ai log` / `blame` 能区分 AI 与人工改动；设置页可开关、指定二进制路径、限定上报范围（全部 / 仅文件 / 仅 shell）

### 视觉能力

- `read_img` 工具：当前模型不支持图片输入时，用设置页指定的视觉模型"看图"，结果回填给主模型

### 网络搜索

- 内置 `web_search` 工具：**免 Key、免配置**，开箱即可搜网。默认 `auto` 模式按 Parallel 免 Key MCP → Bing → Brave → 360 → 自建 SearXNG 顺序尝试，某个源失败 / 被限流自动降级；结果带标题、链接与摘要，并标明「自动降级」链路
- 设置页「智能体配置 → 网络搜索」：总开关（关闭后不再向 agent 注入该工具）、指定搜索源、每次结果条数、自建 SearXNG 地址、「测试搜索」（用当前配置真实搜一次并展示命中条数）
- 结果按 query 缓存 5 分钟（同一轮里重复查询不重复打网络）；全部源失败时工具返回可读原因而不是把回合打成错误

### 统计与日志

- **用量统计**：按日期区间 / 模型统计 token、缓存命中率与成本，趋势图、模型占比、逐模型明细表（worker 线程扫描会话 JSONL，可取消）
- **日志**：按通道（classifier / model / tools / permission / app）开关、级别、保留天数，JSONL 落盘并可预览与清理（默认关闭，不阻塞主流程）

### 界面与个性化

- 10 套主题族（Atom One / VS Code Modern / GitHub / JetBrains / Monokai / Material / Night Owl / Solarized / Xcode / Claude）× 系统 / 深色 / 浅色
- 毛玻璃半透明开关：标题栏 / 左侧会话栏 / 底部状态栏可透出窗口原生材质（macOS vibrancy / Windows acrylic），关闭后这三个区域改用主题不透明背景色（仅渲染层，不改窗口材质）
- 全局字号（rem 基准）、界面字体、面板宽度、聊天区显示项（书签 / 思考块 / 工具折叠）
- Monaco：54 套社区主题 + 内置主题，字体 / 字号 / 行高 / Tab 宽度 / 连字 / 换行 / 小地图 / 行号 / 粘性滚动 / 缩进参考线，带实时预览
- 终端字体与字号；原生系统通知（总是 / 仅失焦 / 从不，可分别控制轮次完成与 ask 提问）
- 全中文界面，文案集中在 `src/i18n/zh.ts`

## 技术栈

| 层        | 技术                                                                                   |
| --------- | -------------------------------------------------------------------------------------- |
| 运行时    | Electron 44.5（macOS 使用 `hiddenInset` 标题栏 + vibrancy，Windows 使用 acrylic 材质） |
| 界面      | React 18.3 + TypeScript 5.9                                                            |
| 构建      | Vite 6.4 + vite-plugin-electron                                                        |
| 状态      | Zustand 4.5（单一 store）                                                              |
| 样式      | Tailwind CSS 3.4 + @tailwindcss/typography（`od-*` CSS 变量色板）                      |
| 编辑器    | Monaco Editor 0.52                                                                     |
| 终端      | @xterm/xterm 6 + node-pty 1.1                                                          |
| Markdown  | marked 18 + DOMPurify + highlight.js 11                                                |
| Agent SDK | @earendil-works/pi-coding-agent 1.10.0（+ pi-ai 1.10.0）                               |
| MCP       | @modelcontextprotocol/sdk 1.30                                                         |
| 测试      | Vitest 4（127 个测试文件）                                                             |
| 打包      | electron-builder 26                                                                    |

## 快速开始

### 环境要求

- Node.js ≥ 20（推荐 v24）
- npm
- macOS 13+（构建 dmg）；Linux / Windows 亦可运行

### 安装与运行

```bash
npm install     # postinstall 会修复 node-pty 权限并为 pi SDK 打补丁
npm run dev     # 启动 Vite dev server + Electron 主进程（自动开窗口与 DevTools）
```

`postinstall` 做两件事：`scripts/fix-pty-perm.js` 给 node-pty 的 `spawn-helper` / `.node` 文件补执行权限；`scripts/patch-pi-loader.js` 修补 pi SDK 的扩展加载器（`dist/core/extensions/loader.js`），让打包后的 bundle 能正常解析扩展与 SDK 内部包（SDK 若存在嵌套依赖，会尝试在项目 `node_modules` 补软链，源不存在则跳过）。若 node-pty 缺少预编译产物，还需要本机 C++ 构建工具链（Xcode Command Line Tools / build-essential）。

### 打包

```bash
npm run electron:build          # 当前平台安装包：mac dmg / win nsis / linux AppImage
npm run electron:build:win      # Windows x64 便携版（portable）
npm run electron:build:win:dir  # Windows x64 免安装目录
```

打包产物在 `release/`。macOS 构建为**未签名**（`identity: null`），首次打开需右键「打开」，或执行 `xattr -dr com.apple.quarantine "/Applications/Pi Desktop.app"`；未签名状态下系统通知会走 AppleScript 兜底。

## 常用脚本

| 脚本                                        | 说明                                                 |
| ------------------------------------------- | ---------------------------------------------------- |
| `npm run dev`                               | 开发模式（Vite + Electron，自动打开窗口与 DevTools） |
| `npm run build`                             | `tsc -b` 类型检查 + Vite 生产构建                    |
| `npm run electron:build`                    | 生成图标 + 构建 + electron-builder 打包当前平台      |
| `npm run electron:build:win` / `:win:dir`   | Windows x64 便携版 / 免安装目录                      |
| `npm run icons`                             | 由 SVG 生成 `icon.png` / `.ico` / `.icns`            |
| `npm run lint` / `lint:fix`                 | ESLint 检查 / 自动修复（应保持 0 error）             |
| `npm run format` / `format:check`           | Prettier 格式化 / 检查                               |
| `npm test` / `test:watch` / `test:coverage` | Vitest 单次 / watch / 覆盖率                         |
| `npx tsc -b`                                | 单独跑类型检查（无输出即通过）                       |

## 目录结构

```
piui/
├── electron/                     # Electron 主进程
│   ├── main.ts                   # 入口：窗口、菜单、单实例锁、退出确认
│   ├── config-dir.ts             # ~/.pi-desktop 配置目录（重定向 SDK 默认路径）
│   ├── pi-bridge.ts              # 核心：封装 AgentSession/ModelRuntime，注册全部 IPC
│   ├── provider-config.ts        # 内置/自定义供应商与凭证读写
│   ├── model-presets.ts          # 由 SDK 目录构建的模型预设索引
│   ├── ipc/                      # 按功能拆分的 IPC handler（24 个注册器）
│   ├── goal/ plan/ subagents/    # 长任务：目标、计划、子 agent
│   ├── background-tasks/         # 后台任务（bg_run）
│   ├── memory/ hooks/ mcp/       # 记忆系统、生命周期钩子、MCP 客户端
│   ├── permission/ classifier/   # 权限沙箱与决策模型
│   ├── compaction/ interruption/ # 压缩增强（指令 / 校验重试）与中止提醒
│   ├── file-history/ auto-title.ts # 每轮文件快照与自动会话标题
│   ├── context-usage.ts          # 上下文用量 / 阈值分析
│   ├── browser/                  # 内置浏览器 + pi-browser MCP 服务
│   ├── statistics/ logs/ git-ai/ # 用量统计（worker）、日志、改动溯源
│   ├── worktree/                 # 工作树配置 / 路径解析 / 受管注册表
│   ├── web-search/               # 内置免 Key 网络搜索（多源降级 + 缓存）
│   └── tools/                    # 注入给模型的自定义工具（plan/ask/mcp/read_img/web_search）
├── preload.ts                    # contextBridge 暴露 window.pi.*
├── src/                          # 渲染进程（React）
│   ├── App.tsx                   # 布局 + 全局浮层 + 标题栏按钮
│   ├── components/
│   │   ├── chat/                 # 对话流、输入框、队列、工具卡片、各交互面板
│   │   ├── session/              # 会话侧栏、会话树、搜索、属性弹窗
│   │   ├── workspace/ code/      # 右侧工作区、Monaco、文件树、diff
│   │   ├── terminal/             # xterm 终端面板
│   │   ├── settings/             # 设置页 13 个 tab（分组导航 + 设置搜索）
│   │   ├── subagents/ background-tasks/ goal/ plan/
│   │   └── common/               # Icon / Dropdown / Toast / Markdown / 弹窗等
│   ├── hooks/                    # SDK 事件分发、会话加载、mention、Monaco、全局快捷键
│   ├── lib/                      # Monaco 主题与选项、模型预设、会话中断门、快捷键核心
│   ├── store/pi-store.ts         # 单一 Zustand store
│   ├── theme/                    # 10 套主题族 + 终端配色
│   ├── i18n/zh.ts                # 全部中文文案
│   └── types/pi.d.ts             # window.pi 类型声明
├── resources/                    # 随包发布的只读资源（skills / agents / terminal-themes / docs）
├── tests/                        # Vitest 测试（按领域分目录）
├── docs/                         # 设计文档（架构、Goal、记忆）
└── AGENTS.md                     # AI 助手在本仓库工作的上下文与约定
```

## 架构

三进程结构，IPC 是唯一的跨进程通信方式：

```
Electron 主进程 (electron/)
   ├── PiBridge 进程内创建 pi SDK 的 AgentSession / ModelRuntime
   └── ipcMain.handle("pi:*") 注册各功能 handler
        ↓ contextBridge（preload.ts）
预加载脚本
   └── 暴露 window.pi.* API
        ↓
渲染进程 (src/)
   └── React 应用，经 window.pi.* 调用，绝不直接 require electron
```

几个关键设计：

- **会话身份**：`sessionId + sessionRevision` 标识当前会话实例，A→B→A 也会产生新版本；异步结果写回前用 `captureSessionGuard` 校验，避免旧请求污染新会话
- **完整历史**：`agent_end` 事件只带本轮新增消息，UI 增量合并；重载完整历史走消息快照分页（`getMessageSnapshot` → `getMessages` → `releaseMessageSnapshot`），统一由 `src/hooks/loadSession.ts` 的 `transitionSession()` 管理
- **替换操作串行化**：会话切换 / 新建 / 分叉在主进程经 `runSessionOperation()` 串行执行，重建 runtime 前等待旧实例 abort 与 SDK 释放
- **新增 IPC 三处同步**：`electron/ipc/*.ts` handler + `preload.ts` 暴露 + `src/types/pi.d.ts` 类型

### 数据目录

所有配置与数据都在 `~/.pi-desktop/`（与 pi CLI 完全隔离）：

| 文件 / 目录                              | 用途                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `ui-config.json`                         | UI 偏好（字号、面板宽度、主题、Monaco、终端、通知、浏览器开关等）       |
| `settings.json`                          | SDK 配置（上下文压缩等）                                                |
| `models.json` / `auth.json`              | 自定义供应商配置 / 内置供应商凭证                                       |
| `classifiers.json`                       | 决策模型端点配置                                                        |
| `mcp.json` / `mcp-cache.json`            | MCP 服务器配置与缓存                                                    |
| `hooks.json` / `hook-trust.json`         | 用户级生命周期钩子 / 项目级钩子的信任记录                               |
| `composer-state.json`                    | 各会话输入框草稿与输入历史缓存（上限管理、带过期清理）                  |
| `file-history/`                          | 每轮 write/edit 前的文件快照与索引（用于「还原本轮」，单文件 5MB 上限） |
| `permission-rules.json`                  | 持久化权限规则（allow / deny 前缀与工具规则）                           |
| `git-ai.json`                            | git-ai 改动溯源（启用 / 路径 / 上报范围）                               |
| `worktree.json` / `worktrees.json`       | 工作树配置（根目录 / 创建前 fetch / 删除前确认）/ 受管工作树注册表      |
| `memory/`                                | 长期记忆 Markdown 与项目记忆                                            |
| `logs/`                                  | 分通道 JSONL 日志                                                       |
| `sessions/`                              | 会话持久化（JSONL）                                                     |
| `skills/` `prompts/` `themes/` `agents/` | 用户级技能、Prompt 模板、主题、子 agent 定义                            |
| `models-store.json` / `trust.json`       | SDK 模型清单缓存 / 项目信任状态                                         |
| `AGENTS.md`                              | 全局自定义指令                                                          |

项目级配置放在项目内：`<cwd>/.mcp.json`、`<cwd>/.pi-desktop/{skills,agents,hooks.json}`。

### 随包资源

源码在 `resources/`，打包时经 `extraResources` 复制到 `process.resourcesPath/`：

| 资源               | 内容                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------ |
| `skills/`          | 内置技能（`skill-creator`，含技能格式参考与校验脚本）                                |
| `agents/`          | 内置子 agent 定义（generalist / reviewer / scout / worker）                          |
| `terminal-themes/` | 20 套终端配色                                                                        |
| `docs/`            | `pi-desktop-system-prompt.md`（注入系统提示词）、`pi-desktop.md`（给模型的完整说明） |

## 开发

编码约定、模块地图与踩坑清单见 [AGENTS.md](./AGENTS.md)，要点：

- TypeScript 严格模式，禁用 `any`（对接 SDK 动态结构除外）；改动后跑 `npx tsc -b`
- 样式用 Tailwind `od-*` 色板，字号一律用 rem 阶梯（全局字号可调）
- 图标一律用 FontAwesome（`src/components/Icon.tsx` + `icons.ts` 注册），**禁止 emoji**
- 用户可见文案集中在 `src/i18n/zh.ts`
- 新增 IPC 三处同步；新增 UI 偏好字段需在 store / 类型 / 校验 / 默认值 / 设置页多处同步

### 测试

```bash
npm test                      # 全量（Vitest，node 环境）
npx vitest run tests/git-ai   # 只跑某个领域
npm run test:coverage         # 覆盖率
```

测试位于 `tests/`，按领域分目录：会话与生命周期、记忆流水线、子 agent、权限与决策模型、Goal / Plan 状态机、后台任务、浏览器、日志、统计、MCP 配置、git-ai、模型预设、聊天渲染辅助与纯工具函数等。

## 相关文档

- [AGENTS.md](./AGENTS.md) —— 本仓库的编码约定、模块地图与重要注意事项
- `docs/ARCH-PLAN.md` —— 整体架构设计（进程模型、技术选型、安全模型）
- `docs/GOAL-DESIGN.md` —— Goal 模式设计（预算、自动续跑、状态机）
- `docs/MEMORY-PLAN.md` —— 记忆系统 v1 设计（提取与合并流水线、注入策略）
- `docs/MEMORY-REDESIGN.md` —— 记忆系统重设计（索引化检索、自动沉淀、会话检索、三档注入）
- `resources/docs/pi-desktop.md` —— 面向模型的宿主环境说明（按需 read）

## 平台支持与已知限制

- **macOS** 为主目标平台（`hiddenInset` 标题栏 + vibrancy），Windows / Linux 可用但打磨程度较低
- macOS 安装包未签名、未公证；Windows 未签名；暂无自动更新
- 内置浏览器、DevTools 捕获（CDP 与任意 JS 执行）、日志默认关闭，需在设置页显式开启
- `electron/sandbox-extension.ts` 为占位实现，沙箱扩展尚未启用
- 界面仅中文（`src/i18n/zh.ts` 单语言表）

### 多会话并发（后台运行）的取舍

会话可以同时后台运行（默认最多 3 个在跑，超出的排队，侧栏用「运行中 / 有新内容 / 等待审批」徽标提示）。以下是已知边界：

- **MCP 服务器只服务当前前台项目**：后台会话若属于另一个项目，在其中调用 MCP 工具会失败（MCP 客户端集合只有一份，切前台时会重指到前台项目）。终端、内置浏览器、统计、日志等非会话级能力则是全进程共享。
- **同一项目的多个会话之间没有文件锁**：两个会话可以同时改同一个文件或同时跑 git 命令，结果是「后写覆盖」，桌面端不做拦截也不做提示，请自行避免。
- **记忆整理是串行 + 乐观版本校验**：多个会话同时触发记忆提取/合并时，后一个会以「记忆版本冲突」干净放弃（不会写坏文件），稍后重试即可。另外，记忆与状态文件在配置目录里是全局单份且没有跨进程锁——**同时开两个 Pi Desktop 实例会互相覆盖**。
- **Goal 模式的续跑不受「同时 3 个」限制**：带目标的会话会自主推进到完成或受阻，可能与其他会话并行运行。
- **后台会话的流式文字不会实时推到界面**：切回该会话时，正在生成的那段文字会在下一个增量（约 30ms）补齐。
- **导出没有加载过的旧会话**：不会切换会话、也不会中止当前轮，但导出页不含「系统提示词 / 工具」附录段（SDK 从文件导出时拿不到这两项）。

## License

本项目以 [MIT 协议](LICENSE) 开源，Copyright (c) 2026 lollipopnougat。

### 第三方署名

- [pi agent SDK](https://github.com/earendil-works/pi-coding-agent)（`@earendil-works/pi-coding-agent` / `@earendil-works/pi-ai` / `@earendil-works/pi-agent-core`）：MIT
- [FontAwesome Free](https://fontawesome.com)（`free-solid-svg-icons` / `free-regular-svg-icons`）：图标为 CC BY 4.0、字体为 SIL OFL 1.1、代码为 MIT。本项目界面图标均来自 FontAwesome Free，版权归 Font Awesome 所有
- 其余依赖（Electron、React、Monaco Editor、xterm.js、node-pty、Tailwind CSS、highlight.js、marked、Zustand 等）为 MIT / Apache-2.0 / BSD / ISC 等宽松许可，完整依赖与许可清单见 `package-lock.json`
- **打包版安装目录随附完整清单**：`resources/THIRD-PARTY-NOTICES.txt`（Windows NSIS/便携版为安装目录的 `resources` 子目录，macOS 为 `Pi Desktop.app/Contents/Resources`）收录了全部依赖的许可原文，由 `npm run notices` 在构建期生成（`electron:build` 前自动执行，不入版本库）；应用内可从菜单「开源许可」直接查看（macOS 在 App 菜单、关于面板，Windows/Linux 在「帮助」菜单、关于对话框）
