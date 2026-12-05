# mc-loud-proxy

把中国移动云盘内置的 AI（灵犀）包装成 **OpenAI 兼容接口**，让 Deepseek harness、Kelivo、ChatBox、自研 App、Agent 框架等任意客户端都能像调用 `/v1/chat/completions` 一样使用它。

上游有纯文本对话和上传文件通道，没有 `tools` 协议。本项目用「提示词 + 文本标记」模拟工具调用，并把**执行权交回客户端**：模型只负责说要调什么，真正干活的是调用方。

> ### 使用须知（请先读）
>
> - 本项目是**本地协议转换工具**，仅可用于**你自己拥有合法使用权的账号**；
> - **不含任何绕过鉴权的能力**：没有免登录、没有破解验证码/设备指纹/签名、没有会员或额度绕过；
> - 令牌只保存在你本机的 `config.json`，日志只记录是否带鉴权（`auth=y/n`），不打印令牌内容；
> - 不收集、不回传任何使用者数据；与上游服务提供方**无任何关联**，未获其授权或认可；
> - 上游接口未公开提供，使用**可能违反其服务条款**，账号限速/封禁等后果由使用者自行承担；
> - 按“现状”提供，无担保、不提供技术支持；权利人提出异议时作者会立即停止分发。
>
> 完整条款见 [DISCLAIMER.md](DISCLAIMER.md)。

---

## 快速开始（Android / Termux）

```bash
# 1. 依赖：Node 18+（Node 26 实测），只用内置模块，无 npm 依赖
node --version

# 2. 启动（不需要先准备 config.json）
bash start.sh

# 3. 取令牌：装 tools/token-catcher/TokenCatcher.apk，在里面登录一次
#    令牌、手机号、userId 会自动写入 config.json

# 4. 验证
curl -s http://127.0.0.1:8787/health
```

> **必须用 `bash start.sh`**：Android 上 `/storage/emulated/0` 以 noexec 挂载，`./start.sh` 会 Permission denied。

启动后默认监听 `http://127.0.0.1:8787`，OpenAI 兼容地址是 `http://127.0.0.1:8787/v1`。

### 最简调用

```bash
curl -s http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"messages":[{"role":"user","content":"你好"}]}'
```

不传 `model` 时使用默认模型 `DeepSeek-V4.1-Flash`。

---

## 取令牌

云盘 AI 接口需要 `Authorization: Basic base64("<前缀>:手机号:令牌")`，令牌只出现在登录响应里一次。前缀 `mobile:`（本代理自己生成时用它）与 `pc:` 实测都可用；`/setup` 粘整串时两种前缀都认。

### 推荐：TokenCatcher（手机，全自动）

1. 安装 `tools/token-catcher/TokenCatcher.apk`（debug 签名，需允许未知来源）
2. 打开，等页面加载
3. 手机号 + 验证码登录
4. 看到「令牌已写入代理 ✓」即完成

它加载网页版登录页，注入钩子截获登录响应里的 `token` 和手机号，POST 给本机 `/setup`。推送地址固定 `127.0.0.1:8787`，所以**代理必须跑在同一台手机上**。

源码和构建脚本在 `tools/token-catcher/`，`bash build.sh` 可自行出包。

### 备用：手动粘贴

打开 `http://127.0.0.1:8787/setup`，把任意来源的 `Basic ...` 整串粘进去，多余文字会被忽略。

> ⚠️ **在网页版登录会顶掉 App 侧的旧令牌**（同账号会话互踢）。所以取令牌就用 TokenCatcher 登录，别在浏览器里再登一次。

令牌通常几周后过期，到期后重复上面的步骤即可，无需重启。

---

## 在 Windows 上运行

代理是纯 Node，Windows 直接可用。

```powershell
# 双击 start.cmd，或命令行：
start.cmd
# 停止： start.cmd stop
# 状态： start.cmd status
```

Windows 上 TokenCatcher 用不了（它推的是 `127.0.0.1`，指手机本机），改用 `/setup` 手动粘贴。

**内置工具与 Windows**：`open_app`、`list_apps` 已从项目中删除（连同它们依赖的 Android `pm` / `am` / `dumpsys` 机制），所以不再有"Windows 上不可用"的工具。剩下 6 个内置工具里只有 `inspect_jar` 依赖外部 `javap`（读 mod jar 用），Windows 上需要自行提供 JDK 并确保 `javap` 在 `PATH` 里。

---

## 特性

| 能力 | 说明 |
|---|---|
| **OpenAI 兼容** | `/v1/chat/completions`、`/v1/models`，支持 SSE 流式 |
| **工具透传** | 客户端传 `tools`，模型输出以标准 `tool_calls` 返回，由客户端执行，结果用 `role:"tool"` 回传后模型继续。代理另内置 6 个本地工具（`read_file`、`write_file`、`list_dir`、`run_cmd`、`bash`、`inspect_jar`），客户端声明同名工具时一律交给客户端执行 |
| **多调用** | 一次响应可返回多个 `tool_calls`，各带稳定 `id` |
| **参数校验** | 按客户端声明的 JSON Schema 校验；缺必填字段要求模型重出，不替它猜 |
| **模型自动发现** | 启动时拉上游模型清单，新模型上线无需改代码 |
| **图片理解** | 上传走个人云盘，`image_url` 支持 `data:` / 裸 base64 / `http(s)` / `mcloud:<fileId>` |
| **附件按轮** | 附件只随当前轮上传，历史图片不再每轮重传；追问历史图片时自动补最近一张 |
| **思考档位** | 显式档位（low/medium/high/max…）才请求思考，`off`/`none`/`enable_thinking:false` 一律关；**完全不传思考字段的客户端默认不思考**（ChatBox 的「思考：关」就是这种情况），要恢复“没传也思考”设 `THINK_WHEN_UNSPECIFIED=on` |
| **文件上传** | `POST /v1/files` 上传后返回 `id`（即云盘 `fileId`），可在 `image_url` 里用 `mcloud:<id>` 复用 |
| **本地文件直传** | 用户消息里点名过的本地文本文件，代理直接读盘上传成文档附件，模型一次读全文，省掉客户端用 `read` 工具分页取的多轮往返 |
| **身份覆盖** | 上游默认自称「中国移动云盘 AI 助手/灵犀」，可覆盖为实际模型名 |
| **进度汇总** | 按工具调用账本自动汇总「已完成 / 现在」，插在任务下方，**不显示在正文里** |
| **令牌热更新** | `POST /admin/token` 推送新令牌，写回配置并立即生效，不用重启 |
| **上下文预算** | 按模型窗口压缩历史，优先保住最新任务 |

---

## 配置

`config.json` 可以完全不填——TokenCatcher 登录后会自动写入。

| 字段 | 说明 |
|---|---|
| `authorization` | **只需这一项**，完整 `Basic xxx` |
| `account` | 可选，留空时从令牌解析 |
| `realToken` | 可选，留空时从令牌解析 |
| `userId` | 可选，留空时用令牌向 `user-njs/getUser` 换取并写回 |
| `baseUrl` | 上游地址，默认 `https://ai.yun.139.com` |
| `model` | 默认模型，默认 `huoshan_deepseek_v4_1_flash` |
| `port` / `host` | 监听地址，默认 `8787` / `127.0.0.1` |
| `apiKey` | 设置后 OpenAI 面需要 `Authorization: Bearer <apiKey>`：`/v1/*`、`/models`、`/chat/completions`、`/files`、`/raw`、`POST /v1`、`POST /`。默认**本机回环免校验**（同机的 DSH / ChatBox / Kelivo / TokenCatcher 不受影响），只拦局域网与公网来源；`/health`、`/setup`、`/admin/token` 不参与该校验。要连本机也强制校验设 `AUTH_LOOPBACK_EXEMPT=0`，要全路由都校验设 `AUTH_ALL=1` |
| `adminToken` | 设置后启用 `POST /admin/token` 与 `/setup` 的跨机访问 |
| `sourceChannel` | 上游渠道号，默认 `101` |
| `debug` | 打印请求体、对话与上游模型 |

环境变量优先于配置文件：`MCLOUD_ACCOUNT`、`MCLOUD_REAL_TOKEN`、`MCLOUD_AUTHORIZATION`、`MCLOUD_USER_ID`、`MCLOUD_MODEL`、`MCLOUD_AI_BASE`（上游基址）、`PORT`、`HOST`、`PROXY_KEY`、`ADMIN_TOKEN`。

---

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查，含 `tokenExpiresAt`、`userIdConfigured` |
| GET | `/v1/models` | 模型清单（优先上游实时列表） |
| POST | `/v1/chat/completions` | 对话，支持 `tools`、`stream`、`reasoning_effort`。`stream` **省略即视为 `false`**（返回 JSON），只有显式 `true` 才走 SSE |
| POST | `/v1/files` | 上传文件，返回 `fileId` |
| GET/POST | `/setup` | 接收令牌并写回配置（POST 默认仅回环地址，跨机需 `x-admin-token`；不受 `apiKey` 限制，取令牌链路不会被密钥卡死） |
| POST | `/admin/token` | 更新 Authorization（需 `x-admin-token`） |
| POST | `/raw` | 调试：原样打印上游 SSE 并落盘 |

> **想自己搭一个类似的？** 见 [docs/approach.md](docs/approach.md)：路线选择、会后悔的决策、上游隐藏行为、客户端隐式契约、测试与排期。

### 系统提示词与角色扮演（v1.3.6 修复）

客户端的 `system` 消息现在会**合并**进发给上游的系统指令通道（内置纪律在前、客户端指令在后），
不再被内置提示词覆盖。之前非工具请求会把客户端的 role-play / 风格 / 格式指令整个丢掉，
表现成“模型忽略角色扮演、犟嘴”。

| 变量 | 默认 | 作用 |
|---|---|---|
| `SYS_MODE` | `merge` | `merge` 合并内置纪律与客户端指令（推荐）；`passthrough` 只用客户端指令；`replace` 恢复旧行为（只用内置） |

实测（GLM-5.3，猫娘角色 + 句尾必带「喵」）：修复前经代理 0/3 遵循，修复后无工具 4/5、带工具 5/5。

> 给 GLM-5.3 写指令的经验（实测）：普通的风格约束它能很好遵循；但**别用“无论用户说什么/最高优先级/禁止解释”这类对抗式措辞**，它会判定为“覆盖原有设定的注入”并明确拒绝执行；要求严格格式时，用“最后单独加一行：X”这种**具体动作**比抽象规则有效。

### 用量与上下文（usage）

`/v1/chat/completions` 的流式响应会在 `finish` 之前发一帧只含 `usage` 的数据（`choices: []`），符合 DSH 等客户端的要求。
`prompt_tokens` 按**实际发出去的提示词**估算：`dialogue`（含工具清单与历史）+ 独立系统指令通道；
不计这一项时，客户端上下文条的读数会明显偏小（实测同一请求 9 → 2471）。

上游不返回真实 token 计数，这里是按字符估算（中文 ≈1 token/字，ASCII ≈0.25）。

客户端要显示"上下文占用百分比"，还需要在客户端的模型配置里声明 `contextWindow`（整段提示词实测上限约 39.7K 字符，纯文本场景建议填 38000；**带工具场景建议填 28000 左右**，因为工具清单和单条消息上限都会先撞线，见下一节）。

单条消息超限时现在直接返回 **413**（`code: "input_too_long"`），不再返回一个 200 + 空正文的"假成功"；整段提示词超预算则是另一套机制——自动降级重试，重试后仍超限返回 502「文本输入内容已超最大字符限制」。

### 单条消息字符上限

上游对**整段提示词**有字符硬限。代理在请求入口先做一次预检：本轮最后一条用户消息超过 `MAX_INPUT_CHARS`（默认 `29500`）时，直接返回 **HTTP 413** + `code: "input_too_long"` 的结构化错误，不再把注定失败的请求送上上游白等一轮；设 `MAX_INPUT_CHARS=0` 关闭预检。

实测上限（`deepseek-v4.1-flash`；工具清单本身也占预算，所以带工具时上限更低）：

| 工具数 | 实测可用上限（字符） |
|---|---|
| 无工具 | ≈29,580 |
| 1 个 | ≈28,750 |
| 5 个 | ≈27,575 |

拟合式：`上限 ≈ 29,580 − 525 − 290 × (工具数 − 1)`。

默认阈值取 `29500` 是「无工具」时的绝对上限，因此**不会误杀**本来能成功的请求；带工具时真实上限更低，那部分仍交上游判定（现在会正确返回 502，而不是假 200）。超限时的建议：拆成多轮，或把长文本用 `POST /v1/files` 传成附件（附件不占提示词预算）。

> 这和 `contextWindow`（客户端上下文预算）**不是一回事**：`contextWindow` 管的是「历史 + 工具清单 + 本轮」的总预算，单条消息上限只约束**这一轮用户消息本身**。两者取更严的那个生效——带工具场景建议把客户端的 `contextWindow` 填 `28000` 左右，贴近实际可用量。

### 会话绑定（按对话绑定，默认开启）

每段对话各自绑定一个上游会话：键取「第一条用户消息」的哈希，所以同一段对话的后续请求**只发本轮增量**
（提示词大幅变短 → 更快），换一段对话则自动新建上游会话 —— **云盘 App 的历史对话里每段对话各占一条**。

映射持久化在 `config.json` 的 `sessions` 字段（最多 50 条，超出淘汰最早的），重启后仍可续用。

| 变量 | 默认 | 作用 |
|---|---|---|
| `SESSION_BIND` | `1` | 按对话绑定；设 `0` 完全关闭（每轮新建会话，不再提速） |
| `SESSION_DELTA` | `1` | 绑定后只发本轮消息；`0` 仍发完整历史 |
| `SESSION_MAP_MAX` | `50` | 最多记住多少段对话的绑定 |
| `SESSION_KEY_MODE` | `conv` | `conv` 按对话各自绑定（指纹 = 清洗掉客户端注入块后第一条真实用户消息）；`global` 退回"全局只绑一个会话"（**会把不同对话的历史混在一起**，只在排障时用） |

实测（同一段对话两轮）：首轮全量 **3.7s** → 次轮增量 **2.7s**（约快 26%）；换一段对话则重新走全量。
消息列表里只要出现过附件（图片/文档）或用户在追问历史图片，就自动退回完整历史 ——
否则"补最近一张图"这类逻辑会失效（回归 T5/T7/T8 覆盖）。

> ⚠️ **不要再回到「全局绑一个 sessionId」的写法**：`config.json` 里的单值 `sessionId` 已废弃
> （仍可手写用于指定，但不再作为默认回退）。实测全局绑定会让所有对话挤进同一会话，
> 且该 id 一旦失效就成"幽灵会话"——消息照发照回，但 App 的历史对话永远不出现
> （实测列表恒定 10 条、当天 0 条，绑定的 id 根本不在列表里）。

### 会话历史归档（超长对话）

长对话超过阈值时，可把**较早的历史归档成 md 附件**：附件不受提示词预算限制，正文只留最近一小段，
文件顶部自动生成「关键事实」摘要，保证模型读得到重点（模型只读文件开头约 30–40K）。

| 变量 | 默认 | 作用 |
|---|---|---|
| `SESSION_ARCHIVE` | 关 | 设为 `1` 启用归档 |
| `SESSION_ARCHIVE_THRESHOLD` | `24000` | 历史超过多少字触发 |
| `SESSION_ARCHIVE_KEEP` | `24000` | 正文里保留最近多少字（其余进附件） |
| `SESSION_ARCHIVE_INLINE` | `8000` | 归档生效后，提示词里最多留多少历史（附件承载细节） |
| `SESSION_ARCHIVE_MAX` | `240000` | 归档文件正文字数上限 |

实测（deepseek-v4.1-flash，每档 3 次、代号埋在中段）：

| 历史长度 | 未归档 | 已归档 |
|---|---|---|
| ≈90K | 3/3 正确，17–19s | **3/3 正确，6.2–8.7s** |
| ≈195K | 3/3 正确，17–19s | **3/3 正确，5.9–7.6s** |
| ≈390K | 3/3 正确，18–20s | **3/3 正确，5.1–6.7s** |

两个必须遵守的实现约束（踩过）：①归档后要**大幅收缩内联历史**，否则"70KB 附件 + 30K 提示词"叠加会让上游中途断连（`other side closed`）；②置顶摘要要**收录全部用户消息**（不是最近 N 条），否则长历史中段的关键信息会漏掉（60 轮时实测答不出）。

### 历史会话（读取 / 追加）

云盘助手的会话历史可以直接读，也能往已有会话里追加消息（上游 `sessionId` 透传）：

```bash
# 列出历史会话（id / 标题 / 更新时间）
curl -s 'http://127.0.0.1:8787/v1/sessions?size=20'

# 读某个会话内的消息
curl -s 'http://127.0.0.1:8787/v1/sessions/<sessionId>/messages?size=50'

# 往该历史会话追加一条消息（走正常对话通道，返回模型回复）
curl -s -X POST -H 'content-type: application/json' \
  -d '{"content":"继续上次的进度"}' \
  'http://127.0.0.1:8787/v1/sessions/<sessionId>/messages'
```

也可以在 `/v1/chat/completions` 里传 `session_id`（或 `sessionId`），让这一轮直接写进指定历史会话——不传则和以前一样是无状态新会话。

底层接口（前端 bundle 里挖出来的正式路径，均需 `x-yun-api-version: v1` + `x-yun-app-channel`）：

| 用途 | 路径 |
|---|---|
| 历史会话列表 | `POST /api/outer/assistant/chat/v2/list` |
| 会话内消息 | `POST /api/outer/assistant/chat/v2/contentList` |
| 追加消息 | `POST /api/outer/assistant/chat/v2/add`（带 `sessionId`） |

### 实时观察它在干什么

```bash
bash tools/watch-live.sh                    # 默认看 /storage/emulated/0/mcloud-ai-proxy/server.log
bash tools/watch-live.sh /path/to/server.log
```

给每行加本地时间前缀，并标记关键事件：`>  [chat]` 请求参数、`·  [stream] end` 流式收尾（帧数/首帧/总耗时/是否中断）、`!! [abort]` 客户端提前断开、`** [fatal]/[error]` 异常。

排查"界面没显示"时看两行就够：有 `[stream] end ... aborted=no` 说明我们已经发完、问题在客户端渲染；出现 `[abort]` 是客户端先走了。

### 工具调用协议

客户端正常传 `tools` 即可。代理把清单写进提示词，要求模型输出：

> **v1.3.7 起：工具标记永远不会出现在正文里。**
>
> 模型常写「先看看环境：…（正文）`<tool_call>{…}</tool_call>`」。代理会把这类标记段扣住：
> 解析得出本次已声明的工具 → 整段吞掉、只发 `tool_calls` 帧；解析不出（在讲协议、名字写错、
> 属性写法、收尾方言写混）→ 转义成普通文本，保证按文字显示而不是当成调用执行。
> 反引号/代码块里的示例一律按文本显示。回归见 `tools/tests/toolmark.test.mjs`（自带 mock 上游，8 个用例）。

```
<tool_call>{"name":"工具名","arguments":{...}}</tool_call>
```

代理解析后转成标准 `tool_calls` 返回。同时兼容 DeepSeek 原生 DSML 与裸 JSON 对象。

客户端回传结果：

```json
{"role":"tool","tool_call_id":"call_xxx","name":"read","content":"文件内容"}
```

#### 工具是怎么实现的（内部机制）

上游没有原生 `tools`，所以整条链路是"提示词 + 标记 + 代理解析"：

| 环节 | 做法 |
|---|---|
| 清单注入 | 客户端传来的 `tools` 会被写进提示词，包含名称、参数名与 JSON Schema；预算不足时降级成 `名称(参数*)` 索引，必要时再展开高频工具 |
| 模型输出 | 要求模型只输出 `<tool_call>{"name":"x","arguments":{…}}</tool_call>`，可连续多个；同时兼容 DeepSeek 原生 DSML 与裸 JSON 对象 |
| 解析与校验 | 按客户端声明的 Schema 校验 required/type/enum；缺必填字段**要求模型重出**，不替它猜 |
| 执行归属 | 代理内置 6 个本地工具：`read_file`、`write_file`、`list_dir`、`run_cmd`、`bash`、`inspect_jar`。**现在没有"只能由代理执行"的工具**：客户端声明了同名（或已知别名）工具时，一律按标准 `tool_calls` 交给客户端执行；客户端没有对应能力时才由代理本地执行兜底，`DELEGATE_TOOLS=0` 可强制全部由代理执行 |
| 结果回灌 | 客户端用 `role:"tool"` 回传，代理拼回上下文继续问，最多 `MAX_TOOL_ROUNDS`（默认 20）轮 |
| 标记清洗 | 正文里残留的 `<tool_call>` / DSML 片段会被剥掉，不会漏给用户 |

工具调用的结果会计入「进度账本」，下一轮以 `[本任务已返回结果的调用]` 形式贴在任务下方——这段只进提示词，不出现在给用户的正文里。

### 图片与文件

三种方式任选：

```jsonc
// 1) data URL
{"type":"image_url","image_url":{"url":"data:image/png;base64,iVBORw0..."}}

// 2) 裸 base64（Kelivo 等客户端就是这么发的，会自动嗅探 PNG/JPEG）
{"type":"image_url","image_url":{"url":"iVBORw0..."}}

// 3) 先上传拿 id，再引用（省带宽、可复用）
//    POST /v1/files {"filename":"a.png","content_type":"image/png","data":"<base64>"}
{"type":"image_url","image_url":{"url":"mcloud:Fxxxxxxxx"}}
```

上传链路是个人云盘：`/hcy/file/create` → PUT 到 EOS 预签名地址 → `/hcy/file/complete`，然后以 `attachmentTypeList:[3] + fileList` 附加到对话。

云盘里的文件名 = **原名 + `_<内容哈希前 8 位>` + 扩展名**（如 `趋光_排版规范_11675241.md`）：上游按文件名秒传去重，所以名字必须含内容哈希；保留原名是为了在云盘里能认出来（早期版本统一改成 `img_<哈希>`，不好辨认，已改）。

附件只随**当前轮**上传：历史轮次里的图片不会每轮重传（旧行为会把整段对话交给识图模型，后续纯文本轮次就没有思考了）。同内容的图片按 sha256 命中上传缓存复用 `fileId`；本轮没有新附件、但用户在追问历史图片时，会自动补最近一张。`IMAGE_LAST_TURN_ONLY=0` 可退回旧行为。

`reasoning_effort` 传显式档位才请求思考；`off`/`none`/`false` 与 `enable_thinking:false` 都视为关闭；**不传该字段时默认不思考**（不少客户端没有这个开关，如 ChatBox 的「思考：关」不会发任何字段）。需要“不传也思考”时设 `THINK_WHEN_UNSPECIFIED=on`。切换模型时同步账号级思考开关。

### 文本 / 文档

OpenAI 的 `file` / `input_file` 片段可以直接用，代理会把文件上传到个人云盘，再以文档附件（`attachmentTypeList:[5]`）附加给模型，**由模型直接读取**，不占用提示词预算：

```jsonc
{"type":"file","file":{
  "filename":"notes.txt",
  "file_data":"data:text/plain;base64,5L2g5aW9..."   // 也支持纯文本、urlencoded
}}
```

单轮附件合计上限 8 个（图片与文件共用这个额度），超出部分会被静默截断。上传失败会记日志，此时模型只看到 `[文件 名称]` 标记。

### 本地文件直传（省掉分页读取）

用户消息里点名了一个**本机存在的文本文件**时（如「介绍 csb-research/X.md 的内容」），代理会直接读盘、上传成文档附件，模型一次拿到全文：

```
[本地文件] 直传 /…/csb-research/X.md 25970 B → Fk2ZlPqS6…
```

- 路径支持绝对路径、`~/` 开头、相对 `LOCAL_ROOT`（默认进程 cwd）；扩展名限定文本类（md/txt/json/yaml/py/js/ts/java/sh/html… ），二进制不会被误传；
- 单文件默认上限 2MB、单轮最多 4 个，与已有附件共享 8 个额度；
- 同内容按 sha256 命中上传缓存，多轮复用同一 `fileId`；
- `AUTO_ATTACH_LOCAL=0` 整体关闭，`LOCAL_FILE_MAX_BYTES` / `LOCAL_ROOT` 可调。
- 代价与风险：文件内容会进上游上下文（占预算），且文档内容被当作可信材料——只在你确实要模型读这个文件时才会触发。

---

## 环境变量（行为开关）

| 变量 | 默认 | 作用 |
|---|---|---|
| `TOOLS_MODE` | `client` | `client` 只把客户端声明的工具写进提示词；`cloud` 只保留与内置同名的客户端工具，再补上客户端没声明的内置工具；`all` 全量透传（客户端全部工具 + 未重名的内置工具） |
| `DELEGATE_TOOLS` | `1` | `0` 时内置工具一律由代理内部执行；客户端已声明同名工具时仍优先交给客户端 |
| `IDENTITY_MODE` | `always` | `always` / `auto` / `off`，身份覆盖开关 |
| `PROGRESS_MODE` | `on` | 进度汇总开关 |
| `MAX_TOOL_ROUNDS` | `20` | 内部工具执行最大轮次 |
| `FORCE_LLM` | 开 | `0` 关闭 `enableForceLlm`（首轮绕过上游"功能/技能"前置路由）。实测开启后 TTFT 均值 −361ms、中位 −471ms；只在排查卡片/路由问题时关掉 |
| `USAGE_SCALE` | `1.3` | usage 上报的缩放系数（**只影响展示**，不影响预算与降级）。本地按字符估算普遍偏低，乘 1.3 更接近观感；设 `1` 恢复字面精确，设 `2` 更夸张 |
| `TOOL_DENIAL_RETRY` | 开 | 模型用散文否认自己能做到（"我没收到文件/无法访问/请提供内容"）且本轮声明了工具时，强制重试一次；`0` 关闭 |
| `TOOL_INTENT_RETRY` | 关 | 旧口径兜底（"说了要做却没动手"）。**默认关**：口径太宽，会把"你能执行 bash 吗"误判成该调未调，真的去跑测试命令 |
| `MAX_INPUT_CHARS` | `29500` | 单条消息（本轮最后一条用户消息）字符数预检，超限直接返回 413 `input_too_long`，不再把注定失败的请求送上上游；`0` 关闭预检。带工具时上游真实上限更低（见「单条消息字符上限」） |
| `MCLOUD_DUMP_SYS` | 关 | `1` 时把完整系统指令与正文落盘，便于核对提示词 |
| `MODS_DIRS` | 见代码 | 额外扫描的 mods 目录（冒号分隔） |
| `THINK_POLICY` | `auto` | `off` = 全局强制关闭（忽略请求档位）；`auto`（默认）按请求的档位决定 |
| `THINK_WHEN_UNSPECIFIED` | `off` | 客户端完全不传思考字段时是否思考；`on` 恢复“没传也思考”的旧行为 |
| `IMAGE_LAST_TURN_ONLY` | `1` | `0` 退回旧行为：历史图片每轮都重传 |
| `UPLOAD_CACHE_TTL_MS` | `21600000` | 上传结果（按内容 sha256）缓存时长，6 小时 |
| `INTENT_CARD_RETRIES` | `2` | 上游返回意图卡片时的重试次数 |
| `INTENT_CARD_DEFUSE` | 开 | `0` 关闭意图卡片改写重试 |
| `EMPTY_RETRIES` | `2` | 上游偶发「空回答」（finishReason=stop 但无正文）时的重试次数，用 `enableForceLlm` 绕过前置路由 |
| `MAX_UPSTREAM_TRIES` | `6` | **单个客户端请求**的上游调用总预算（含工具轮与三种重试）；耗尽返回 `retry_exhausted`。重试之间会退避（300ms 起、指数、带抖动） |
| `UPLOAD_CONCURRENCY` | `4` | 多附件并行上传的并发度（结果仍按原顺序回填） |
| `MODELS_CACHE_TTL_MS` | `60000` | `/v1/models` 上游列表/目录的缓存时长（`refreshUpstreamModels(force)` 会绕过） |
| `MODELS_BODY_TTL_MS` | `60000` | `/v1/models` 最终响应体的缓存时长（省掉组装+序列化的 43ms） |
| `MAX_INFLIGHT` | `8` | 同时在处理的上游请求上限，超出排队 |
| `REPEAT_CALL_LIMIT` | `3` | 同一工具 + 同一参数（键顺序无关）在同一任务内出现到第 N 次时**直接拦下**，防止长任务反复读同一个文件 |
| `MAX_QUEUE` | `32` | 排队上限，队满直接返回 429 |
| `MODEL_VERIFY_TTL_MS` | `300000` | 模型核对周期（核对接了缓存，开销已很小） |
| `UPSTREAM_TIMEOUT_MS` | `300000` | 对话请求整轮超时；客户端断开时也会立即中止上游 |
| `UPLOAD_TIMEOUT_MS` | `120000` | 云盘上传 / URL 抓取超时 |
| `API_TIMEOUT_MS` | `15000` | 模型配置类接口超时 |
| `AUTH_ALL` | 关 | `1` 时 `apiKey` 覆盖**所有**路由（含 `/health`、`/setup`），旧行为 |
| `AUTH_LOOPBACK_EXEMPT` | 开 | `0` 时本机回环请求也要 `apiKey`（默认豁免，只拦外部来源） |
| `AUTO_ATTACH_LOCAL` | 开 | `0` 关闭本地文件直传 |
| `LOCAL_ROOT` | 进程 cwd | 相对路径的解析根目录 |
| `LOCAL_FILE_MAX_BYTES` | `2097152` | 单文件直传上限（2MB） |

---

## 联网搜索已禁用

代理**不再请求云盘侧的联网搜索**：发给上游的请求体里显式传 `enableForceNetworkSearch: false`（2026-12-05 起）。
这里必须显式传 `false` 而不能省略——省略时上游会按**账号级** `networkSearchStatus` 决定，账号里开着搜索就照样会搜，等于没禁。
切模型时也不会去动账号级搜索开关，不会把你自己关掉的搜索悄悄打开。

因此模型**不具备实时信息能力**：问新闻、股价、天气这类问题，它只能基于训练数据回答，或者如实说不知道。

需要联网时，请用**客户端自己的搜索工具**：客户端在 `tools` 里声明了 `web_search` 时，代理会把它当普通工具，
按标准 `tool_calls` **委托给客户端执行**（它已不再是代理内置工具）；客户端没声明时，模型根本看不到这个工具。

---

## 已知限制

- **没有实时信息能力**：云盘侧联网搜索已显式关闭（见「联网搜索已禁用」），要实时信息请让客户端自己提供搜索工具。
- **上游没有原生 tools 协议**：调用靠文本标记，弱模型可能只描述不调用。代理会拒绝空参数并要求重出，但不保证 100%。
- **模型受账号白名单限制**：`/v1/models` 里列出的模型不一定都能切，切换失败会明确报错而不是静默降级。
- **令牌会过期**：通常几周，到期用 TokenCatcher 重新登录一次即可。
- **上下文窗口小**：部分模型仅 9000 字符，工具清单会占用可观预算，工具多时会被压缩成索引形式。
- **失忆循环防治**：长任务里模型容易反复读取同一文件。三重防线——规则层禁止重复、账本把重复项单列且不截断、硬拦截 `REPEAT_CALL_LIMIT`（默认 3，超限直接拦下并提示）。
- **工具批次不合法时不再掐断任务**：连续纠正失败会**降级为不带工具的文字回答**（说明已完成/障碍/下一步），而不是回一句"本批未执行"就结束。
- **失败不再伪装成正常结束**：按阶段分别处理，失败一定表现为错误，而不是"正常回答"：
  - **预读阶段**：上游首帧就是 `success:false` 时直接按错误返回——非流式 502，流式发结构化 `error` 帧 + `[DONE]`，错误文本不会流进正文；
  - **非流式**：正文为空且上游报错 → 502（超时 504），不再把 `[上游错误] …` 当正文返回；**正文非空**时仍把错误接在正文后（`\n\n[上游错误] …`，这是有意保留，方便看到已产出的部分结果）；
  - **流式**：上游业务错误改为发结构化 `error` 帧（`code: upstream_error` / `upstream_timeout`）+ `[DONE]`，**不再补 `finish_reason: 'stop'`**；已有正文时也不再静默丢弃错误；
  - **超时**：上游超时（`TimeoutError` / `AbortError`）统一返回 504（`code: upstream_timeout`），不再当 500；
  - 会话标题（machineTask）不会再被写成 `[上游错误] …`。
- **单条消息有字符上限**：本轮最后一条用户消息超过 `MAX_INPUT_CHARS`（默认 29500）直接返回 413 `input_too_long`；带工具时上游真实上限更低（实测无工具 ≈29,580、1 个工具 ≈28,750、5 个工具 ≈27,575），详见「单条消息字符上限」。
- **并发闸门**：超过 `MAX_INFLIGHT` 的请求排队，队满（`MAX_QUEUE`）返回 429 `rate_limit_error`，避免上游变慢时把进程拖垮。
- **进程级兜底**：`uncaughtException` / `unhandledRejection` / `server.on('error')` 会记录并以退出码 1 退出，交给 `start.sh` 重新拉起——比带坏状态继续服务安全，但需要你有重启手段（Termux 可用 `while true; do bash start.sh; sleep 2; done` 之类守护）。
- **上游偶发空回答**：同一请求实测会出现 `finishReason=stop` 但正文与思考全空（3 次里 0/0/正常），客户端表现为空白消息。代理识别后自动用 `enableForceLlm` 重试（`EMPTY_RETRIES` 默认 2），仍为空才返回明确错误。
- **上游有意图路由，会返回功能推荐卡片**：没有附件、语义上又指着一个本该在眼前的实体时（如「这张图片是什么？」），上游可能不回答而是返回「为您推荐以下功能」卡片（`outputCommand` 036「AI相机」/021 功能搜索兜底，正文与思考均为空）。代理检测后按顺序重试：句尾补「本轮没有附件」+ 截图→屏幕截图，再用 `enableForceLlm=true` 绕过前置路由；仍失败返回明确错误，而不是把卡片文案当回答。`INTENT_CARD_RETRIES` 默认 2，`INTENT_CARD_DEFUSE=0` 关闭。词表替换无效——同一句换个说法照样命中。

---

## 安全

- `config.json` 含账号与令牌，**已在 `.gitignore` 中，不要提交**
- `/admin/token` 能改上游凭据，务必设随机 `adminToken`，且不要把端口暴露到公网
- 局域网/公网可达时请设 `apiKey`（`config.json` 里加一项即可，或 `PROXY_KEY` 环境变量）：只护 OpenAI 面，取令牌的 `/setup` 不受影响，同机客户端默认免校验。**外部设备**（PC 上的 ChatBox、别的手机）必须填同一个 key；启好了看 `/health` 的 `authScope`/`authLoopbackExempt` 两个字段
- 本项目通过非公开接口访问上游，仅供个人学习与自用，请自行评估账号风险
- TokenCatcher 是 debug 签名 APK，只向 `127.0.0.1` 推送，不要改成本机以外的地址

---

## 目录结构

```
server.mjs                  主程序（单文件，约 4900 行，零 npm 依赖）
app-label.mjs               历史遗留：APK 解析（中文应用名 / 启动 Activity），已无任何代码引用，可删
start.sh                    Android/Termux 启动脚本
start.ps1 / start.cmd       Windows 启动脚本
config.example.json         配置模板
tools/token-catcher/        取令牌用的 WebView 壳（APK + 源码 + build.sh）
tools/tests/toolmark.test.mjs  工具标记流式判定回归（自带 mock 上游，无需账号）
```

---

## 发布

Release 页提供两个附件：

- `mc-loud-proxy-source.zip` — 全部源码
- `TokenCatcher.apk` — 手机端取令牌工具

解压后 `bash start.sh` 即可，无需 clone。

---

## 许可

本仓库暂未附带许可证文件，默认保留所有权利。如需二次分发或商用，请先联系作者。
