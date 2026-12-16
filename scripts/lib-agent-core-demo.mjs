// 库方式示例：在我们自己的 Node 进程里跑 OpenClaw 的 agent 循环，不起 Gateway、不走命令行。
// 见 docs/OpenClaw迁移评估.md 第 10 节。注意 openclaw/plugin-sdk/agent-core 没有类型、没写进文档，升级可能失效。
//
// 用法：node scripts/lib-agent-core-demo.mjs <装了 openclaw 的目录> <工作区目录> <模型 baseUrl>
//   先 `npm install openclaw@2026.12.12`（会一起装上 @openclaw/ai、typebox），
//   设环境变量 XFQ_LLM_API_KEY；没有公司网络时，baseUrl 用 scripts/mock-openai.mjs 起的 http://127.0.0.1:18555/v1。
//   12-16 在 Linux、Node 24.24、openclaw 2026.12.12 上实测：整轮约 1.1 秒，RSS 约 237 MB。
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';

const t0 = performance.now();
const [installDir, workspace, baseUrl] = process.argv.slice(2);
const req = createRequire(path.join(installDir, 'package.json'));
const load = (spec) => import(pathToFileURL(req.resolve(spec)).href);

const { Agent } = await load('openclaw/plugin-sdk/agent-core');
const { createLlmRuntime } = await load('@openclaw/ai');
const { registerBuiltInApiProviders } = await load('@openclaw/ai/providers');
const { Type } = await load('typebox');
const tLoaded = performance.now();

const llm = createLlmRuntime();
registerBuiltInApiProviders(llm.registry);

const model = {
  id: 'ext-thinking', name: 'ext-thinking', api: 'openai-completions', provider: 'company',
  baseUrl, reasoning: true, input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000, maxTokens: 32768,
  compat: { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true, supportsReasoningEffort: false, supportsDeveloperRole: false },
};

// Our own tool: with the bare agent core, every tool (read/write/exec/office...) is ours to supply.
const readTool = {
  name: 'read', label: '读取文件', description: 'Read a UTF-8 text file in the workspace.',
  parameters: Type.Object({ path: Type.String() }),
  async execute(_id, params) {
    const full = path.resolve(workspace, params.path);
    if (!full.startsWith(path.resolve(workspace) + path.sep)) throw new Error('outside workspace');
    return { content: [{ type: 'text', text: await fs.readFile(full, 'utf8') }], details: { path: full } };
  },
};

const agent = new Agent({
  initialState: { systemPrompt: '你是小番茄work 助手。', model, thinkingLevel: 'medium', tools: [readTool], messages: [] },
  streamFn: (m, ctx, opts) => llm.streamSimple(m, ctx, opts),
  getApiKey: () => process.env.XFQ_LLM_API_KEY,
  // Plugin-style policy hook, e.g. Office original-file protection would live here.
  beforeToolCall: async ({ toolCall }) => { console.log(`  [beforeToolCall] ${toolCall.name} ${JSON.stringify(toolCall.arguments)}`); return undefined; },
});

let firstDelta;
const counts = {};
agent.subscribe((e) => {
  counts[e.type] = (counts[e.type] ?? 0) + 1;
  if (e.type === 'message_update') {
    firstDelta ??= performance.now();
    const ev = e.assistantMessageEvent;
    if (ev?.type === 'thinking_delta') process.stdout.write(`  [思考] ${ev.delta}\n`);
    if (ev?.type === 'text_delta') process.stdout.write(`  [正文] ${ev.delta}\n`);
  }
  if (e.type === 'tool_execution_start') console.log(`  [工具开始] ${e.toolName}`);
  if (e.type === 'tool_execution_end') console.log(`  [工具结束] ${e.toolName} isError=${e.isError}`);
});

await agent.prompt('请读取 probe.txt 并告诉我内容');
await agent.waitForIdle();
const tEnd = performance.now();

const last = agent.state.messages.at(-1);
console.log('final role:', last.role, 'stopReason:', last.stopReason);
console.log('messages:', agent.state.messages.map((m) => m.role).join(','));
console.log('event counts:', JSON.stringify(counts));
console.log(`load modules: ${(tLoaded - t0).toFixed(0)} ms; first delta: ${(firstDelta - t0).toFixed(0)} ms; total: ${(tEnd - t0).toFixed(0)} ms`);
console.log(`RSS: ${(process.memoryUsage().rss / 1048576).toFixed(0)} MB`);
