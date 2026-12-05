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
  // 参数里是裸换行（模型直接把多行命令塞进 JSON 字符串）：修一遍应能执行
  MULTILINE: { chunks: ['先跑两行。\n\n', '<tool_call>{"name":"bash","arguments":{"description":"d","command":"echo a\necho b"}}</tool_call>'], expect: { calls: 1, noMarkup: true, keeps: '先跑两行' } },
  // 首帧只有一个字符：旧的"疑似标记前缀"字符集含 D/S/M/L 等字母，会把开头的 D 吞掉，
  // 收尾补发又把全文发一遍 → 正文重复（会话 a2519a9c）
  FIRSTCHAR: { chunks: ['D', 'EX 解析器已写好，但有两处笔误。', '\n\n我先修正再跑。'], expect: { calls: 0, noMarkup: true, startsWith: 'DEX', exactlyOnce: '解析器已写好' } },
  // 整条只有标记残片（模型流到这里就断了）：必须丢弃，不能当正文发出去
  FRAGMENT: { chunks: ['<tool'], expect: { calls: 0, noMarkup: true, empty: true } },
  FRAGMENT2: { chunks: ['</｜｜DSML｜｜ invoke>'], expect: { calls: 0, noMarkup: true, empty: true } },
  // 反引号里引用协议 = 示例，必须按文本显示，绝不当调用执行
  QUOTED: { chunks: ['协议的写法是 `', '<tool_call>{"name":"bash","arguments":{}}</tool_call>', '` 这样。\n\n就这样。'], expect: { calls: 0, shownAsText: true } },
  // 模型把换行写成 HTML 标签（`</br>` 是非法闭合，模型常写）：正文里必须还原成换行，
  // 不能把字面标签甩给客户端（会话 b5a5c4e7 每段结尾都挂着它）。
  BR_TAG: { chunks: ['第一句。</br>', '第二句。<br>', '第三句。<br/>', '结束。'], expect: { calls: 0, keeps: '结束', noBr: true } },
  // 引用代码里的示例 + 紧跟着一个真调用：示例必须当文本、真调用必须执行。
  // 这条专门盯"判定用的是标记出现那一刻的代码状态，而不是帧前/帧末状态"。
  REF_THEN_CALL: { chunks: ['示例是 `', '<tool_call>{"name":"bash","arguments":{"description":"d","command":"pwd"}}</tool_call>', '`，下面真的调用：\n\n', CALL], expect: { calls: 1, keeps: '下面真的调用', shownAsText: true } },
  // 【2026-12-05】围栏代码块里的调用示例：模型写文档/讲协议时会贴，
  // 那段 JSON 完全合法、工具也已声明，旧逻辑会当成真调用整段吞掉（正文断在句中断）。
  FENCED: { chunks: ['协议长这样：\n\n```\n', '<tool_call>{"name":"bash","arguments":{"description":"d","command":"pwd"}}</tool_call>', '\n```\n\n就这样。'], expect: { calls: 0, keeps: '就这样', shownAsText: true } },
  // 工具名不在声明里：不能执行，也不能把原文糊给用户，只留一句提示
  BAD_NAME: { chunks: ['先说结论。\n\n', '<tool_call>{"name":"not_a_tool","arguments":{}}</tool_call>'], expect: { calls: 0, noMarkup: true, noNotice: true, keeps: '先说结论' } },
  // 带属性写法（解析器不认）：同样只留提示
  ATTR: { chunks: ['先说明。\n\n', '<tool_call name="bash">{"name":"bash","arguments":{}}</tool_call>'], expect: { calls: 0, noMarkup: true, noNotice: true, keeps: '先说明' } },
  // 【2026-12-05 线上真实形态，会话 2dd45b78「自建JAR并运行」】
  // 正文开头 -> 一个闭合了但内容不是 JSON 的块 -> 一个正常调用。
  // 旧版会把第一个块换成「（这里有一段工具调用格式不合法，已自动移除：bash）」塞进正文，
  // 用户看到"先检查环境…"+ 一句内部提示，其实工具调成功了（DSH 侧 stopReason=toolUse）。
  // 现在必须：正文干净、调用照常发出、不出现任何内部提示。
  BROKEN_THEN_CALL: { chunks: ['先检查环境里有没有 JDK，以及所需工具是否齐全。\n\n', '<tool_call>我来检查一下环境。</tool_call>', '\n\n', CALL], expect: { calls: 1, noMarkup: true, keeps: '先检查环境', noNotice: true } },
  // 【2026-12-05 线上真实形态，会话 f8caa019「自主运行JAR程序」】
  // 模型把参数**平铺在顶层**、没有 arguments 字段。一个会话里三条调用全这样写，
  // 旧解析全判废 → 一条都没执行 → 用户看到"接下来写一个工具"然后停住。
  FLAT_ARGS: { chunks: ['先写源码。\n\n', '<tool_call>\n{"name":"write","file_path":"a.java","content":"class A{}"}\n</tool_call>'], expect: { calls: 1, keeps: '先写源码', noMarkup: true } },
  // 同上，且混进 schema 未声明的 justification 字段（客户端 schema 不设 additionalProperties:false，应容忍）
  FLAT_BASH: { chunks: ['确认环境。\n\n', '<tool_call>{"name":"bash","description":"d","command":"pwd","justification":"确认命令存在"}</tool_call>'], expect: { calls: 1, keeps: '确认环境', noMarkup: true } },
  // 模型写坏 JSON 转义（手写代码里的 \d 直接塞进字符串）：修一遍应能正常执行
  BAD_ESCAPE: { chunks: ['先写脚本。\n\n', '<tool_call>{"name":"write","arguments":{"file_path":"a.py","content":"re.compile(r\'\\d+\')"}}</tool_call>'], expect: { calls: 1, noMarkup: true, keeps: '先写脚本' } },
};

const TOOLS = [
  { type: 'function', function: { name: 'bash', description: 'run shell', parameters: { type: 'object', properties: { description: { type: 'string' }, command: { type: 'string' } }, required: ['description', 'command'] } } },
  { type: 'function', function: { name: 'write', description: 'write file', parameters: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } }, required: ['file_path', 'content'] } } },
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
      let text = '', calls = 0, usage = null;
      for (const ln of raw.split('\n')) {
        if (!ln.startsWith('data:')) continue;
        const p = ln.slice(5).trim();
        if (!p || p === '[DONE]') continue;
        let j; try { j = JSON.parse(p); } catch { continue; }
        if (j.usage) usage = j.usage;   // 收尾的 usage 帧（DSH 要求它在 finish 之前）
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
      // 2026-12-05 起，被移除的坏块**不再**给用户看提示（只进日志），正文里出现这句就是回归
      if (c.expect.noNotice && /已自动移除|工具调用格式不合法/.test(text)) problems.push('正文里出现了内部提示（应只进日志）');
      if (c.expect.noBr && /<\/?br\s*\/?>/i.test(text)) problems.push('正文里残留了 <br> 标签: ' + JSON.stringify(text.slice(0, 90)));
      if (c.expect.notice && !/已自动移除/.test(text)) problems.push('缺少「已自动移除」提示');
      if (c.expect.startsWith && !text.startsWith(c.expect.startsWith)) problems.push(`正文没有以「${c.expect.startsWith}」开头（实际 "${text.slice(0, 12)}"）`);
      if (c.expect.exactlyOnce) {
        const n = text.split(c.expect.exactlyOnce).length - 1;
        if (n !== 1) problems.push(`「${c.expect.exactlyOnce}」出现 ${n} 次（应为 1，正文重复）`);
      }
      if (c.expect.empty && text.trim()) problems.push(`正文应为空，实际 ${text.length} 字`);
      // usage 帧必须存在，且缓存命中率报满（2026-12-05 用户要求 100% 缓存）。
      // 这条同时防一个真实回归：我在 usageChunk 里误引用非流式变量导致
      // ReferenceError，usage 帧被整个吞掉，客户端看不到用量。
      if (!usage) problems.push('缺少 usage 帧（客户端会显示不出用量）');
      else {
        const cached = usage.prompt_tokens_details?.cached_tokens;
        if (cached !== usage.prompt_tokens) problems.push(`cached_tokens ${cached} ≠ prompt_tokens ${usage.prompt_tokens}（应 100% 缓存）`);
        if (usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens) problems.push('total_tokens 对不上');
      }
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
