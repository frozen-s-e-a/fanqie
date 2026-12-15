// Minimal OpenAI-compatible mock for verifying OpenClaw's custom-provider path.
// - Requires "Authorization: Bearer test-key" (401 otherwise)
// - GET  /v1/models            -> one model "ext-thinking"
// - POST /v1/chat/completions  -> streams DeepSeek-style reasoning_content, then content
//   If tools are offered and no tool result is in the history yet, the first reply calls the
//   "read" tool on ./probe.txt so we can see a real tool round-trip.
// Every request is appended to requests.jsonl for inspection.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const port = Number(process.argv[2] || 18555);
const logFile = path.resolve(process.argv[3] || 'requests.jsonl');

function send(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const auth = req.headers.authorization || '';
    let parsed = null;
    try { parsed = body ? JSON.parse(body) : null; } catch {}
    fs.appendFileSync(logFile, JSON.stringify({ method: req.method, url: req.url, auth, body: parsed }) + '\n');
    if (auth !== 'Bearer test-key') return send(res, 401, { error: { message: 'bad key' } });

    if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
      return send(res, 200, { object: 'list', data: [{ id: 'ext-thinking', object: 'model', owned_by: 'company' }] });
    }
    if (req.method === 'POST' && req.url.startsWith('/v1/chat/completions')) {
      const msgs = parsed?.messages || [];
      const tools = parsed?.tools || [];
      const hasToolResult = msgs.some((m) => m.role === 'tool');
      const readTool = tools.find((t) => t?.function?.name === 'read');
      const id = 'chatcmpl-' + Date.now();
      const chunk = (delta, finish = null) =>
        'data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', model: 'ext-thinking',
          choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n';

      if (!parsed?.stream) {
        return send(res, 200, { id, object: 'chat.completion', model: 'ext-thinking',
          choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } });
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(chunk({ role: 'assistant', reasoning_content: '先想一想：' }));
      res.write(chunk({ reasoning_content: '用户要我读取文件。' }));
      if (readTool && !hasToolResult) {
        res.write(chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function',
          function: { name: 'read', arguments: '' } }] }));
        res.write(chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ path: 'probe.txt' }) } }] }));
        res.write(chunk({}, 'tool_calls'));
      } else {
        const last = [...msgs].reverse().find((m) => m.role === 'tool');
        const text = last ? '文件内容是：' + String(typeof last.content === 'string' ? last.content : JSON.stringify(last.content)).slice(0, 80) : '你好，我是公司模型。';
        res.write(chunk({ content: text }));
        res.write(chunk({}, 'stop'));
      }
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    send(res, 404, { error: { message: 'not found' } });
  });
}).listen(port, '127.0.0.1', () => console.log('mock listening on ' + port));
