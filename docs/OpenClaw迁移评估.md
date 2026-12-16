# 小番茄work 迁移到 OpenClaw：现状、Windows 运行方式和插件取舍

2026-12-15。依据：

- OpenClaw `2026.12.12`（npm `latest`，12-15 发布）随包的官方文档（`docs/` 目录，约 400 页），以及在容器里实际安装、运行这一版的结果。
- 《小番茄work 改动与插件源码 0.2.2.121》包：`docs/plugins.json` 插件台账、各插件 README 与源码、`artifacts/dsh-a3-src` 宿主改动清单。

文中“实测”指本次在 Linux 容器里跑过的；“文档”指 OpenClaw 官方文档写的，还没在 Windows 上验证。**本次没有任何 Windows 实机验证，也没有连真实公司模型。**

---

## 0. 结论

1. **能做纯 Windows、不靠 WSL 的版本。** OpenClaw 的核心（Gateway）是 Node.js 程序，要求 Node `>=24.16 <25` 或 `>=26.1`。它所有原生依赖都带 `win32-x64` 预编译包，Windows 上的命令执行用 PowerShell 7，没有时退回 5.1。Docker、WSL 都只是可选项。
2. **推荐做法：沿用 DSH 版的思路，自己的 Electron 壳内嵌一个 OpenClaw Gateway 子进程。** 界面用 Gateway 自带的 Control UI（有简体中文），我们的功能做成 OpenClaw 插件。官方文档《Embedding OpenClaw》写的就是这种结构。官方的 Windows Hub、Tauri 桌面版都不适合直接拿来当产品，原因见第 2 节。
3. **API Key + OpenAI 格式接公司模型已实测可行。** 测了 Bearer 鉴权、`/v1/models` 发现模型、DeepSeek 式 `reasoning_content` 的流式读取和回放、真实工具调用往返，还有 Key 从环境变量读、不写进配置文件。配置见 [config/openclaw.company.example.json5](../config/openclaw.company.example.json5)。
4. **插件：** `.121` 默认带的 34 个插件里：
   - 12 个 OpenClaw 已经内置，**不用移植**；
   - 3 个是修 DSH 自身问题的，**不再需要**；
   - 6 个**先用内置**，用公司模型实测后再决定补不补；
   - 7 个 OpenClaw 没有、**必须移植**：公司服务（登录、OCR、技能广场）、Office 读写与原件保护、工具调用泄漏检测、品牌。
   - 6 个界面/业务插件放到第二阶段。
   - 宿主和桌面壳的改动另列。
   见第 5 节。
5. **最大风险是资源占用和更新速度。**
   - 实测 Gateway 空闲时占约 **1.6 GB 内存**，启动约 **11 秒**才能打开界面。
   - OpenClaw 几乎每天发版，插件 API 官方标为 experimental。
   - 建议锁定 `extended-stable` 线，由我们的安装包统一升级，见第 8 节。
6. **只用 runtime、不用 Gateway 做不到“两全”。** OpenClaw 的插件、会话、压缩、Tool Search 都长在 Gateway 这个宿主进程里。不起 Gateway 有两条路：
   - 每轮起一次命令行：功能全，但每轮约 10 秒、1 GB，没有流式输出；
   - 只拿它的 agent 核心当库：1 秒、240 MB，但工具、压缩、会话、插件机制都得自己写，和 DSH 现在用的 pi-ai 是同一层。

   见第 10 节。

---

## 1. OpenClaw 现在发展到什么程度

**定位。** 一个常驻后台的个人 AI 助手网关。一个 Gateway 进程管模型、会话、工具、插件、记忆、定时任务。前面可以接浏览器控制台、桌面/手机 App、命令行，也可以接企业微信、飞书、Slack、Telegram 等几十个聊天渠道。基金会维护，MIT 许可。

**版本节奏。**

- 版本号按日期，如 `2026.12.12`，几乎每天都有 beta 或正式版。
- 当前 `latest` 是 `2026.12.12`。
- `extended-stable` 是 `2026.11.33`：落后约一个月的受支持版本线，只能手动装，从不自动升级。

**和我们相关的内置能力**（都是文档写明、默认开启或一项配置可开的）：

| 领域 | OpenClaw 内置 | 对应小番茄work 的什么 |
| --- | --- | --- |
| 工具按需加载 | **Tool Search**，默认开：只直接给常用工具，其余用 `tool_search`/`tool_describe`/`dispatch_action` 按需取。实测首个请求只带 16 个工具 | xiaofanqie-tool-discovery |
| 代码方式调工具 | **Code Mode**：模型写一段 JS 去调隐藏的工具目录 | dsh-ops 的 PTC |
| 上下文压缩 | 达到窗口 85% 前自动压缩。生成结构化检查点（目标/待办/决定/约束/原样标识符……）；用户原话逐字保留；被网关拒“太长”时压缩一次重试一次。另有工具结果裁剪（pruning）、`sessions_search` 找回旧细节，以及可替换的 context engine 插槽 | billion-context |
| 上下文查看 | `/context`、`/context detail`、`/context map`，控制台有上下文浮层 | dsh-context |
| 循环保护 | 同一工具同样参数：第 3 次提醒，第 20 次停 | dsh-agent-loop-guard（部分） |
| 做完再停 | `goal`：给会话设目标，没完成就继续；`progress_card` 任务清单 | dsh-loop-continue、tool-todo 宿主改动（部分） |
| 问用户 | `ask_user`：1–3 个结构化问题，控制台里可点选 | GenUI（部分） |
| 记忆 | `MEMORY.md`/`USER.md`/每日笔记，记忆搜索，后台“做梦”整理，active memory | dsh-memory-evolve |
| 学技能 | **Skill Workshop**：做完复杂任务自动存成技能，可撤销，30 天不用自动归档，`/learn` | xfq-memory-distill |
| 技能 | `SKILL.md` 技能目录，ClawHub 公共市场，可从 git/本地目录安装 | 技能广场（格式相同） |
| MCP | 原生 MCP 客户端 | mcp-server-excel 直接配上 |
| 权限 | exec 审批、权限模式、工具 allow/deny、`before_tool_call` 可拦截或要求审批 | dsh-permgate（部分） |
| 看图、读 PDF | `view_image`；`imageModel` 让文本模型遇到图片时交给视觉模型；`pdf` 工具；document-extract 插件 | xiaofanqie-modlens（部分） |
| 重试 | 统一的模型请求重试策略 | dsh-llm-retry-settings |
| 通知 | 控制台浏览器通知：“Agent finished”（父会话等子会话时不算完成）、agent 提问、需要审批、定时任务失败 | dsh-session-notification |
| 界面 | Control UI：有 `zh-CN`，有文件面板、侧聊（`/btw`）、会话列表、设置、插件管理 | codex-ui、better-sidebar（大部分） |
| 插件界面 | 插件可加页面、侧栏入口、会话面板、输入框按钮、对话内嵌视图、仪表盘小部件，或整块替换输入框/会话列表/对话区 | 所有带界面的 DSH 插件都有落点 |

OpenClaw 没有的，需要我们自己带：

- Word/Excel/PPT 的读写编辑；
- 公司账号、OCR、SOA、技能广场；
- 复读后的自动重试（检测是内置的）；
- 思考翻译；
- 提示词优化。

---

## 2. Windows 版的运行逻辑

### 2.1 核心：一个 Gateway，多个客户端

OpenClaw 不管在哪个系统上，结构都一样：

```text
                ┌──────────────────────── Gateway（Node.js 常驻进程）────────────────────────┐
                │  配置 openclaw.json · 会话与记录（SQLite）· agent 循环 · 模型调用 · 工具执行   │
                │  插件（工具/钩子/界面）· 技能 · 记忆 · 定时任务 · 聊天渠道                      │
                │  监听 127.0.0.1:18789：HTTP 提供 Control UI，WebSocket 提供 RPC              │
                └──────────────▲───────────────────▲──────────────────────▲──────────────────┘
                               │ WebSocket + 设备配对/令牌                  │
        ┌──────────────────────┴───┐   ┌───────────┴──────────┐   ┌──────┴────────────────┐
        │ 客户端：浏览器 Control UI │   │ 客户端：Windows Hub、 │   │ 节点：把本机能力（截屏、│
        │ （就是主界面）            │   │ 桌面 App、CLI、手机   │   │ 摄像头、通知、system.run）│
        └──────────────────────────┘   └──────────────────────┘   │ 注册给 Gateway 用       │
                                                                   └───────────────────────┘
```

**看到的 App 不是 agent 本身**，只是连 Gateway 的遥控器。真正跑模型和工具的是 Gateway。客户端要先配对：Gateway 用令牌或密码认证，再给每个设备发长期凭据。本机 `127.0.0.1` 连上并通过令牌认证后，配对自动批准。

### 2.2 Windows 上的四种装法

| 装法 | 是什么 | Gateway 在哪跑 | 问题 |
| --- | --- | --- | --- |
| **Windows Hub**（官方推荐，安装后叫 OpenClaw Companion） | WinUI 托盘程序，独立仓库 `openclaw/openclaw-windows-node`、独立发版。含托盘、聊天窗、Command Center 诊断、节点模式、本地 MCP 服务 | 安装向导三选一：① **原生**：用 WinGet 从 **Microsoft Store** 装 Gateway 包，放在隔离会话里跑（依赖 Windows 的隔离能力，有的机器没有，Windows Server 不支持）；② **WSL**：自建一个叫 `OpenClawGateway` 的 WSL 发行版；③ 连现有或远程 Gateway | 公司电脑常禁 Store/WinGet；退路是 WSL；品牌改不了，要改就得 fork C# 程序 |
| **Tauri 桌面版**（备选） | 跨平台壳，用 WebView2 显示 Control UI | 用 App 自带的 Bun 跑；本地模式要求官方发布的已签名 Windows Bun 运行时 | 我们改了就没有官方签名运行时；技术栈换成 Rust/Tauri |
| **原生 CLI** | `iwr https://openclaw.ai/install.ps1 \| iex` → npm 全局安装；`openclaw gateway install` | 计划任务（S4U 身份，开机即跑，不存密码）启动 `gateway.cmd` | 这是给技术用户的；S4U 拿不到 Windows 网络凭据，公司代理认证可能出问题 |
| **WSL2** | 在 Ubuntu 里按 Linux 装 | WSL 里 | 这次目标就是不依赖 WSL；杏仁Claw 现在就是这种（`\\wsl.localhost\Ubuntu\home\xinclaw\.openclaw`） |

所以“Windows 版”实际上是：一个 Windows 托盘客户端，再加三种可选的 Gateway 来源。容易看不明白的地方在于：Hub 自己不跑 agent，它的安装向导替你装了一个 Gateway，再连上去。

### 2.3 为什么不直接用其中一种

- 要做的是带“小番茄work”品牌、带公司登录、装完就能用的桌面产品。上面四种都是给 OpenClaw 自己的用户装 OpenClaw 用的。
- Hub 的原生路线依赖 Microsoft Store 和特定 Windows 能力。没有时的退路就是 WSL，正好被排除。
- 官方另有一份文档《Embedding OpenClaw》，专门讲怎样从 Electron 等宿主程序把 Gateway 当子进程管起来。走这条路，和现在小番茄work 用 Electron 壳管 DSH 的方式一致。

---

## 3. 推荐方案：自己的 Electron 壳 + 内嵌 Gateway

```text
小番茄work.exe（Electron，沿用/改写现有 DSH 壳）
├─ 主进程
│   ├─ 首次启动：输入公司模型地址 + API Key → 测试 /v1/models → 写配置
│   ├─ API Key、Gateway 令牌用 safeStorage（DPAPI）加密存
│   ├─ 启动并看护 Gateway 子进程：resources\node\node.exe resources\openclaw\node_modules\openclaw\openclaw.mjs gateway
│   ├─ 出错/内存不足/诊断报告（移植 DSH 壳的 fatal-recovery、crash-report、memory-report、process-exit）
│   └─ 托盘、单实例、xiaofanqie-work:// 协议、Windows 通知
└─ 主窗口 BrowserWindow → http://127.0.0.1:<端口>/（Control UI，zh-CN）
        用 `openclaw dashboard --json --browser-only` 取一次性配对链接打开，之后窗口有自己的长期设备凭据

Gateway（Node 24，原生 Windows，无 WSL、无 Docker）
├─ OPENCLAW_STATE_DIR = %APPDATA%\XiaofanqieWork\openclaw（与机器上其他 OpenClaw 隔离）
├─ 工作区 = 文档\xiaofanqie-work
├─ 模型提供方 company（OpenAI 格式）
├─ 我们的插件：公司 provider、Office、OCR、技能广场……
├─ 技能、MCP（Excel MCP Server 原样配上）
└─ 命令执行：PowerShell 7 → 5.1
```

### 3.1 子进程启动要点（文档）

- 必须用真正的 `node.exe`，不能用 Electron 的 `process.execPath`。否则会弹 “Unable to find Electron app”。
- 必须正常 `npm install` 出 `node_modules`，不能只拷 `dist`，也不能打成单文件。Windows 上官方的单文件（standalone）构建不支持。
- 环境变量：

  | 变量 | 作用 |
  | --- | --- |
  | `OPENCLAW_DISABLE_BONJOUR=1` | 不在局域网广播 |
  | `OPENCLAW_NO_RESPAWN=1` | 重启不交给分离的进程，PID 一直由壳掌握 |
  | `OPENCLAW_EXEC_SHELL_SNAPSHOT=0` | 不抓登录 shell 快照 |
  | `OPENCLAW_SKIP_CHANNELS=1` | 不接聊天渠道时设置 |
  | `OPENCLAW_NO_AUTO_UPDATE=1` | 不自己查新版本，不发遥测 |
  | `XFQ_LLM_API_KEY`、`XFQ_GATEWAY_TOKEN` | 由壳从 DPAPI 解出后传入 |

- 判断就绪：不看日志文字，等 WebSocket 的 `connect.challenge` → `connect` → `hello-ok`。
- 配置错误：退出码 `78` → 运行 `openclaw doctor --fix --yes --non-interactive` → 重试一次，还是 78 就报给用户。
- 关闭前，Gateway 会广播带 `restartExpectedMs` 的 `shutdown` 事件，以此区分是重启还是退出。
- 只通过 RPC 读写数据（`sessions.list`、`chat.history`、`config.get/patch`、`models.authStatus` 等），不要直接读 `~/.openclaw` 下的文件和 SQLite。

### 3.2 从 DSH 版能带过来的

- **壳代码。** 来自 `artifacts/dsh-a3-src/apps/desktop/src/`：
  - 拿来就能用：`fatal-recovery.ts`、`crash-report.ts`、`memory-report.ts`、`process-exit.ts`，共约 740 行。
  - 改造后能用：`product.ts`（产品名、应用 ID `cn.xiaofanqie.work`、协议）、`installer/` 配置、小杏仁登录窗口（`xiaoxingren-*.ts`、`renderer/xiaoxingren.*`）。
  - 登录窗口等到第二阶段接公司账号时再用。
- **打包经验。** 离线安装包、新装/覆盖安装、回退、启动性能检查、按版本记录的发布流程（`docs/发布与交付.md`、`docs/上游升级维护.md`）都适用。

### 3.3 不建议的做法

**不要改 Control UI 源码。** DSH 版对宿主和界面改了 203 个文件，每次跟官方升级都要重新合并。

OpenClaw 的界面定制要尽量走插件：

- 页面、面板、输入框按钮；
- `registerReplacement` 整块替换 workspace、会话列表、输入框、对话区。

代价是：界面里有些地方仍会出现 “OpenClaw” 字样，比如设置页和标题 `OpenClaw Control`。窗口标题、图标、托盘由 Electron 壳负责。要不要接受这一点，需要产品上定。

---

## 4. 登录：API Key + OpenAI 格式

### 4.1 配置（已实测）

见 [config/openclaw.company.example.json5](../config/openclaw.company.example.json5)：

- 提供方 `company`，`api: "openai-completions"`；
- `apiKey: "${XFQ_LLM_API_KEY}"`；
- 模型 `ext-thinking`，`reasoning: true` 且 `compat.thinkingFormat: "deepseek"`。

这个文件用 `openclaw config validate` 校验通过、无警告，也用它跑通过一轮带工具调用的对话（第 7 节）。

### 4.2 首次启动流程（壳实现）

1. 窗口让用户填 API Key，地址默认公司网关、可改。
2. 壳用这个 Key 请求 `GET {baseUrl}/models`，成功了才往下走。
3. 写配置，二选一：
   - 用 OpenClaw 自己的命令：`openclaw onboard --non-interactive --accept-risk --skip-health --auth-choice custom-api-key --custom-base-url <地址> --custom-compatibility openai`。实测它会自动调 `/v1/models`，把列出的模型全写进配置。但生成的提供方 ID 是 `custom-<主机>-<端口>`，`reasoning` 默认 `false`。
   - 或直接写上面那份模板，再 `config patch` 补上模型列表。**建议用模板**：提供方 ID 稳定，推理格式也是对的。
4. 设置 `agents.defaults.workspace`。实测工具的相对路径按 agent 工作区解析，不按启动目录。不设的话，文件会落到状态目录里的 `workspace`。
5. Key 加密存在壳里，每次启动 Gateway 时放进环境变量。实测缺这个变量时，OpenClaw 明确报 `No API key found for provider`，不会无凭据发请求。

### 4.3 要和公司网关确认的兼容点（实测看到的请求形状）

- 用的是 `max_completion_tokens`，不是 `max_tokens`。网关不认就设 `compat.maxTokensField: "max_tokens"`。
- 会带 `stream_options`。网关流式返回 usage 时设 `supportsUsageInStreaming: true`，压缩才按真实 token 算。
- 模型 `reasoning: true` 时默认会发 `reasoning_effort`。模板里已设 `supportsReasoningEffort: false` 关掉，网关支持再打开。
- 视觉模型（小番茄work 里是 `vllm-*` 开头的）要在模型行写 `input: ["text","image"]`，并把 `agents.defaults.imageModel` 指向它。
- onboarding 探测 `/v1/models` 时，有一次请求没带 Key（实测 3 次里 1 次），网关会记一条 401。

### 4.4 以后加其他登录方式时放哪

| 要接的 | 放在哪 |
| --- | --- |
| 小杏仁账号、软锁、读取杏仁连接 | 写一个“公司 provider 插件”，用 `prepareRuntimeAuthV2`（先拿账号换 Key 和地址，再发请求）。这正是文档里“换令牌”那种用法 |
| SOA Token 给技能用的命令 | `resolve_exec_env` 钩子：给每次 `exec` 加 `BDO_SOA_TOKEN`。比 DSH 版包装 `ctx.shellEnv.collect()` 干净 |
| 在工具结果和记录里隐藏 Token | `tool_result_persist` + `before_message_write` 同步钩子 |

---

## 5. 插件逐个判断

范围：`docs/plugins.json` 里 `assembly.included = true` 的插件（`.121` 默认带的），加上宿主与桌面壳的改动。没默认带的（评估未接入、已卸载）不列。

### 5.1 不用移植：OpenClaw 已内置

| 插件 | 原来做什么 | OpenClaw 里用什么 |
| --- | --- | --- |
| xiaofanqie-tool-discovery | 工具按需加载，说明总量上限 | Tool Search（默认开）；实测首个请求 16 个工具、工具说明约 2 万字符，去掉 GitHub 两个后 14 个 |
| dsh-ops | 文件/文档工具、PTC、按需加载、OPS Bash | read/write/edit/apply_patch/exec + Code Mode + Tool Search；Windows 上 exec 用 PowerShell |
| dsh-context | 上下文面板、`/context` | 内置 `/context`（含 detail、map）和控制台上下文浮层 |
| @dingyi222666/dsh-session-notification | 任务完成弹窗 | 控制台浏览器通知；在 Electron 里就是 Windows 通知 |
| dsh-llm-retry-settings | 模型错误重试 | 内置重试策略。复读后和工具调用泄漏后的自动重试放进公司 provider 插件，见 5.3、5.4 |
| xfq-memory-distill | 把会话蒸馏成技能建议 | Skill Workshop（自动学、`/learn`、可撤销） |
| dsh-memory-evolve | 长期记忆、记忆 Tab、学到的技能 | memory-core（MEMORY.md/USER.md/日记、搜索、做梦）+ Skill Workshop。DSH 版的“日报”等个别功能需要的话再单独做 |
| @michengai/dsh-codex-ui | 侧栏、主题皮肤 | Control UI 自己的界面 |
| dsh-better-sidebar | 右侧栏文件、编辑、Git、侧聊 | Control UI 有文件面板、侧聊（`/btw`）、终端和浏览器面板 |
| dsh-restart-task | 中断后的“继续”按钮 | 控制台失败行有重试；Gateway 有重启恢复。行为差异待实测 |
| mcp-server-excel | Excel MCP 服务 | 原生 MCP 客户端，Windows 程序原样配进去（静默副本适配器见 5.3 的 Office） |
| @jiaoqsh/dsh-document | 读 Word/PPT/Excel/PDF 转 Markdown | document-extract 插件 + `pdf` 工具。读 docx/xlsx 不够用时，这个 MIT 包可改成 OpenClaw 工具插件（无 DSH 依赖的部分可直接复用） |

### 5.2 不再需要：修的是 DSH 自身的问题

| 插件或改动 | 原因 |
| --- | --- |
| xiaofanqie-workspace-migration | 迁移 DSH 旧会话的工作目录；新产品没有旧会话 |
| dsh-sandbox-temp-guard | DSH 会话临时目录丢失的修补 |
| dsh-tool-failure-circuit-breaker | 认 OPS 批量操作的失败；OPS 不用了。Office 批量操作“不原样重放”的规则并进 Office 插件 |
| 进行中的 billion-context xfq.6、loop-continue xfq.11 | 都是 DSH 压缩代理与续答之间的配合问题 |
| 宿主 `ptc-runtime`、`app-boot`、`hmr`、`settings`、`workspace-controller` 等改动 | DSH 内部问题 |
| 宿主界面 `packages/client/*` 改动 | 换成 OpenClaw 界面后不适用。启动动画和品牌由 Electron 壳做 |

### 5.3 必须移植：OpenClaw 没有

| 插件 | 做什么 | 在 OpenClaw 里怎么做 | 量 |
| --- | --- | --- | --- |
| **公司 provider 插件**（新建，合并下面两项） | 公司模型的发现、能力、登录 | `api.registerProvider`：`/v1/models` 发现，`prepareRuntimeAuthV2` 换凭据，`wrapStreamFn` 包住流式输出 | 中 |
| ├ xiaofanqie-dsml-guard（626 行） | 模型把工具调用写进正文时重试 | 检测函数原样复用；放在 `wrapStreamFn`（结束时判定）或 `before_agent_finalize`（返回 `revise`）。官方文档建议先修服务端聊天模板，公司网关能修最好；DSH 版历史上触发过 152 次，说明公司模型确实会这样 | 小 |
| └ dsh-xiaoxingren-login 的模型部分 | 账号换模型连接、模型能力表 | `model-policy.mjs`、`wire.mjs` 的逻辑搬进 provider；第一阶段只用 API Key，可不做 | 小 |
| **@copylee/dsh-office**（约 3 万行，含 C# helper） | Word/Excel/PPT 读写，每次修改另存编号副本，修订核验，轮末关后台文档 | `api.registerTool` 注册工具；C# helper 和 COM 部分不变；“轮末关闭”用 `agent_end` 钩子 | 大 |
| **@mrweicodes/dsh-permgate 的 Office 原件保护** | 拦住对 Office 原件的写入，只允许改准备好的副本 | `before_tool_call`（可改参数、拦截、要求审批）。权限网关的其余部分由 OpenClaw exec 审批/权限模式代替 | 中 |
| Excel MCP 静默副本适配器 | 默认编辑新副本 | 跟 Office 插件一起，用 `before_tool_call` 改写 MCP 调用参数 | 小 |
| **xiaofanqie-ocr**（316 行，不依赖 DSH） | 企业 OCR 识别 PDF 和图片 | 工具插件 + 技能，几乎直接搬 | 小 |
| **xiaofanqie-claw-skills**（564 行） | 杏仁Claw SkillHub 技能广场 | 功能插件：`registerPage` + `registerNavigation` 做广场页，下载校验后装进技能目录。SkillHub 的技能本来就是为 OpenClaw（杏仁Claw）写的 `SKILL.md`，装进来不用转换 | 中 |
| **SOA Token**（登录插件 `soa-environment.mjs`） | 给命令注入 `BDO_SOA_TOKEN` 并隐藏 | `resolve_exec_env` + `tool_result_persist`/`before_message_write` | 小 |
| 品牌（xiaofanqie-brand、壳） | 名称、图标、空白会话品牌 | Electron 壳 + 插件 `registerReplacement`/`registerAccessory`；局限见 3.3 | 小 |

### 5.4 先用内置，实测公司模型后再定

| 插件 | OpenClaw 已有的 | 什么情况下要补 |
| --- | --- | --- |
| billion-context（上下文压缩） | 内置压缩、裁剪、`sessions_search`、context engine 插槽 | DSH 版的关键修复是：“被网关拒绝太长后，必须一次比一次短，直到收下”。OpenClaw 只压缩一次、重试一次，第二次被拒就报错。公司网关如果按与模型声明不同的上限拒请求，就需要写 context engine 插件，或者把 `contextWindow`/`contextTokens` 设准 |
| dsh-loop-continue（续答） | `goal`（没完成就继续）、`progress_card`、`before_agent_finalize` 钩子 | 公司模型常“只说不做”时，把判定逻辑搬到 `before_agent_finalize`，返回 `revise` 即再跑一轮。这个钩子正是为这件事设计的 |
| @goodandready/dsh-agent-loop-guard | 内置重复调用保护（同参数第 3 次提醒、第 20 次停） | 内置的只认“完全相同的参数”。DSH 版还管“换着范围反复读同一份文档”和“一个工具一直失败只停它自己”。需要时用 `before_tool_call`/`after_tool_call` 补 |
| dsh-repetition-guard（复读检测） | 内置的 agent 循环本来就检查正文和思考里的复读（12-16 在源码 `AssistantRepetitionGuard` 和文档里确认）：累计 1.6 万字符后开始查，只增长空白满 4096 字符也停；停下后把那一段换成 `[Repetitive output stopped]`，本轮报错 | 内置的**不自动重试**，要用户重新发。DSH 版会按重试设置再试最多两次。需要自动重试时，放进公司 provider 插件的 `wrapStreamFn` |
| dsh-rules（按文件激活的规则） | 工作区 `AGENTS.md` 每次会话加载 | 产品规则写进 `AGENTS.md` 模板就够。确实要“碰到某类文件才附加的规则”时，用 `before_prompt_build` 实现，约百行 |
| tool-todo 宿主改动（结束前核对清单） | `progress_card` + `goal` | 同续答 |
| @changfenhuang/dsh-genui（交互卡片） | `ask_user`（结构化提问）、插件 `registerInlineView`、沙盒小部件、MCP Apps | `ask_user` 不够时，把表格勾选、表单、图表卡片做成内嵌视图。见 5.5 |
| xiaofanqie-modlens（粘贴图片识别） | 图片附件直接给视觉模型；`imageModel` 让文本模型遇到图片时转给视觉模型；`view_image` | 配好公司视觉模型后大概率不需要 |
| pwsh-local 宿主改动（Start-Process 隐藏窗口） | exec 用 PowerShell | Windows 实测是否弹黑窗，弹就在插件或配置里处理 |
| tool-workspace-dependencies 宿主改动（离线 Python 首次解压） | 无 | 属于安装包：给数据分析、技能用的 Python 继续随包，按需解压 |

### 5.5 第二阶段：界面和业务插件

这些都需要做成 OpenClaw 功能插件（`openclaw/plugin-sdk/control-ui`），工作量大，建议核心可用后再做：

| 插件 | 做法 |
| --- | --- |
| @changfenhuang/dsh-genui | `registerInlineView`，表格、勾选、表单、图表卡片 |
| dsh-pptx-editor | `registerPanel` 会话面板 |
| @chengxianglibra/dsh-data-analysis（约 2.4 万行，45 个文件接宿主） | 工作量最大。可考虑拆成“技能 + exec 跑随包 Python”，界面部分用页面/面板 |
| dsh-think-translate、dsh-thinking-summary | 思考过程翻译与摘要。用 `registerReplacement("transcript")` 或内嵌视图。先看公司模型的思考是不是本来就是中文 |
| @y1x1n/dsh-prompt-optimizer | 输入框按钮 `registerAction` |

---

## 6. DSH 机制到 OpenClaw 机制对照（移植时查）

| DSH（cordis） | OpenClaw |
| --- | --- |
| cordis 插件 + `cordis.patch.yml` | `package.json` 的 `openclaw` 字段 + `openclaw.plugin.json` 清单 + `definePluginEntry({ register(api) {...} })`，`register` 必须同步 |
| 工具登记 | `api.registerTool({ name, parameters, execute })`，工具名写进清单 `contracts.tools` |
| `llm/stream` waterfall | provider 插件的 `wrapStreamFn` |
| 请求体改写 | `before_model_request`（可改写或拦下最终请求体） |
| agent 回合结束判定 | `before_agent_finalize`（`revise`/`finalize`） |
| 工具执行前拦截 | `before_tool_call`（改参数、拦截、要求审批；出错或超时默认拦下） |
| 工具结果观察 | `after_tool_call` |
| `ctx.shellEnv.collect()` | `resolve_exec_env` |
| 改写写入记录的工具结果 | `tool_result_persist`、`before_message_write`（同步） |
| 压缩代理（billion-context） | context engine 插槽：`api.registerContextEngine`，实现 `ingest/assemble/compact/afterTurn`；声明 `ownsCompaction` 后内置自动压缩关闭，`/compact` 和超长恢复都交给插件 |
| 注入提示词 | `before_prompt_build`（还可缩小本轮工具集） |
| 会话开始/结束、压缩前后 | `session_start`/`session_end`、`before_compaction`/`after_compaction`（只观察） |
| 工作台前端插件 | `openclaw.plugin.json.controlUi` + `host.ui.registerPage/Navigation/Action/Panel/Accessory/InlineView/Widget/Replacement` |
| 技能目录 `DSH_HOME/skills` | 工作区 `skills/` 或 `~/.openclaw/skills`（`--global`）；`openclaw skills install ./目录` |
| 内置 MCP 客户端 | 配置里的 `mcp.servers`（或控制台“设置 → MCP”、`openclaw mcp`），工具照样受工具策略管 |

钩子统一用 `api.on(名字, 处理函数, { priority, timeoutMs })` 注册。用 `api.registerHook` 注册 `before_tool_call` 这类带下划线的名字，只会打一条警告，处理函数永远不会被调用，移植时容易漏看。

---

## 7. 实测记录（2026-12-15）

环境：Linux 容器；Node 24.16.0（取自 npm 的 `node-linux-x64`）；`npm install openclaw@2026.12.12`；隔离的 `OPENCLAW_STATE_DIR`。模型端是一个本地假服务：[scripts/mock-openai.mjs](../scripts/mock-openai.mjs)。它要求 `Authorization: Bearer test-key`，`/v1/models` 返回 `ext-thinking`，流式先发 `reasoning_content` 再发正文；有 `read` 工具时，第一步调用它读 `probe.txt`。

| 检查 | 结果 |
| --- | --- |
| 安装 | `npm install` 用时 28 秒，338 个包，`node_modules` 730 MB（Linux；Windows 待测） |
| `openclaw onboard --non-interactive ... --auth-choice custom-api-key` | 通过。自动调 `/v1/models` 写入模型；提供方 ID 是 `custom-127-0-0-1-18555`，`reasoning: false`；Gateway 令牌自动生成；探测时 3 次请求里 1 次没带 Key |
| 一轮 agent 对话（`openclaw agent --local`） | 通过。2 次模型请求都带正确 Bearer；第一步模型调 `read probe.txt`，OpenClaw 执行后把结果送回；最终回答含文件内容 |
| DeepSeek 推理格式 | `thinkingFormat: "deepseek"` 下，第二次请求的 assistant 消息带回了 `reasoning_content` |
| 请求体 | 首个请求：system 约 1.86 万字符；16 个工具，说明约 2.0 万字符（Tool Search 生效）；带 `max_completion_tokens`、`stream_options`、`tool_choice` |
| `apiKey: "${XFQ_LLM_API_KEY}"` | 不设变量时报 `No API key found for provider`；设了就正常 |
| [config/openclaw.company.example.json5](../config/openclaw.company.example.json5) | `config validate --json` → `valid: true`，无警告；指向假服务跑通对话，提供方 `company`，14 个工具（GitHub 工具已去掉） |
| Gateway 按嵌入方式启动（四个 `OPENCLAW_*` 变量） | 约 11 秒后 `http://127.0.0.1:18789/` 返回 200，标题 `OpenClaw Control` |
| 内存 | 启动完成时 RSS 约 985 MB；再过约 20 秒，主进程 1.6 GB（10 个 worker 线程）+ 3 个子进程约 240 MB；没开会话 |

**没验证的：**

- 任何 Windows 行为：安装体积、内存、启动时间、PowerShell 执行、弹窗、长路径、杀毒软件。
- 真实公司模型：工具调用质量、上下文上限、网关对 `max_completion_tokens`/`stream_options` 的态度。
- Control UI 在 Electron 里的配对与显示。
- 插件 API 的实际开发。

---

## 8. 风险

| 风险 | 说明 | 建议 |
| --- | --- | --- |
| 更新太快、API 不稳 | 几乎每天发版；插件 API 和 Control UI 插件契约文档都写着 experimental，要求“锁定并测试宿主版本” | 锁 `extended-stable`（目前 2026.11.33），每月评估一次升级；沿用 DSH 版“上游升级维护”的做法；插件里写明 `compat.pluginApi` |
| 内存 | 实测空闲约 1.6 GB+。DSH 版已经在处理内存不足 | 第一件 Windows 实测就量内存；文档没写 worker 数量的调节项，必要时向上游提 |
| 启动时间 | 实测约 11 秒才出界面；DSH 版目标是 10 秒内能输入 | 壳先出窗口和启动动画，Gateway 就绪后再切；Windows 实测 |
| 安装体积 | Linux 上 `node_modules` 730 MB，再加 Node（约 30 MB 压缩）、随包 Python、Office helper | 与 DSH 版 .96 的 677 MB 同量级；用现有离线包流程 |
| 品牌 | Control UI 里会剩 “OpenClaw” 字样 | 接受或用 replacement 遮盖；不 fork 界面 |
| 公司网络 | 计划任务的 S4U 拿不到网络凭据；公司代理 | 我们用子进程，不用计划任务；需要代理时用 provider 的 `request.proxy`，证书用 `request.tls.ca` |
| 对外连接 | 默认会查新版本（telemetry.openclaw.ai）、ClawHub 等 | 模板已关 `update.checkOnStart`；上线前抓一遍出站连接，逐项关掉 |
| 上下文被拒 | 内置只“压缩一次、重试一次” | 见 5.4 billion-context |

---

## 9. 建议的下一步

1. **Windows 实机摸底，约 1–2 天。**
   - 装 Node 24.22.1+（24.16 会提示有 TLS 安全问题）和 `openclaw@extended-stable`；
   - 用模板配置连真实公司模型；
   - 量安装体积、内存、启动时间；
   - 跑几个 DSH 版回归里的真实任务，看工具调用、压缩、“只说不做”的情况。

   结果决定 5.4 里哪些要补。
2. **Electron 壳最小可用版：** 首次填 Key → 启动 Gateway → 窗口打开 Control UI → 托盘、单实例、出错恢复。
3. **公司 provider 插件：** 模型发现、工具调用泄漏重试；需要的话加上复读后自动重试。
4. **Office 读写、原件保护、Excel MCP。**
5. **OCR、SOA Token、技能广场。** 之后接小杏仁账号登录（等资料）。
6. **第二阶段：** GenUI 卡片、PPTX 编辑、数据分析、思考翻译、提示词优化。

需要产品上定的：

- **要不要接企业微信、飞书等聊天渠道？** 这是 OpenClaw 的强项（`channels/wecom.md`、`channels/feishu.md`），不要就设 `OPENCLAW_SKIP_CHANNELS=1`。
- **和杏仁Claw 是什么关系：替代它，还是并存？** 并存时两边状态目录已经分开，技能广场的技能两边都能用。
- **界面里留下的 “OpenClaw” 字样能不能接受。**

---

## 10. 只用 OpenClaw 的 runtime、不用 Gateway（12-16 补充）

### 10.1 先说清楚：runtime 和 Gateway 分不开

OpenClaw 里没有一个“runtime 产品”加一个“Gateway 产品”。Gateway 就是 runtime 的宿主进程。下面这些都只在宿主进程里有：

- 插件机制：`api.on` 钩子、`registerTool`、provider 插件、界面插件；
- 会话存储（SQLite）、配置文件；
- 压缩、Tool Search、Code Mode；
- 技能、记忆、MCP，以及内置工具（read/write/edit/exec/apply_patch……）。

可以单独拿出来的只有底下两层：

| 包 | 是什么 | 稳定性 |
| --- | --- | --- |
| `@openclaw/ai`（npm 单独发布，MIT） | 模型层：OpenAI 兼容、Anthropic、Google 等的请求与流式解析 | 有 README，承诺对外接口；`internal/*` 子路径不保证 |
| `openclaw/plugin-sdk/agent-core`（在 `openclaw` 包里） | agent 循环：`Agent` 类、`runAgentLoop`，流式事件、工具执行、`beforeToolCall`/`afterToolCall`、插话 `steer`、排队 `followUp`、中止 | **没有类型文件，插件 SDK 文档的子路径表里没有它**；源码里的 `@openclaw/agent-core` 没单独发 npm。随时可能变 |

DSH 现在用的就是 `@earendil-works/pi-ai`（登录插件测试里能看到）。OpenClaw 的这两层是同一血统，它把 pi 收进了自己的仓库。所以“只拿底层”等于给 DSH 换一个更新的底层，DSH 宿主做的那些事还得自己做。

### 10.2 三种做法（实测）

同一个假模型（`scripts/mock-openai.mjs`），同一个任务：读 `probe.txt` 并回答，一次工具调用、两次模型请求。Linux 容器，Node 24.24。

| 做法 | 怎么跑 | 实测 | 有的 | 没有的 |
| --- | --- | --- | --- | --- |
| **A. 每轮起一次命令行**（完整 runtime，无 Gateway 进程） | `openclaw agent --local --session-id <id> --json --message ...`；或 `openclaw agent exec --config ... --state-dir ... --json`（exec 没有会话参数，每次都是新会话） | 每轮 **9.8–10.8 秒**，进程树峰值 **1.0–1.07 GB**；同一 `--session-id` 第二轮带上了第一轮历史 | 和 Gateway 版一样的全部 runtime：工具、插件、技能、压缩、Tool Search、配置 | **没有流式输出**，只在结束时给一个 JSON；`--local` 一次性运行会跳过轮后工作（记忆整理等）；状态目录独占加锁，不能和 Gateway 同时用；没有提问、审批这类交互，`agent exec` 默认按无人值守放开执行权限 |
| **B. 当库用**（我们自己的 Node 进程里） | `new Agent({ initialState: { systemPrompt, model, tools }, streamFn: llm.streamSimple, getApiKey, beforeToolCall })`，`agent.subscribe(...)`，`agent.prompt(...)`；示例：[scripts/lib-agent-core-demo.mjs](../scripts/lib-agent-core-demo.mjs) | 载入 0.43 秒，**整轮 1.07 秒**，**RSS 237 MB**；思考和正文逐字流出，工具经过 `beforeToolCall`，DeepSeek `reasoning_content` 正确回放 | 循环、流式事件、工具执行框架、工具前后钩子、插话/排队/中止；内置复读截停和同参数重复调用保护（看源码默认开着，没专门触发测过） | **工具全部自己写**（实测请求里只有我们给的 1 个）；**系统提示词全部自己写**（实测 13 个字符，完整 runtime 约 1.86 万）；**没有压缩**（`compact()`、`generateSummary()` 一调用就抛错，提示去用 Gateway 或 context engine）；没有会话存储、技能、记忆、Tool Search、Code Mode、MCP、配置文件、插件机制；没有 provider 归一化（实测默认把系统提示作为 `developer` 角色发出，公司网关可能不认，要自己设 `compat.supportsDeveloperRole: false`） |
| **C. Gateway 只当后台运行时**（不用它的界面、渠道、配对体验） | 关 Control UI（`gateway.controlUi.enabled: false`）、不接渠道、`plugins.allow` 只留需要的；自己的界面走 WebSocket RPC（`chat.send`/`chat.history`/`chat.abort`，有流式事件；`@openclaw/gateway-protocol` 是带类型的协议包），或打开 Gateway 的 OpenAI 兼容接口 `/v1/chat/completions` | 默认 49 个插件：约 8.9 秒就绪，进程树 **1.45 GB**；只留 memory-core、skill-workshop、document-extract 并关界面：约 8.4 秒，**1.12 GB**（只测了启动和内存，没跑对话） | 全部 runtime 和插件机制，DSH 插件按第 5、6 节移植 | 还是一个常驻进程，内存省得不多（约 −23%）；默认开着的 49 个插件大多是用不上的云厂商 |

### 10.3 怎么选

- **只是不想要它的界面、渠道、配对这些东西：选 C。** “不用 Gateway 的界面”和“不用 Gateway”是两回事。C 保留了迁到 OpenClaw 想要的东西：插件钩子、压缩、Tool Search、技能、记忆。界面可以是我们自己的。
- **嫌它太重，一定要进程内：选 B，但要想清楚。**
  - B 拿到的和 DSH 现在的 pi-ai 层差不多；
  - 压缩、工具、会话、提示词、插件机制都要自己做，相当于再写一个 DSH 宿主；
  - 所依赖的 `plugin-sdk/agent-core` 没有文档和类型，每次升级都可能坏。
  - 走 B，建议只依赖文档化的 `@openclaw/ai`，循环自己写或从 agent-core 抄一份固定下来。
- **A 不适合桌面聊天。** 每轮 10 秒冷启动，又没有流式输出。只适合批处理、定时任务、CI 这类一问一答的场景。
- **想省内存，C 比 A 好。** A 每轮的峰值和 C 的常驻内存差不多（都约 1 GB），A 还要每轮重新启动。
