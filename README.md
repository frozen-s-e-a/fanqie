# 小番茄work · OpenClaw 版

把小番茄work（原基于 DeepSeek Harness 0.2.3-alpha.3）迁到 OpenClaw，做成纯 Windows 桌面应用（不依赖 WSL），接公司本地部署的大模型（OpenAI 格式，先用 API Key 登录）。

现在处于评估阶段，还没有程序代码。

| 文件 | 内容 |
| --- | --- |
| [docs/OpenClaw迁移评估.md](docs/OpenClaw迁移评估.md) | OpenClaw 现状、Windows 版的运行逻辑、推荐架构、每个插件要不要移植、实测记录、风险和下一步 |
| [config/openclaw.company.example.json5](config/openclaw.company.example.json5) | 公司模型的起步配置（API Key 从环境变量读），已用 openclaw 2026.12.12 校验 |
| [scripts/mock-openai.mjs](scripts/mock-openai.mjs) | 本地假模型服务：要求 Bearer Key，流式返回 DeepSeek 式推理内容，会调一次 `read` 工具。没有公司网络时用它检查配置和工具调用 |
| [scripts/lib-agent-core-demo.mjs](scripts/lib-agent-core-demo.mjs) | 不起 Gateway、把 OpenClaw 的 agent 循环当库用的最小示例（评估文档第 10 节的做法 B） |

## 用假模型自己跑一遍

需要 Node 24.22.1 及以上（OpenClaw 要求 `>=24.16 <25` 或 `>=26.1`，低于 24.22.1 会提示 TLS 安全问题）。以下为 PowerShell：

```powershell
npm install openclaw@extended-stable          # 或固定版本，如 openclaw@2026.12.12
$env:OPENCLAW_STATE_DIR = "$PWD\.state"        # 与机器上其他 OpenClaw 隔离
node scripts\mock-openai.mjs 18555 requests.jsonl   # 另开一个窗口常驻

# 把模板复制成配置，baseUrl 改成 http://127.0.0.1:18555/v1
Copy-Item config\openclaw.company.example.json5 .state\openclaw.json
$env:XFQ_LLM_API_KEY = "test-key"; $env:XFQ_GATEWAY_TOKEN = "any-random-string"
npx openclaw config validate
New-Item -ItemType Directory -Force .state\workspace | Out-Null
"探针内容" | Set-Content -Encoding utf8 .state\workspace\probe.txt   # 没设 workspace 时，工作区在状态目录下
npx openclaw agent --local --agent main --message "读取 probe.txt"
```

这些步骤在 Linux 上实际跑过（见评估文档第 7 节），PowerShell 写法还没在 Windows 上试过。`requests.jsonl` 里能看到 OpenClaw 实际发给模型的请求：鉴权头、工具清单、回放的 `reasoning_content`。
