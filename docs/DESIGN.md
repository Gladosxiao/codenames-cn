# 设计文档（供其他 Agent Review、排障与优化）

> **阅读对象**：接手本项目的开发者或 AI Agent。目标是在不读完全部源码的情况下理解架构边界、状态不变量、安全模型与修改守则，并能安全地 review、修复或扩展。
>
> 文档与当前源码版本对应（v1.0.0，Node `>=18`，无框架原生 HTTP + SSE）。**修改代码后若改变了本文描述的契约或不变量，请同步更新本文。**

---

## 1. 设计目标与硬约束

1. **场景特定**：单机开服，电脑显示器做主持人控制台，投影仪做公开扩展屏，两台手机做红/蓝队长终端，所有人在同一局域网（或通过端口映射/frp 连入）。
2. **防泄密是第一优先级**：未翻开的卡牌身份绝不出现在公开端（`/screen` 与 `view=screen` SSE）的网络报文里，绝不仅仅靠 CSS `display:none` 或背面盖图隐藏。
3. **离线、零构建、开箱即用**：不依赖外部 CDN、在线字体、图片或音效文件；前端为纯静态 HTML/CSS/原生 JS，不需要 Webpack/Vite 构建。
4. **主持人能随时救场**：现场聚会永远有意料外（误触、说错线索、手机没电、规则争议）。后台必须能撤销、重做、代发线索、改单卡、暂停、强制结算，且救场动作本身也可撤销。
5. **弱网/重启不丢局**：SSE 断线自动重连，状态同步用**全量快照**而不是增量事件重放；服务重启后牌局、撤销栈、队长登录会话都能恢复。

---

## 2. 架构总览

```
┌───────────────────────────── 客户端（原生浏览器 JS，无框架） ─────────────────────────────┐
│  /console 电脑控制台        /screen 投影仪大屏        /captain 红/蓝队长手机               │
│  console.js                screen.js                 captain.js                         │
│  持有 cn_host Cookie       无 Cookie（公开）          持有 cn_cap Cookie（一队一个）        │
│        │                        │                          │                            │
│        │ POST /api/host/...     │ （只收不发动作）           │ POST /api/captain/...       │
│        │ GET /api/events?view=host                        GET /api/events?view=captain      │
│        │                        GET /api/events?view=screen  │                            │
└────────┼────────────────────────┼──────────────────────────┼────────────────────────────┘
         │ HTTP/1.1 + SSE（EventSource 自动重连 + POST 动作）
┌────────▼────────────────────────▼──────────────────────────▼────────────────────────────┐
│ server.js（node:http，单进程）                                                            │
│  - 路由分发、BASE_PATH 前缀剥离、尾斜杠规范化、静态文件路径穿越防护、256KB/2MB JSON body 限制 │
│  - Cookie 解析与 requireHost / requireCaptain 门禁；POST JSON Content-Type 要求防简单跨站表单 │
│  - qrcode-generator 生成二维码 SVG（模块矩阵合并为单条 <path>）                             │
└───────────────────────────────┬─────────────────────────────────────────────────────────┘
                                │ 同步调用（状态迁移无 await，事件循环内原子线性化）
┌───────────────────────────────▼─────────────────────────────────────────────────────────┐
│ src/service.js  GameService（有状态编排层）                                                │
│  - transact() 草稿副本事务：clone(game) -> fn(draft) -> 成功才提交 + rev+1                  │
│  - undoStack / redoStack（各上限 30），快照只含 GAMEPLAY_FIELDS                             │
│  - sessions Map（登录令牌）、loginAttempts Map（每 IP 5 分钟 20 次限流）                    │
│  - sseClients Map（每条连接记录 kind / team / sessionToken / ip / heartbeat）               │
│  - 单一 timerHandle（按 timer.endsAt 动态调度，每次变更后 syncTimer 重算）                  │
│  - 200ms 防抖原子落盘 + 20ms 防抖合并广播                                                  │
└───────────────┬──────────────────────────────┬───────────────────────────┬──────────────┘
                │ 纯函数变更 / 校验              │ 角色序列化                │ 词包抽取
┌───────────────▼───────────────┐  ┌────────────▼──────────────┐  ┌────────▼──────────────┐
│ src/engine.js                 │  │ serializeState(viewer)    │  │ src/words.js WordBank │
│ 无 IO、无 setTimeout、不改全局 │  │ public / captain / host   │  │ data/words/*.json     │
│ 所有规则与错误码 GameError    │  │ 白名单字段输出            │  │ 权重配额混合+去重补齐 │
└───────────────────────────────┘  └───────────────────────────┘  └───────────────────────┘
                                │ 持久化（writeJsonAtomic 先写临时文件再 rename）
        ┌───────────────────────┴────────────────────────┐
        │ config.json（密码、hostKey、端口）              │
        │ data/runtime/state.json（game、undo、redo、sessions）│
        └────────────────────────────────────────────────┘
```

**为什么用 SSE + POST 而不是 WebSocket？**
- 手机端只需服务端单向推送牌面，客户端动作都是离散低频点击；原生 `EventSource` 自带断线重连与 `Last-Event-ID` 支持，且兼容反向代理与普通 HTTP 穿透（无需处理 `Upgrade` 头或 Ping/Pong 帧协议）。
- SSE 路由设置了 `X-Accel-Buffering: no`，每 15 秒发 `: ping <ts>\n\n` 注释心跳防 NAT/代理空闲断连。
- 动作通过 POST 返回 `{ok:true, ..., state: 最新状态}`，客户端**立刻**应用响应里的 `state`，不必等 SSE 绕一圈；SSE 随后广播相同 `rev` 的快照会被幂等合并。

---

## 3. 目录与模块职责（以及「不该做什么」）

| 文件 | 职责 | 禁止 / 注意 |
| --- | --- | --- |
| `server.js` | HTTP 协议、路由、Cookie 签发、SSE 建立、二维码、进程启停与优雅退出 | **不写游戏规则逻辑**；不要往 `buildLinks()` 里塞 `hostKey` 或密码（`buildLinks` 被公开接口 `/api/public/links` 调用！） |
| `src/engine.js` | 牌局创建、线索合法性、翻牌与胜负、暂停、计时器纯函数计算、标签、快照提取/恢复、`serializeState` | 纯函数模块：**不访问 `fs`、不 `setTimeout`、不读 `process.env`**（时间通过参数 `now` 或默认 `Date.now()` 传入，方便单测）；`require('./src/engine')` 不依赖 service |
| `src/service.js` | 事务执行、undo/redo、会话签发与吊销、登录限流、SSE 客户端生命周期、计时器句柄调度、落盘、Host/Captain Action 分发 | 新动作入口要么走 `transact()`，要么明确为什么可以直接改（例如 `undo` 特殊保留 history）；不要在动作里直接写密码以外的非白名单对象合并 |
| `src/words.js` | 扫描 `data/words/*.json`、容错隔离坏文件、权重混合算法、`custom.json` 保存、预设配比 | 不因单个 JSON 损坏而让整个进程启动失败（记录到 `this.errors` 给控制台展示） |
| `src/config.js` | `config.json` 首次生成随机密码、`--port`/`PORT`/`BASE_PATH` 等环境/CLI 覆盖、字段合法性校验 | 修改后写回 `config.json`；红蓝密码必须不同 |
| `src/util.js` | `GameError`、`safeEqual`（时序安全比较）、`hashToken`、`randomHex`、原子写 JSON、`createRng`（xmur3 + mulberry32）、网卡 IPv4 列表 | `writeJsonAtomic` 是所有配置/存档写入的唯一入口，别直接 `writeFileSync` 正式文件 |
| `public/js/common.js` | `window.CN` 工具库：相对路径 API 封装、`connectSSE`、WebAudio 合成音效、`buildCard`/`renderBoard`、确认弹窗、Toast、彩带、剪贴板兼容 | **卡片 DOM 只渲染传入字段**；不要在这里保存任何全局密钥状态；`card.word` 必须用 `textContent` 防止自定义词 XSS |
| `public/js/{console,screen,captain,index}.js` | 各页视图渲染与本地交互状态 | 页面切换视图时不能泄漏上一角色的数据；不要用外部脚本 |

---

## 4. 核心状态模型（内存中的 `game` 对象）

### 4.1 顶层字段表

| 字段 | 类型 | 说明与不变量 |
| --- | --- | --- |
| `version` | `1` | 状态 schema 版本，持久化加载时校验 `version` 相关字段结构（目前只强校验 `cards.length===25`） |
| `rev` | `int` | 每次成功提交状态迁移 **严格 +1**（含 undo/redo/恢复备份），是客户端拒绝乱序快照的依据 |
| `seq` | `int` | 内部事件序号，每次写 `history`、`auditLog`、`lastSignal` 单调 +1；仅用于信号去重与日志 ID，允许回滚撤销后不回退 |
| `phase` | `'playing' \| 'over'` | 本局是否结束；结束后公开端也返回全部颜色供复盘 |
| `winner` | `'red' \| 'blue' \| null` | 获胜方 |
| `winReason` | `'allFound' \| 'assassin' \| 'manual' \| null` | 获胜原因 |
| `turn` | `'red' \| 'blue'` | 当前行动队伍 |
| `startingTeam` | `'red' \| 'blue'` | 本局先手队（对应 9 词队） |
| `turnStage` | `'clue' \| 'guess'` | `clue` = 等待发线索；`guess` = 已发线索队员猜测中 |
| `clue` | `null \| {word, number, unlimited, team, createdAt}` | `unlimited=true` 时 `number` 存 `-1`（JSON 不存 `Infinity`） |
| `guessesMade` | `int` | 本线索下已猜次数（正常流程下猜错即结束回合，因此计数等于本回合猜中己方词的次数） |
| `maxGuesses` | `int \| null` | **本回合最多可猜次数；`null` 表示无限（∞）**。有限值恒 `>= 1` |
| `cards` | `Card[25]` | 固定长度 25，索引 `0..24` 即 `card.index` |
| `initialCounts` | `{red:int, blue:int}` | 开局分配的颜色总数（默认 `{red:9,blue:8}` 或 `{red:8,blue:9}`），公开端剩余数只根据它和**已翻牌**计算 |
| `score` | `{red:int, blue:int}` | **跨局累计胜场**，开新局保留；结算一次加 1 分，靠 `scoreRecorded` 防重复加分 |
| `scoreRecorded` / `lastAwardedWinner` | `bool` / `team\|null` | 本局是否已经加过胜场、加给了谁（盖回卡牌/取消结算回退时减回这一分） |
| `round` / `gamesFinished` | `int` | 第几局（`newGame` 时 +1）与已结算完成局数 |
| `paused` | `bool` | 暂停标志：为 `true` 时队长所有动作被拒绝，计时器冻结 |
| `resumeTimerOnUnpause` | `bool` | 暂停前计时器正在跑且剩余时间 >0 时置真，恢复时自动重启倒计时 |
| `lastRevealedIndex` | `int \| null` | 最近翻开的牌索引（用于高亮/调试）；换回合重置为 `null` |
| `timer` | `Timer` | 见 4.3 |
| `settings` | `Settings` | 规则/显示/词包开关集合，见 4.4 |
| `packMix` | `{[packId]: mix}` | 下一局词包配比（与牌局解耦，改它不影响当前 25 张卡） |
| `bannedWords` | `string[]` | 下一局抽词禁用词列表 |
| `packStats` | `Array<{id,name,mix,target,picked}>` | 本局 25 词各自由哪个词包抽出的统计（仅 host 可见） |
| `keySeed` | `string` | 本局词与密钥的 PRNG 种子，**只有 host 视图能拿到**（泄露种子可被重算布局） |
| `notice` | `string` | 投影顶部公告文字（最长 100 字，空串不显示） |
| `lastSignal` | `{seq, kind, ts, ...}` | 一次性表现信号（音效/动画），客户端按 `seq` 去重播放，**字段只能含公开信息** |
| `history` | `Array`（上限 120） | **公开安全**的事件文本（广播给所有角色！），严禁写入未翻牌颜色或密码 |
| `auditLog` | `Array`（上限 300） | **仅 host 可见**的审计日志（改色、登录失败 IP、呼叫裁判、修改密码记录等） |

### 4.2 `Card` 字段

```js
{
  index: 0,               // 0..24，位置索引
  word: '苹果',
  role: 'red',            // 真实身份：'red' | 'blue' | 'neutral' | 'assassin'（内存中始终存在）
  revealed: false,        // 是否已被正式翻开（注意：结算亮底或演示亮底不会改这个字段！）
  revealedAt: null,       // 翻开时间戳 ms
  revealedBy: null,       // 'host(red)' | 'red' | 'blue' 等来源标记（仅 host 视图返回）
  tags: []                // 讨论标记数组，元素为 'red' 和/或 'blue'
}
```

> **`revealed` 与 `color` 的区别是理解全系统的关键**：
> - `revealed` 是**物理上有没有被翻牌**的动作状态，只由 `revealCard` 置 `true`、由 `unreveal` / undo 恢复 `false`。
> - 序列化后的 `color` 是**当前这个观看者被允许看到的颜色**。公开端在 `phase==='over'`（复盘）或 `showKeyOnScreen===true`（演示）时也会下发 `color`，此时前端靠 `card.revealed === false` 把它渲染成 `.is-postgame`（虚线框复盘样式）或 `.is-key-preview`（演示描边框样式），而不会伪装成已经翻开的牌。
> - 这样设计让「开启一下演示再关掉」或「盖回卡牌」完全无损恢复真实牌局状态。

### 4.3 `Timer` 模型与不变量

```js
timer = {
  durationSec: 90,     // 本轮设定的总秒数（用于进度条比例）
  running: false,      // 是否正在倒计时
  endsAt: null,        // running=true 时：到期的 epoch 毫秒数
  remainingMs: 90000,  // running=false 时：冻结/剩余的毫秒数；running=true 时也同步维护便于读数
  timedOut: false      // 是否发生过超时归零（用于界面红屏闪烁提示）
}
```

**必须维护的不变量（Review 重点检查）**：
1. `timer.running === true` ⟹ `game.paused === false` 且 `timer.endsAt !== null`。引擎 `setTimer('start')` 在暂停时会抛 `PAUSED`，`setPaused(true)` 会把运行中的计时器转为冻结并记录 `resumeTimerOnUnpause=true`。
2. 客户端显示剩余时间用 `endsAt - (Date.now() + clockOffset)`（`clockOffset = state.serverTime - 本机收到时 Date.now()`），显示秒数用 `Math.ceil(ms / 1000)`，避免最后 0.9 秒提前显示 `00:00`。**不能每 200ms 重绘整个牌面**，只更新计时器 DOM 文本与进度条宽度。
3. `syncTimer()` 负责把内存里的 `timer` 与进程唯一的 `this.timerHandle` 对齐：先 `clearTimeout`，若 `running && endsAt != null && !paused` 则按 `endsAt - Date.now()` 重新注册（`delay + 15ms` 防提前几毫秒触发）。定时器回调里若发现 `endsAt > now` 会重新排程而不是误判到期。
4. 服务重启恢复时，如果计时器在停机期间已经到期：只把 `timedOut` 置真并停表，**不自动换回合**（避免重启回来后莫名其妙轮到对手）；运行期自然到期才按 `settings.timerAutoEndTurn` 决定是否自动换回合。
5. `expireTimerIfNeeded` 若触发自动换回合，调用 `endTurnInternal(..., emitSignalFlag=false)`，**保留 `kind:'timeout'` 信号不被 `turn` 信号覆盖**（同理 `revealCard` 引发换回合时保留翻牌/刺客/胜利信号，客户端根据 `turnEnded` 附加播放换回合提示音）。

### 4.4 `Settings` 默认值与作用域

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `allowExtraGuess` | `true` | 有限线索的可猜上限 = `max(1, number + 1)`；关闭则 `max(1, number)`（因此 0 线索始终至少允许 1 次猜测） |
| `allowZeroClue` | `true` | 是否允许数字 0 |
| `strictClue` | `'standard'` | `loose` 只查非空/数字；`standard` 禁与未翻词归一化后相同、字面包含仅警告；`strict` 包含也报错。`force=true`（仅 host）可跳过全部报错 |
| `captainSeesAllKey` | `true` | `true` 队长看完整 25 格底牌；`false` 队长只看本队未翻牌 + 已翻牌（非标准玩法开关） |
| `allowCaptainReveal` | `false` | 是否允许队长手机翻牌（服务端强校验！默认队长发 reveal 请求返回 403 `CAPTAIN_REVEAL_DISABLED`） |
| `allowCaptainTag` | `true` | 是否允许队长手机打标签（host 打标签不受此开关限制） |
| `timerSeconds` | `90` | 默认倒计时秒数（5～3600） |
| `autoStartTimerOnClue` | `true` | 发线索时自动重置并开始倒计时 |
| `autoStartTimerOnTurn` | `false` | 回合切换/开局时立即开始倒计时（想线索阶段也计时） |
| `timerAutoEndTurn` | `false` | 倒计时归零且在 `guess` 阶段时自动结束回合 |
| `colorblind` | `false` | 公开端已公开颜色的牌角是否显示色盲符号（红● 蓝▲ 平民■ 刺客✕） |
| `soundEnabled` | `true` | 投影大屏音效总开关（手机端只在自己回合开始时播轻提示音，由手机本地 localStorage `cn_cap_sound` 控制） |
| `screenTheme` | `'dark'` | 投影背景 `dark` / `light` |
| `fontScale` | `1` | 投影字号倍率（0.8～1.5，UI 按钮给 `1 / 1.15 / 1.3`） |
| `showKeyOnScreen` | `false` | 投影演示公开全部底牌颜色；打开时投影顶部显示红色常驻警告条 |
| `startTeamMode` | `'random'` | 下一局先手：`random` / `red` / `blue` / `alternate`（轮流） |
| `autoAwardScore` | `true` | 结算时是否自动累加胜场 |
| `publicUrl` | `''` | 端口映射/内网穿透外部根地址（例如 `http://nas.example.com:18080`），存进 game.settings，不含 `basePath`（拼接时自动加 `config.basePath`） |
| `quickRevealHost` | `true` | **当前未在 UI 使用的保留字段**（控制台目前直接在 guess 阶段单击即翻、`clue` 阶段弹确认，体验已等价快速翻牌；Review 时可决定清理或接入） |

设置校验统一走 `engine.sanitizeSettingsPatch(current, patch)`：只遍历白名单键并做类型/枚举/范围校验，**不拷贝任意传入键**（天然免疫 `__proto__` 原型污染）。

---

## 5. 游戏状态机与规则细节

### 5.1 迁移流程

```
开局 createGame(mode)
   │
   ▼
[turn=T0, turnStage='clue']  ◄────────────────────────────────────────────┐
   │                                                                      │
   │ giveClue（T0 队长本人，或 host 指定 team / 修正）                       │ endTurn / forceTurn / unreveal 后手动
   ▼                                                                      │ 或 timer 超时（timerAutoEndTurn）或
[turnStage='guess', clue={...}, guessesMade=0]                            │ revealCard 导致换回合
   │                                                                      │ (endTurnInternal 把 turn 设为对方或指定队、
   │ revealCard（host 或满足条件的当前回合队长）                            │  clue=null, guessesMade=0, 清全部 tags、
   ├─ card.role === 'assassin' ──────────► [phase='over', winner=other(turn), winReason='assassin', 记胜场]
   │                                                                     │
   ├─ 翻后未翻的红或蓝数量为 0 ──────────► [phase='over', winner=被翻完那队, winReason='allFound', 记胜场]
   │   （注意：即使翻的是对方最后一张词，也是对方获胜！）                       │
   │                                                                     │
   ├─ card.role === turn（己方） ── guessesMade+1 ──┬─ 未达 maxGuesses：留在本状态，继续猜
   │                                             └─ 达到 maxGuesses：endTurnInternal ─────┘
   │
   └─ card.role 为 neutral 或对方颜色 ── endTurnInternal ──────────────────┘

[phase='over'] --(host newGame)--> [新一局 playing, round+1, score 保留]
[phase='over'] --(host forceOutcome null 或 unreveal)--> [回到 playing，撤销对应胜场]
```

**细节确认**：
- 胜负判定在**非己方继续判断之前**先检查双方是否还有未翻牌：只要某方所有该色牌已 `revealed=true` 即胜。标准牌局下等价于 `initialCounts` 被翻完；即使 host 用 `setCardRole` 中途改过牌色也能按实际牌局正确结算。
- 一局一次提交只翻一张牌，因此 `red` 和 `blue` 同时归零在物理上不可能；代码仍做了兜底。
- `forceOutcome` 手动改判胜者时，若之前已给另一方记过分会先减回再按新胜者加分，保证胜场不乱跳。

### 5.2 线索文本规范化

- 去控制字符、去全部空白、最长 24 字符（显示）/ 20 字符（建议上限）。
- `normalizeWord`（`src/util.js`）：去空格、去 Unicode 标点 `\p{P}` 与符号 `\p{S}`、转小写，再和未翻词比较，防止「苹 果」绕过「苹果」检查。
- 已翻开的词（`revealed=true`）不参与撞词检查，因为经典规则里盖住的词可以再次当线索。
- 警告（`warnings`）不拦截提交，错误（`errors`）在无 `force` 时抛 `GameError(400, 'INVALID_CLUE', check)`。

---

## 6. 安全模型与角色序列化（Review 最高优先级）

### 6.1 三种 Cookie 与权限矩阵

| Cookie | 值 | 有效期与属性 | 权限 |
| --- | --- | --- | --- |
| `cn_host` | `sha256('cn-host-v1:' + hostKey + ':' + hostPassword)` | 7 天，`HttpOnly; SameSite=Lax; Path=<base>/` | 全部 `/api/host/*`、`/api/events?view=host`、`/console?key=` 兑换 |
| `cn_cap` | 登录时 `crypto.randomBytes(24).toString('hex')` 随机令牌，服务端存 `sessions` Map | 7 天，`HttpOnly; SameSite=Lax; Path=<base>/` | `/api/captain/*` 中除 login 外的接口、`/api/events?view=captain`，且令牌自带 `session.team` |
| 无 | — | — | `/screen`、公开 SSE、公开 links/health、静态文件与页面 HTML（HTML 本身不含状态） |

关键安全设计：
1. **不因为 `127.0.0.1` 来源就免密**：本机 frp / Nginx 转发的外部请求在 Node 看来也是来自 `127.0.0.1`。`host` 权限完全由 `cn_host` Cookie 决定，避免端口映射后控制台裸奔。
2. **`?key=` 只在服务端 302 兑换**：`GET /console?key=<hostKey>` 验证通过 → 302 到干净路径 `/console` 并在响应头 `Set-Cookie` 写 `cn_host`，`hostKey` 不进入页面脚本、不留在浏览器地址栏历史里。前端启动时也会 `history.replaceState` 清掉任何残留 query。
3. **`cn_host` 与密码/hostKey 绑定**：修改 `hostPassword` 或重生成 `hostKey` 会自动使旧 `cn_host` 哈希失效（同时返回新 Cookie 给当前请求者，本机控制台无感续期）。
4. **改密码默认吊销旧会话**：`changePassword`（`revoke !== false`）会删除该队所有 `sessions`，并遍历 `sseClients` 对对应队长连接先发 `event: kicked` 再 `res.end()`。客户端收到 `kicked` 或探测到 401 会立即退回密码输入页，并在 `showLogin()` / `showHostLogin()` 中同时把 `state` 置空、清空 `#capBoard` / `#hostBoard` 的全部子节点和输入框残留——**不只是 CSS 隐藏，连 DOM 里也不留缓存底牌**（已有 E2E 断言被踢后 `#capBoard .cn-card` 数量为 0）。
5. **权限不可通过 query 参数提权**：`/api/events?view=host` 没 `cn_host` 就 401，`view=captain` 没 `cn_cap` 就 401，**绝不回退成其他角色数据**。相反地，已登录队长主动请求 `view=screen` 只会得到公开数据。
6. **登录限流**：同一 IP 5 分钟内最多 20 次密码错误（队长和控制台分开计数键，host 用 `host:<ip>` 前缀），超限返回 `429 RATE_LIMITED`；登录成功清空该 IP 计数。失败日志写进 `auditLog`（含 IP，**绝不记录对方提交的密码内容**）。
7. **时序安全比较**：密码与 token 比较统一用 `crypto.timingSafeEqual`（`util.safeEqual`）。
8. **CSRF 与 CORS**：不发送任何 `Access-Control-Allow-Origin` 头（跨源网页无法读取响应）；Cookie `SameSite=Lax` 阻止跨站 POST 携带 Cookie；所有修改接口仅接受 `POST`（无 GET 改状态接口！参考项目 `koosvary/codenames` 有 `/endTurn` GET 接口的坏习惯，这里明确避免）。所有 JSON body 接口强制解析 JSON，表单 `text/plain` 无法构造合法对象。
9. **静态文件防目录穿越**：`serveStatic` 将请求路径 `path.resolve(publicDir, rel)` 后强制检查等于 `publicDir` 或以 `publicDir + path.sep` 开头。HTML 响应带 `X-Frame-Options: SAMEORIGIN` 与 `X-Frame-Options` / `Referrer-Policy: no-referrer`（HTTPS 下 `window.isSecureContext` 时剪贴板用 `navigator.clipboard`，HTTP 局域网降级用隐藏 `textarea` + `execCommand('copy')`）。
10. **XSS 防护**：所有卡牌文字、线索、公告、日志在前端用 `textContent` 或 `escapeHtml` 转义；二维码 SVG 只包含服务端计算的数字坐标 `<path>`，不含文本插值。

### 6.2 各角色序列化结果（`engine.serializeState`）

| 字段 | `public`（投影/公开 SSE） | `captain`（对应队 Cookie） | `host`（控制台 Cookie） |
| --- | --- | --- | --- |
| `cards[i]` | `{index, word, color, revealed, tags, lastRevealed}`，**无 `role`**；未公开时 `color=null` | `{index, word, color, revealed, tags, lastRevealed}`，无 `role`；默认 `color=role` 全量，关 `captainSeesAllKey` 后非本队未翻牌 `color=null` | `{index, word, role, color, revealed, revealedBy, tags, lastRevealed}` |
| 未公开颜色的牌在 DOM 中的类 | `.cn-card`（米色纸牌），不含 `c-red`/`c-blue`/`rb-red` 等 | 队长有权看到的按 `c-<color>` 渲染 | 按完整颜色渲染 |
| 色盲符号 `.card-cb` | 仅在该牌 `color` 已下发时渲染 | 同左 | 同左 |
| `settings` | 仅 `PUBLIC_SETTING_KEYS`（colorblind, soundEnabled, screenTheme, fontScale, showKeyOnScreen, allowCaptainTag） | 公开键 + `allowCaptainReveal`, `captainSeesAllKey` | 完整 `game.settings`（也不含密码！密码只在 bootstrap 与改密接口响应里单独给 host） |
| `keySeed` / `packStats` / `bannedWords` | **无** | **无** | **有** |
| `history` | 最近 30 条公开安全文本 | 最近 30 条 | 最近 100 条 |
| `auditLog` / `undoPreview` / `diagnostics` / `meta` | **无** | **无** | **有**（`meta.captainPresence` 含在线设备 IP 列表，仅 host） |
| `captainOnline` | `{red:bool, blue:bool}`（仅布尔，不泄露 IP） | 同左 | 同左（完整详情另在 `meta.captainPresence`） |
| `remaining` | `initialCounts[color] - revealedCount(color)`（`>=0`） | 同公式 | 同公式 |

**`remaining` 为什么用 `initialCounts` 减已翻数量，而不直接数未翻牌？**
因为如果后台用 `setCardRole` 把未翻的牌改色，直接数 `role==='red' && !revealed` 会让投影的「剩余特工」瞬间变化，等于向全场泄露「你刚改过身份了」。用开局 `initialCounts` 减去**已公开翻开**的颜色数，公开数字只随公开翻牌事件变化，与现实发牌逻辑一致。真实未翻各角色数量在 `diagnostics.roleUnrevealed` 单独给 host 查看。

---

## 7. 事务、撤销/重做与并发一致性

### 7.1 草稿副本事务（`service.transact`）

```js
transact(label, actor, fn, { snapshot = true, clearRedo = true } = {}) {
  const draft = clone(this.game);      // JSON 深拷贝，开销约 <1ms（25 张小对象）
  const result = fn(draft);            // 抛错时 this.game 与 undoStack 完全没动！
  draft.updatedAt = Date.now();
  draft.rev = (Number(this.game.rev) || 0) + 1;
  if (snapshot) this.pushUndoSnapshot(label, actor);  // 快照取自「旧 this.game」
  if (clearRedo) this.redoStack = [];
  this.game = draft;
  this.afterCommit(actor);             // syncTimer() + scheduleSave() + scheduleBroadcast()
  return result || {};
}
```

- 除 `startFreshGame`（先在候选副本 `buildInitialGame` 上完成词包抽样，抽样不足 25 词抛错时原牌局不动）和 `undo`/`redo`（特殊保留 history/seq）外，所有改变 `game` 的入口都应走 `transact`。
- `service.captainAction` 与 `service.hostAction` 内部没有任何 `await`：从 `readJsonBody` 解析完成后进入状态迁移到提交结束都在同一个事件循环 tick 内同步完成，**天然线性化、无锁竞争**。不同 HTTP 连接同时发来请求也按到达顺序逐个原子执行。

### 7.2 撤销 / 重做语义

- **快照内容**：只包含 `engine.GAMEPLAY_FIELDS` 列出的牌局字段（`cards`, `clue`, `turn`, `turnStage`, `phase`, `winner`, `score`, `timer`, `paused`, `round`, `initialCounts`, `packStats`, `keySeed` 等）。
- **刻意不包含**：`settings`、`packMix`、`bannedWords`、`notice`、`history`、`auditLog`、`rev`、`seq`。
  - 这样「翻错一张牌 → 主持人顺手去面板把背景调亮 → 点撤销」**只会撤回那张牌，不会把刚调好的显示设置也退回去**。
- `undo`：
  1. 弹栈 `entry = undoStack.pop()`；
  2. 把当前 gameplay 快照压入 `redoStack`；
  3. `applySnapshot` 到当前 `game`（先保存当前 `history`、`auditLog`、`seq` 再恢复回去，保证历史日志连续不被截断）；
  4. 追加一条公开安全日志 `已撤销：<label>`（其中 `entry.label` 是动作描述如「控制台翻牌」，**不含未翻牌身份**；注意 `setCardRole` 的 label 固定为「控制台修改卡牌身份」，旧/新颜色只写进 host-only 的 `auditLog`，安全！）；
  5. `game.rev += 1` 并 `afterCommit`（因此撤销后 rev 依然大于撤销前，客户端不会拒绝撤销快照）。
- 容量：`undoStack` 和 `redoStack` 各上限 30，且都持久化到 `state.json`。
- 哪些操作记录快照（`snapshot:true`）：翻牌、盖回、改身份、发/改线索、结束回合、强制换队、开新局、暂停切换、判胜负、加分/清分、恢复备份前、清空标签、计时器到期事件本身。
- 哪些操作**不**记录快照（`snapshot:false`）：打标签、计时器手动微调（避免频繁点 +30s 把玩家撤销翻牌的栈顶淹没；但注意卡牌撤销会顺带恢复当时的 timer 状态，见 12 节已知取舍）、设置修改、公告、自定义词保存。

---

## 8. 实时同步协议（SSE + POST 幂等）

### 8.1 SSE 消息格式

响应头：
```
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no
```
首帧写入 `retry: 3000\n: connected\n\n`（告诉浏览器重连间隔 3 秒，注释行不触发事件），紧接着由 `addSseClient` 发送该连接的第一份全量快照：

```
event: state
id: 42
data: {"version":1,"rev":42,"cards":[...],...}

```
- 心跳：每 15 秒 `: ping <timestamp>\n\n`（注释行，浏览器原生忽略，同时 `touchSession` 更新会话活跃时间）。
- 吊销会话：先发 `event: kicked\ndata: {"reason":"session_revoked"}\n\n` 再关闭连接。
- 广播节流：`scheduleBroadcast` 20ms 合并同 tick 内多次状态变更，四种角色 payload（`host`、`captain:red`、`captain:blue`、`public`）**各序列化一次**分发给对应连接，避免 10 台观众设备就 JSON.stringify 10 次。

### 8.2 客户端应用规则与信号去重

- 每个页面维护 `lastRev` 与 `lastSignalSeq`：
  - 收到 `s.rev < lastRev` 直接丢弃（防止 POST 响应与 SSE 乱序回写旧状态）。
  - `s.rev === lastRev` 不跳过——幂等渲染开销很小，且确保新打开 SSE 时拿到初始状态一定渲染。
- `lastSignal` 播放规则：首次加载只记录 `lastSignalSeq` 不播音效/不撒彩带（防止刷新页面重播刺客和胜利特效）；之后仅当 `sig.seq > lastSignalSeq` 时播放一次，并更新 `lastSignalSeq`。
- 队长页的**防打断设计**：`#clueWordInput`、`#clueNumInput`、`#numChips` 等表单元素在 HTML 中**一次性静态存在**，SSE 只切换 5 个互斥区块（`ccOver/ccPaused/ccForm/ccGuess/ccWaiting`）的 `.hidden` 类和纯文本标签，**绝不替换输入框 outerHTML**，因此队员在手机上打字时即使收到广播也不会丢焦点或清空内容。
- 控制台同理：
  - 文本编辑区（`bannedWordsInput`、`customWordsInput`、`noticeInput`、`setPublicUrl`）维护 `dirty.*` 脏标记和 `document.activeElement` 检查，用户未保存的输入不会被后台广播冲掉。
  - `<select>` 同步时检查 `document.activeElement !== sel`，用户正展开下拉框时不重设值。
  - `packList` DOM 只在词包列表增删（bootstrap / 重载 / 保存自定义词）时重建，普通状态广播只更新每个 `<select>` 的值和卡片高亮类。

---

## 9. 词包系统与混合算法

### 9.1 文件格式与加载

- `WordBank` 启动与调用 `reload()` 时扫描 `data/words/*.json`。
- 支持两种 JSON：
  1. 对象 `{id?, name?, badge?, category?, adult?, defaultMix?, description?, words: [...]}`；
  2. 纯字符串数组 `["词1", "词2"]`（此时以文件名去 `.json` 作为 id）。
- 读取时去掉 UTF-8 BOM；单词 trim 后去掉内部所有空白与控制字符，长度 1～16 字，包内大小写不敏感去重。
- `id` 必须匹配 `/^[a-zA-Z0-9_-]+$/`；重复 `id` 后者忽略并记入 `this.errors`；单个文件 JSON 解析失败只记入 `this.errors`，不中断其它词包加载。
- 排序规则：`official-zh` 永远第一，`custom` 永远最后，其余按 `CATEGORY_ORDER`（core, life, pop, culture, custom, adult）再按中文名排序，保证 UI 顺序稳定。

### 9.2 配比权重与最大余数配额算法

`MIX_WEIGHTS = { off: 0, few: 0.5, some: 1, add: 2, many: 4 }`（概念参考官方 many/some/few/add，但配额算法自研为确定性的最大余数法）。

`selectWords(packMix, bannedWords, seed, count=25)`：
1. `buildPools` 过滤 `off` 与过滤掉 `bannedWords`（大小写不敏感）后为空的词包。
2. 若开启词池去重后总词数 `< count`，抛 `GameError(400, 'INSUFFICIENT_WORDS')`，错误 `details` 带 `preview`（前端可展示具体缺多少）。
3. `totalWeight = Σ pool.weight`。对每个池计算精确期望配额 `exact_i = count * weight_i / totalWeight`，先取 `floor(exact_i)`，剩余名额按小数部分 `frac` 从大到小依次 +1（**最大余数法**，保证配额之和严格等于 25 且权重比例最接近理论值）。
4. 每个池用同一个 `createRng(seed)` 洗牌，按配额顺序抽取未在全局 `pickedKeys` 出现过的词（避免跨池重叠词占用名额导致缺词），没抽中的放入 `leftovers`。
5. 若因跨池去重导致总数不足 25，从洗乱后的 `leftovers` 再补齐；极端情况下仍不足则遍历全部池剩余词兜底。
6. 返回前最后 `rng.shuffle` 一次 25 词，返回 `{words, seed, packStats}`。整个抽取只用种子 PRNG，**同一种子 + 同一词池版本结果可完全复现**。

### 9.3 官方词包与版权边界

- `data/words/official-zh.json` 在 `.gitignore` 中，不入 Git 仓库；版权归属 CGE（见 `NOTICE.md`）。
- `WordBank.defaultPackMix()` 检测 `official-zh` 不存在时自动退回 `classic-plus: 'add'`，`presetMix('official')` 也做了同样回退，因此**干净克隆无需任何配置开箱就能玩**（已有测试覆盖）。
- `tools/fetch-official-pack.js` 通过系统 `curl` 抓取（避开 Node 在企业代理下根证书链报错的问题），从首页 `<script>` 出发做深度 ≤5、上限 200 个 URL 的 BFS（并发 6、单 URL 带 1 次重试），用正则匹配 `模块号,参数=>{...["static/chunks/..."]}` 精确定位中文词包 chunk（不会误命中 `id:()=>69203,module:`），解析 `行动代号:[...]` 并校验词数 `>=100` 防 HTML 错误页误判。

---

## 10. HTTP 与 SSE API 契约速查

以下路径均以 `{BASE_PATH}` 为前缀（默认空前缀，下面省略前缀书写）。错误响应统一为：
```json
{ "ok": false, "code": "ERROR_CODE", "error": "中文可读错误信息", "details": null }
```
POST 成功响应都包含 `{ "ok": true, ...动作返回值, state: 当前请求者角色的最新完整状态 }`，前端可直接 `applyState(res.state)` 实现零等待刷新。

### 10.1 页面与公共接口

| 方法 / 路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /` 或 `/index.html` | 无 | 角色导航页 |
| `GET /screen`、`/captain`、`/console` | 页面 HTML 公开 | `/console?key=<hostKey>` 正确时 302 到 `/console` 并种 `cn_host` Cookie；带尾斜杠的页面路径 302 去尾斜杠 |
| `GET /api/health` | 无 | `{ok, app, rev, round, phase, uptimeSec, serverTime}`，用于手机/端口映射连通性自测 |
| `GET /api/public/links` | 无 | 局域网地址列表、拼接后的各端路径、二维码 SVG（不含密码或 hostKey） |
| `GET /api/events?view=screen\|host\|captain` | 按 view 校验 | SSE 流，连接即发全量 `state`；`view` 默认 `'screen'` |

### 10.2 队长接口（Cookie `cn_cap`）

| 方法 / 路径 | 请求 JSON | 关键校验与错误码 |
| --- | --- | --- |
| `POST /api/captain/login` | `{team:'red'\|'blue', password}` | 限流 429 `RATE_LIMITED`；错密码 401 `BAD_PASSWORD`；成功种 Cookie 并返回该队 `state` |
| `POST /api/captain/logout` | `{}` | 删除当前令牌并清 Cookie |
| `GET /api/captain/state` | — | 401 `CAPTAIN_AUTH_REQUIRED` |
| `POST /api/captain/validateClue` | `{word, number, unlimited}` | 只校验不修改，返回 `{ok, check:{valid,word,number,unlimited,errors,warnings}}` |
| `POST /api/captain/clue` | `{word, number, unlimited}` | 必须本人队回合（403 `NOT_YOUR_TURN`）、未暂停（409 `PAUSED`）、未发过线索（409 `CLUE_ALREADY_GIVEN`）、线索合法（400 `INVALID_CLUE`） |
| `POST /api/captain/tag` | `{index}` | 401 未登录；403 `TAG_DISABLED`（若关闭）；只能切换 `session.team` 自己的标签，碰不到对方标签 |
| `POST /api/captain/reveal` | `{index}` | 默认 403 `CAPTAIN_REVEAL_DISABLED`；开启后仍需本队回合 + `guess` 阶段（409 `BEFORE_CLUE`） |
| `POST /api/captain/endTurn` | `{}` | 本队回合 + `guess` 阶段（未发线索报 409 `NO_CLUE_YET`） |
| `POST /api/captain/help` | `{}` | 写 `auditLog` + 发 `lastSignal.kind='captainHelp'`（host 听到铃声，不进公开 history） |

### 10.3 控制台接口（Cookie `cn_host`）

- `POST /api/host/login` `{password}` → 校验 `config.hostPassword`，种 `cn_host`。
- `POST /api/host/logout` → 清 Cookie。
- `GET /api/host/bootstrap` → 全量初始化包：`{state, packs, packErrors, customWords, passwords:{red,blue,host}, links, consoleKeyUrl, configSummary}`。
- `GET /api/host/links` → `{links, consoleKeyUrl}`（改 `publicUrl` 后重新拉取二维码用）。
- `GET /api/host/backup` → 下载 JSON 附件（带 `Content-Disposition: attachment`）。内容含 `game` 与最近 10 条撤销栈，**不含密码和 sessions**。
- `POST /api/host/restore` → body `{backup: <备份对象>}`（也兼容直接传备份对象本体），恢复前自动压入一个 undo 快照。
- `POST /api/host/action` → body `{type, ...params}`。支持的 `type`：

| `type` | 主要参数 | 说明 / 快照 |
| --- | --- | --- |
| `newGame` | `mode`: `fresh` \| `sameWordsNewKey` \| `shuffleWordsNewKey`；`startTeam?`; `seed?` | 全新抽词 / 25 词原位换 key / 25 词洗牌换 key。有快照（误开新局可撤销） |
| `reveal` | `index`, `force?` | 翻牌。`clue` 阶段非 force 报 409 `BEFORE_CLUE`（前端弹确认后带 `force:true` 重发） |
| `unreveal` | `index` | 盖回已翻牌；若因此取消 game over 自动回退胜场。有快照 |
| `setCardRole` | `index`, `role` | 改底牌身份（红/蓝/民/刺）；明细只写 host `auditLog`。有快照 |
| `giveClue` | `word`, `number`, `unlimited`, `team?`, `force?`, `replace?` | 主持人口头线索代录/修正；`replace` 默认 true 允许覆盖当前线索。有快照 |
| `validateClue` | `word`, `number`, `unlimited` | 控制台侧只读预检 |
| `endTurn` | `toTeam?` | 结束当前回合并换队（或指定队）。有快照 |
| `forceTurn` | `team` | 强制指定轮到某队（清空线索标签）。有快照 |
| `undo` / `redo` | — | 撤销 / 重做（空栈报 409 `NOTHING_TO_UNDO` / `NOTHING_TO_REDO`） |
| `setPaused` | `paused` | 暂停/恢复，冻结与恢复倒计时。有快照 |
| `timer` | `action`: `start` \| `pause` \| `reset` \| `add` \| `subtract`，`seconds?` | `start` 传 `seconds` 时直接设新时长并立即计时。无快照 |
| `setNotice` | `text` | 投影顶部公告。无快照 |
| `tag` | `team`, `index` | 控制台代打某队标签（不受 allowCaptainTag 关闭限制）。无快照 |
| `clearTags` | — | 清空全部标签。有快照 |
| `forceOutcome` | `winner`: `'red'` \| `'blue'` \| `null` | 直接判胜 / `null` 取消结算继续本局。有快照 |
| `addScore` / `resetScore` | `team` / — | 手动胜场加减与清零。有快照 |
| `updateSettings` | `settings?`, `packMix?`, `bannedWords?`, `presetMix?` | 白名单更新设置、词包配比、禁用词或一键方案。无快照 |
| `reloadPacks` | — | 重新扫描 `data/words/` 目录，返回最新 `packs` 与 `packErrors` |
| `saveCustomPack` | `words: string[]` | 写入 `data/words/custom.json` 并热重载 |
| `revokeSessions` | `team`: `'red'` \| `'blue'` \| `'all'` | 吊销对应会话并踢 SSE |
| `changePassword` | `target`: `'red'` \| `'blue'` \| `'host'`，`password`, `revoke?` | 4～32 位无空格；红蓝互斥；host 改密自动给当前请求换新 Cookie |
| `regenerateHostKey` | — | 重生成 `hostKey`（`?key=` 免密链接密钥）并更新当前 Cookie |
| `factoryResetGame` | — | 紧急全重置（清比分回第 1 局且清空撤销栈）；**API 保留但故意没放 UI 按钮防误触** |

### 10.4 主要错误码表

`401`: `CAPTAIN_AUTH_REQUIRED` / `HOST_AUTH_REQUIRED` / `AUTH_REQUIRED` / `BAD_PASSWORD`
`403`: `NOT_YOUR_TURN` / `CAPTAIN_REVEAL_DISABLED` / `TAG_DISABLED`
`400`: `BAD_TEAM` / `BAD_JSON` / `BAD_INDEX` / `INVALID_CLUE` / `INSUFFICIENT_WORDS`
`409`（业务状态冲突）: `GAME_OVER` / `PAUSED` / `CLUE_ALREADY_GIVEN` / `BEFORE_CLUE` / `ALREADY_REVEALED` / `NO_CLUE_YET` / `NOTHING_TO_UNDO` / `NOTHING_TO_REDO`
`429`: `RATE_LIMITED` ｜ `404`: `UNKNOWN_ACTION` ｜ `413`: `BODY_TOO_LARGE` ｜ `500`: `INTERNAL_ERROR`

---

## 11. 持久化与配置细节

- **两个存储文件，职责严格分开**：
  - `config.json`：网络端口、`host`、 `basePath`、`openBrowser`、`persistState`、三个密码与 `hostKey`。**重启后始终读取**；改密码或改 `hostKey` 立即原子写回。
  - `data/runtime/state.json`：`{savedAt, game, undoStack, redoStack, sessions}`。每次状态变化 200ms 防抖写盘（`.tmp` + `rename`），进程退出（`SIGINT`/`SIGTERM`）同步调用 `service.saveNow()` 兜底。
- **加载恢复校验**：检查 `loaded.game` 存在且 `cards.length === 25`，合并 `DEFAULT_SETTINGS`（确保后续版本新增的 settings 键在旧存档里有默认值），用 `wordBank.cleanPackMix` 过滤掉当前已不存在的词包 id。
- **Cookie Path**：`basePath` 非空时为 `${basePath}/`（如 `/cn/`），反代子路径下 Cookie 正常携带，不污染同域名其它应用根路径。

---

## 12. 已知取舍、可优化点与 Review 清单

### 12.1 已知取舍（不是 bug，改前需理解动机）

1. **SSE 全量快照而非增量 diff**：单次状态 JSON 约 8～15KB（局域网 Wi-Fi 下 <2ms 传输），换来的是「任何时刻断线重连、POST/SSE 双通道乱序都不需要复杂 reconciliation」。不要为了省几 KB 轻易改增量 patch，除非做多房间且带宽受限。
2. ~~手机页面被踢回登录页时旧密钥牌面只是被隐藏而非清空~~ **（已加固实现）**：`captain.js` 的 `showLogin()` 与 `console.js` 的 `showHostLogin()` 现在都会把 `state` 置 `null`、`replaceChildren()` 清空牌面容器、清空线索输入框残留，再配合容器 `.hidden` 双重保护。E2E 已断言被踢下线后 `#capBoard` 下卡牌数量为 0。
3. **撤销翻牌会连带恢复当时的 timer 与 `settings.timerSeconds`（不改 settings）**：`timer` 在 `GAMEPLAY_FIELDS` 内，而 `settings` 不在。`timer` 无快照微调后再撤销牌局会回到翻牌那一刻的计时器状态——现场救场通常正希望如此（连时间一起退回去），属于刻意保留的简单语义。
4. **`remaining` 计数与改色偏差**：见 6.2 末尾，公开端刻意按 `initialCounts` 算剩余，host 若改了未翻牌色别比例，host 端 `diagnostics.countMismatch` 会提示但不强行改公开算法。
5. **单房间单对局**：所有访问者共享同一局，适合一台电脑一个投影仪的聚会现场。如果未来要支持多房间，需要把 `GameService` 里所有单例字段（`game`、`undoStack`、`sessions`、`sseClients`）下沉到 `Room` 实例，路由增加 `/r/<roomId>/...` 前缀；改动面较大，建议单独立项。

### 12.2 Review Checklist（每次大改后逐条核对）

1. `serializeState(..., {kind:'public'})` 的未翻牌在 `phase==='playing'` 且 `showKeyOnScreen===false` 时是否全部 `color===null` 且不含 `'role'` 键？`JSON.stringify` 里是否找不到 `keySeed`、`auditLog`、`passwords`？
2. `history` 和 `lastSignal` 里有没有新加的任何字符串包含未翻牌的 `role`？（记住它们会发到投影！）改色/密码/登录失败是否只写进了 `auditLog`？
3. `/api/public/links` 和 `/api/host/...` 返回字段有没有串味——`hostKey` 绝不能出现在公开接口。
4. 新增或修改的 game 变更是否走 `transact()`？`fn(draft)` 抛 `GameError` 时 `this.game`、撤销栈、计时器句柄是否完全无副作用？
5. `undo`/`redo` 后 `rev` 是否依然 `+1`？有没有意外回退 `rev` 导致客户端忽略这次状态？
6. 是否破坏 `timer.running === true ⟹ !game.paused` 不变量？新增改 timer 的路径后有没有让 `syncTimer()` 跑到（`transact` 自动调了，绕过 `transact` 的代码必须手动调）？
7. 新加的音效/动画信号种类有没有考虑到投影和队长两端？是否会让队长手机在对方回合乱响？是否会被同一次提交里的下一个信号覆盖（参考 `endTurnInternal` 的 `emitSignalFlag` 参数）？
8. 前端新加的 `innerHTML` 模板里插入用户可编辑文本（自定义词、线索、公告、日志）时是否用了 `escapeHtml`？能否改用 `textContent`？
9. 前端 SSE 更新是否会重建正在输入的 `<input>` / `<textarea>` 或把用户没保存的脏文本覆盖掉？
10. 若给队长页新增会展示底牌的条件渲染，是否只依据服务端下发的 `card.color`（非 null 才上色），而不是在前端自己推算？
11. 涉及改密码、吊销会话、过期 Cookie 的代码路径是否测试过「旧 Cookie 立刻 401」与「其他队 Cookie 不受影响」？
12. 新写盘逻辑是否都走 `writeJsonAtomic`（或持久化到 `config.json` 走 `saveConfigNow`）？
13. 页面相对资源路径（`css/styles.css`、`js/common.js`）在非尾斜杠路径（`/console`）下解析是否正确？新加页面路径若有尾斜杠需加 302 规范化。

### 12.3 建议的后续演进方向（优先级排序）

1. **【已完成】** 踢下线/退出登录时同步清空 `#capBoard` 与 `#hostBoard` 的 DOM 子节点与内存状态，已加 E2E 断言；`engine.createGame` 中无意义的空分支与重复调用分支也已清理（保持种子 PRNG 调用次序不变）。
2. **【小改】** 清理或接入 `settings.quickRevealHost`；给 `history` / `auditLog` 条目补充 ISO 时间便于跨时区导出阅读（目前存 epoch ms `ts`）。
3. **【中改，功能扩展】** Codenames Duet（双人合作模式）或三人变体：当前 `GameService` 和 `engine` 深度绑定红蓝对抗 `turn` 二元枚举。Duet 需要双密钥视角（两位队长各自看不同 key）与计时筹码（timer tokens）模型，建议作为独立 `mode: 'classic' | 'duet'` 在 `engine` 中分派纯函数子模块，而不是在现有 `if` 里硬塞大量分支。
4. **【中改】** TypeScript 化 `src/engine.js` 与 `src/service.js` 接口边界（引入 `.d.ts` 或 JSDoc `typedef` 零编译方案最契合本项目零构建风格）。重点标注 `maxGuesses: number | null`（null = 无限）与 `Card.role` vs 序列化 `color` 的类型差异。

---

## 13. 测试体系与运行方式

### 13.1 为什么 `npm test` 用自定义运行器而不是 `node --test`

本机 Node 版本为 **18.14.2**，其 `node --test` 父进程 TAP 解析器在处理**包含中文的非 ASCII 测试标题/诊断文本**时存在字节偏移 bug，会报：
`ERR_TAP_LEXER_ERROR: Unexpected character: ...` 或导致测试进程不退出。

因此：
- 测试文件本身仍使用标准 `require('node:test')` 和 `node:assert/strict` 编写（天然兼容 Node 20/22）。
- `tools/run-tests.js` 用 `spawnSync(process.execPath, [file], {timeout: 60000})` **逐个直接执行** `tests/*.test.js`，解析子进程输出的 `# pass N` / `# fail M` 汇总，并在失败时打印最后 12KB 详情与所有 `not ok` 行。
- 每个子进程有 **60 秒超时保护**，杜绝任何挂起测试把 CI 或 Agent 卡死。

### 13.2 测试文件分工

- `tests/engine.test.js`（13 项）：9/8/7/1 分布、种子复现、线索合法性三档、0 线索、N 与 N+1 上限自动换人、翻平民/对方词换人、未发线索保护、三种胜负场景与帮翻最后词、胜场防重复与回退、防泄密序列化全字段检查、标签隔离、暂停冻结计时与互斥、超时信号保留、快照回滚不影响新设置。
- `tests/words.test.js`（7 项）：词包完整性与官方 400（存在才断言）校验、全部预设词池 ≥25、高度重叠词包去重补齐与禁用词、不足 25 报错、自定义词保存重载与 BOM/坏 JSON 容错、拉取脚本定位正则与解析函数、同种子复现。
- `tests/server.test.js`（7 项，全部跑在系统临时目录的独立 `rootDir` 上，**绝不碰你本地的 `config.json` 和存档**）：
  - 真实 TCP HTTP + SSE 读取验证公开流不泄密且翻牌实时推送；
  - 队长权限/回合/标签隔离/`view` 提权拦截；
  - `?key=` 302 换 Cookie、路径穿越拦截、改密码踢下线、备份导出导入不含密码；
  - 撤销/重做跨 HTTP 状态一致性、误开新局撤销找回；
  - **跨进程级重启恢复**：关掉 app1 再开 app2，牌局和队长 Cookie 原样有效；
  - 登录防爆破限流 429；
  - **无官方词包的干净克隆开箱可玩**。
- `tools/e2e-browser.js`（`npm run test:e2e`）：用 `playwright-core` 驱动系统 Chrome/Edge（不下载浏览器），4 个隔离 context 模拟 4 台设备完整玩一局并输出 `docs/screenshots/*.png`，同时断言四个页面无 `pageerror`、无应用 `console.error`、无 404/500 响应。

### 13.3 给后续 Agent 的提交前验收命令

```bash
node --check server.js
for f in src/*.js public/js/*.js tools/*.js tests/*.js; do node --check "$f"; done   # Windows PowerShell 可分批跑
npm test
npm run test:e2e
```

验收通过后检查工作区：`git status` 确认没有把 `config.json`、`data/runtime/`、`data/words/official-zh.json` 或 `node_modules/` 加进暂存区。
