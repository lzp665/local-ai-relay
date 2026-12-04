#!/usr/bin/env node
/**
 * 工具标记流式判定 —— 回归测试（自带 mock 上游，不依赖真实账号）
 *
 * 为什么要有这个文件：
 *   2026-12-04 我把"见标记就停"改成"只认整条消息以标记开头"，修好了正文被截断，
 *   却把「正文 + 真调用」这种最常见的写法整块当正文吐给了客户端（用户连撞四个会话）。
 *   根因不是模型变坏，是改动只验了"标记在开头"和"反引号引用"两类，漏了主线场景。
 *   所以这里把八种真实形态固化成断言：以后动这段逻辑，先跑它。
 *
 * 用法：node tools/tests/toolmark.test.mjs
 *   - 自建临时目录（复制 server.mjs + 最小 config.json），随机端口起实例
 *   - 自建 mock 上游（累积式流式，模拟上游逐帧发全文）
 *   - 退出码：0 全绿 / 1 有失败
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const REPO = path.resolve(import.meta.dirname, '../..');
// SERVER_MJS 可指定被测单文件（做版本对照时用：SERVER_MJS=/path/to/old/server.mjs）
const SRC = process.env.SERVER_MJS || path.join(REPO, 'server.mjs');

const CALL = '<tool_call>{"name":"bash","arguments":{"description":"d","command":"pwd"}}</tool_call>';
const CASES = {
  // 正文 + 真调用：正文必须保留，标记必须消失，调用必须发出
  PROSE_CALL: { chunks: ['先看看环境：JDK 17 可用。\n\n下面正式开始：\n\n', '<tool_', 'call>{"name":"bash","arguments":{"description":"d","command":"pwd"}}', '</tool_call>'], expect: { calls: 1, keeps: '下面正式开始', noMarkup: true } },
  // 标记被切成三块（跨帧）
  SPLIT3: { chunks: ['分段测试：\n\n', '<tool_', 'call>{"name":"bash","arguments":{"description":"d","command":"pwd"}}', '</tool_', 'call>', '\n\n完毕。'], expect: { calls: 1, keeps: '完毕', noMarkup: true } },
  // 调用后面还有正文
  CALL_THEN_TEXT: { chunks: ['开始执行。\n\n', CALL, '\n\n执行完我会汇报。'], expect: { calls: 1, keeps: '执行完我会汇报', noMarkup: true } },
  // 开头就是调用：正文里不应出现任何东西
  LEADING: { chunks: [CALL], expect: { calls: 1, noMarkup: true, empty: true } },
  // 方言混写：开标签是 JSON 形式，收尾写成 DSML 的 parameter（线上踩过）
  MIXED_CLOSE: { chunks: ['先写源码。\n\n', '<tool_call>{"name":"bash","arguments":{"description":"d","command":"pwd"}}</｜｜DSML｜｜ parameter>'], expect: { calls: 1, keeps: '先写源码', noMarkup: true } },
  // 反引号里引用协议 = 示例，必须按文本显示，绝不当调用执行
  QUOTED: { chunks: ['协议的写法是 `', '<tool_call>{"name":"bash","arguments":{}}</tool_call>', '` 这样。\n\n就这样。'], expect: { calls: 0, shownAsText: true } },
  // 工具名不在声明里：显示成文本，不能执行
  BAD_NAME: { chunks: ['先说结论。\n\n', '<tool_call>{"name":"not_a_tool","arguments":{}}</tool_call>'], expect: { calls: 0, shownAsText: true } },
  // 带属性写法（解析器不认）：显示成文本
  ATTR: { chunks: ['先说明。\n\n', '<tool_call name="bash">{"name":"bash","arguments":{}}</tool_call>'], expect: { calls: 0, shownAsText: true } },
};

const TOOLS = [
  { type: 'function', function: { name: 'bash', description: 'run shell', parameters: { type: 'object', properties: { description: { type: 'string' }, command: { type: 'string' } }, required: ['description', 'command'] } } },
];

const frame = (t, fin = '') => `data:${JSON.stringify({ success: true, code: 0, data: { flowResult: { outContent: t, reasoningContent: '', finishReason: fin, modelType: 'huoshan_deepseek_v4_1_flash' } } })}\n\n`;

function startMock() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (!req.url.includes('/chat/v2/add')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ success: true, data: { modelList: [{ modelType: 'huoshan_deepseek_v4_1_flash', description: 'DS', defaultMode: 1 }] } }));
      }
      const m = /用例=([A-Z0-9_]+)/.exec(body);
      const c = CASES[m?.[1]] || CASES.PROSE_CALL;
      // 真实上游是"每帧发到目前为止的全文"，这里照同形态发，避免增量跟踪器失真
      const frames = [];
      let acc = '';
      for (const piece of c.chunks) { acc += piece; frames.push(acc); }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let i = 0;
      const tick = () => {
        if (i >= frames.length) { res.write(frame(frames[frames.length - 1], 'stop')); return res.end(); }
        res.write(frame(frames[i++]));
        setTimeout(tick, 3);
      };
      tick();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcloud-toolmark-'));
  fs.copyFileSync(SRC, path.join(tmp, 'server.mjs'));
  const label = path.join(REPO, 'app-label.mjs');
  if (fs.existsSync(label)) fs.copyFileSync(label, path.join(tmp, 'app-label.mjs'));

  const mock = await startMock();
  const mockPort = mock.address().port;
  const port = await freePort();
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({
    authorization: 'Basic dGVzdDp0ZXN0', account: '00000000000', userId: '1',
    host: '127.0.0.1', port, baseUrl: `http://127.0.0.1:${mockPort}`,
    model: 'deepseek-v4.1-flash', sessionId: '', apiKey: '',
  }, null, 1));

  const child = spawn(process.execPath, ['server.mjs'], { cwd: tmp, env: { ...process.env, SESSION_BIND: '0', SESSION_DELTA: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));

  const base = `http://127.0.0.1:${port}`;
  const ready = async () => {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(`${base}/health`); if (r.ok) return true; } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };

  const failures = [];
  try {
    if (!await ready()) throw new Error('代理没起来：\n' + log.slice(-800));

    for (const [name, c] of Object.entries(CASES)) {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'deepseek-v4.1-flash', stream: true, session_id: '', tools: TOOLS,
          messages: [{ role: 'user', content: `用例=${name} 构建一个 jar` }] }),
      });
      const raw = await res.text();
      let text = '', calls = 0;
      for (const ln of raw.split('\n')) {
        if (!ln.startsWith('data:')) continue;
        const p = ln.slice(5).trim();
        if (!p || p === '[DONE]') continue;
        let j; try { j = JSON.parse(p); } catch { continue; }
        const d = j.choices?.[0]?.delta || {};
        if (d.content) text += d.content;
        for (const t of d.tool_calls || []) if (t.function?.name) calls++;
      }
      const plain = text.replace(/\u200b/g, '');
      const hasRaw = /<tool_call|<｜|<｜DSML｜/.test(plain);
      const shown = /<\u200btool_call/.test(text);
      const problems = [];
      if (c.expect.calls !== undefined && calls !== c.expect.calls) problems.push(`调用数 ${calls} ≠ ${c.expect.calls}`);
      if (c.expect.noMarkup && hasRaw) problems.push('正文里出现了裸工具标记');
      if (c.expect.keeps && !text.includes(c.expect.keeps)) problems.push(`正文缺少「${c.expect.keeps}」`);
      if (c.expect.shownAsText && !shown) problems.push('该按文本显示的标记被吞了');
      if (c.expect.empty && text.trim()) problems.push(`正文应为空，实际 ${text.length} 字`);
      const mark = problems.length ? '❌' : '✅';
      console.log(`${mark} ${name.padEnd(15)} 正文=${String(text.length).padStart(4)}字 调用=${calls}${problems.length ? '  ← ' + problems.join('；') : ''}`);
      if (problems.length) failures.push(`${name}: ${problems.join('；')}`);
    }
  } finally {
    try { child.kill(); } catch {}
    try { mock.close(); } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }

  console.log(failures.length ? `\n失败 ${failures.length} 项` : '\n全部通过');
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error('测试自身异常:', e.message); process.exit(1); });
