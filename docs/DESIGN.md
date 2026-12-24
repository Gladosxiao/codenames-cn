# 设计文档

本文对应当前源码，供开发、Review、排障和二次扩展使用。修改规则、权限、API、状态字段或测试契约时，应同步更新本文。

## 1. 目标与硬约束

1. 单机开服，电脑控制台 + 公开投影 + 队长手机 + 普通队员手机，局域网离线运行。
2. 未公开身份绝不出现在公开端或普通队员端网络报文中，不能依赖 CSS 隐藏。
3. 原生 HTML/CSS/JavaScript、Node 内置 HTTP/SSE，零构建、零第三方运行依赖。
4. 两队经典规则保持 9/8/7/1；三队是独立、明确标识的自定义规则。
5. 所有状态迁移同步、可撤销、可持久化；SSE 断线后通过全量快照恢复。
6. 普通队员可自主上报，但其会话不能读取队长密钥或主持人接口。

## 2. 架构

```text
/                         导航与公开地址
/console                  主持人，cn_host
/screen                   公开投影，无鉴权 Cookie
/captain                  队长，cn_cap，4 位数字 PIN
/operative                普通队员，cn_op，队伍 + 行动代号
        │
        │ GET /api/events?view=...（SSE 全量快照）
        │ POST /api/...（离散动作，响应立即带回最新 state）
        ▼
server.js
  URL/BASE_PATH、静态文件、JSON body、Cookie、角色门禁、SSE 连接
        ▼
GameService（src/service.js）
  同步事务、undo/redo、会话、限流、按角色+队伍广播、计时调度、原子落盘
        ▼
engine.js                 words.js                 config.js / util.js
纯函数规则与角色序列化      词池和种子抽词             配置/密码/随机/原子文件
        ▼
config.json + data/runtime/state.json
```

SSE 使用 `retry: 3000`、15 秒注释心跳、`X-Accel-Buffering: no`。POST 与 SSE 可能乱序，客户端用 `rev` 拒绝旧快照；相同 `rev` 允许重复渲染，保证新连接首帧生效。

## 3. 目录职责

| 文件 | 职责与约束 |
| --- | --- |
| `server.js` | HTTP 协议、路由、Cookie、SSE、进程管理；不写游戏规则 |
| `src/engine.js` | 纯函数规则、队伍轮转、胜负、计时、快照、序列化；无文件 IO 和定时器 |
| `src/service.js` | 事务、会话、登录限流、广播、撤销、计时句柄、持久化、Action 分发 |
| `src/words.js` | 词包扫描、错误隔离、权重配额、去重、自定义词保存 |
| `src/config.js` | 首次生成和校验红/蓝/绿 PIN、控制台密码、端口与 BASE_PATH |
| `public/js/common.js` | API/SSE、SVG 图标、WebAudio、卡牌 DOM、弹窗、Toast、彩带 |
| `public/js/{console,screen,captain,operative,index}.js` | 各视图渲染和本地交互，不推算隐藏身份 |
| `tools/simulate-triad.js` | 独立于游戏引擎的策略级规则仿真与方案比较 |
| `tools/e2e-browser.js` | 七设备上下文的真实浏览器全流程验收 |

## 4. 游戏模式

### 4.1 两队经典 `classic`

- `teams = ['red','blue']`。
- 先手 9、后手 8、7 平民、1 刺客，共 25。
- 刺客：当前队判负，另一队立即获胜。
- 任一队的词全部被翻开，该队获胜，包括对手误翻帮其完成。

### 4.2 三队自定义 `triad`

- 推荐 15 人，三队各 1 名队长 + 4 名队员。
- `teams = ['red','blue','green']`，仍使用 25 词。
- 先手 8，另外两队各 7，2 平民，1 刺客。
- 顺序红 → 蓝 → 绿，跳过 `eliminatedTeams` 中的队伍。
- 刺客：当前队加入 `eliminatedTeams`，`elimination={team,index}`，阶段保持 `playing`，其余两队继续。
- 单刺客牌保持公开；不存在“第二次刺客淘汰”。找齐任一未出局队的全部词，该队获胜。
- `unrevealCard` 盖回对应刺客牌时清除 `elimination` 并恢复该队资格；undo 直接恢复快照。
- 已出局队伍不是可行动队：`giveClue`、`endTurn`、`revealCard`、`toggleTag` 和 `forceOutcome` 都以 `TEAM_ELIMINATED` 拒绝该队；`host` 仍可给场上队伍操作，或盖回刺客牌恢复该队资格。
- `setCardRole` 只接受当前模式的队伍身份、`neutral` 或 `assassin`，三队模式可设置绿队；经典模式写绿队返回 `INVALID_ROLE`。
- `startTeamMode='alternate'` 在三队间轮换。推荐三局一小赛平衡行动位差异。

`settings.teamMode` 是下一次开局的配置；当前牌局实际模式由顶层 `game.teamMode/game.teams` 决定。主持人局中切换设置不会改写当前 25 张牌。`startFreshGame` 根据新设置创建候选状态，候选提交后吊销不再存在于 `teams` 的移动会话。

## 5. 核心状态

```js
{
  version: 1,
  rev: 42,                    // 每次提交严格递增
  seq: 73,                    // 日志与信号序号
  round: 3,
  phase: 'playing' | 'over',
  teamMode: 'classic' | 'triad',
  teams: ['red','blue'] | ['red','blue','green'],
  eliminatedTeams: [],
  elimination: null | {team,index},
  winner: null | 'red' | 'blue' | 'green',
  winReason: null | 'allFound' | 'assassin' | 'survival' | 'manual',
  turn: 'red',
  startingTeam: 'red',
  turnStage: 'clue' | 'guess',
  clue: null | {word,number,unlimited,team,createdAt},
  guessesMade: 0,
  maxGuesses: 0 | number | null, // null = 无限
  cards: Card[25],
  initialCounts: {[team]: number},
  score: {[team]: number},
  scoreRecorded: false,
  lastAwardedWinner: null,
  timer: Timer,
  paused: false,
  resumeTimerOnUnpause: false,
  timerResumeAfterOver: false, // 结算前计时器是否在运行，用于盖回/取消结算后恢复
  settings: Settings,
  history: [{id,ts,type,text,actor,round,...publicExtra}],
  auditLog: [{id,ts,text,actor,...}],  // host only
  lastSignal: {seq,kind,ts,...publicExtra}
}
```

`Card.role` 只存在于服务端完整状态和 host 视图。公开/队长/队员序列化使用 `color`，不输出 `role`。`revealed` 表示实际翻牌；结算或演示亮底不会改写它。

历史条目的 `round` 用来让投影“最近线索”只显示本局。公开历史和 `lastSignal` 可以包含已翻牌颜色、队伍、牌索引、队员代号，不能包含未翻牌身份、PIN、hostKey 或 keySeed。

### 5.1 Timer 不变量

```js
{
  durationSec: 90,
  running: false,
  endsAt: null,
  remainingMs: 90000,
  timedOut: false
}
```

- `running=true` 时 `paused=false` 且 `endsAt` 非空。
- 客户端以 `serverTime` 计算时钟偏移，以 `endsAt - (Date.now()+offset)` 显示，秒数向上取整。
- 暂停冻结 `remainingMs`，恢复时重建 `endsAt`。
- 暂停期间主持人代发线索：计时器保持冻结并设置 `resumeTimerOnUnpause=true`，不能出现“暂停却运行”。此路径有专门回归测试。
- 服务重启时已经过期的计时器只标记超时，不自动换队。
- 结算时记录 `timerResumeAfterOver`；`unrevealCard` 或 `forceOutcome(null)` 恢复进行态时，只有此前计时确实在运行才以 `remainingMs` 重建 `endsAt`，原本未启动的计时器保持停止。
- 撤销快照的计时器用相对剩余时间保存（`__timerRemainingMs`），`applySnapshot` 按当前时刻重锚 `endsAt`；剩余时间为 0 的快照恢复为 `running=false, timedOut=true`，所以撤销计时器到期不会立即再次到期或吞掉重做栈。
- 若撤销/取消结算后行动队已出局，`ensureActiveTurn` 会切到下一支未出局队伍并重置该回合状态。
- 调试用 `timer start seconds=1..3600` 只设置当前 `timer.durationSec`，不改写 5～3600 范围的默认 `settings.timerSeconds`；`timer reset` 无论输入或当前时长如何都会夹回 5～3600 秒。
- `service.syncTimer()` 是唯一进程级计时句柄调度入口。

## 6. Settings 摘要

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `teamMode` | `classic` | 下一局 `classic/triad` |
| `startTeamMode` | `random` | `random/red/blue/green/alternate`；不在新牌局队伍中的值回退到随机 |
| `allowExtraGuess` | `true` | 有限线索为 N+1，最少 1 次 |
| `allowZeroClue` | `true` | 允许 0 线索 |
| `strictClue` | `standard` | `loose/standard/strict` |
| `captainSeesAllKey` | `true` | 队长完整密钥；关闭则仅本队未翻牌 + 已翻牌 |
| `allowCaptainReveal` | `false` | 队长手机二次确认翻牌 |
| `allowOperativeReveal` | `true` | 普通队员本队猜测阶段上报自动翻牌 |
| `allowCaptainTag` | `true` | 队长讨论标签 |
| `autoAwardScore` | `true` | 自动累计胜场 |
| `timerSeconds` | `90` | 5～3600 秒 |
| `autoStartTimerOnClue` | `true` | 发布线索自动计时 |
| `autoStartTimerOnTurn` | `false` | 回合开始即计时 |
| `timerAutoEndTurn` | `false` | 猜测阶段超时自动换队 |
| `colorblind` | `false` | 红●、蓝▲、绿◆、民■、刺✕；投影、队员端和队长端均显示，未公开颜色不显示 |
| `soundEnabled` | `true` | 投影音效 |
| `screenTheme` | `dark` | `dark/light` |
| `fontScale` | `1` | 0.8～1.5 |
| `showKeyOnScreen` | `false` | 演示公开密钥并显示警告 |
| `publicUrl` | `''` | 外部分享根地址 |

`sanitizeSettingsPatch` 只遍历白名单键并校验类型、枚举和范围。

## 7. 会话与权限

| Cookie | 签发方式 | 权限 |
| --- | --- | --- |
| `cn_host` | `?key=` 兑换或控制台密码；值绑定 hostKey + hostPassword | host API/SSE |
| `cn_cap` | 当前模式队伍的正确 4 位 PIN | 该队 captain API/SSE |
| `cn_op` | 当前模式队伍 + 行动代号 | 该队 operative API/SSE，只能公开状态和上报 |
| 无 | 公开 | screen/public links/health/静态页面 |

属性：`HttpOnly; SameSite=Lax; Path=<base>/; Max-Age=7天`。`cn_cap/cn_op` 是 24 字节随机令牌，服务端 `sessions` 同时检查 `createdAt`，7 天后即失败，即使手工重放旧 Cookie 也不能延长。旧存档会话缺省为 captain，并补 `createdAt`。

- 红/蓝/绿 PIN 必须 `^\d{4}$` 且互不相同；控制台密码 4～32 位且不含空格。
- `configOverride` 也重新校验，测试不能绕过 PIN 契约。
- 登录错误按 IP 5 分钟 20 次限流；日志不记录提交的 PIN。
- 修改队长 PIN 默认只吊销该队 captain 会话，不踢普通队员。
- 模式移除某队时，该队 captain 和 operative 都失效并收到 `kicked`。`afterCommit` 在任何提交后按 `game.teams` 统一清理会话，因此开新局、撤销/重做切换模式、导入旧备份都会永久吊销离开牌局的会话，不能靠之后切回模式复用旧 Cookie。
- `logoutCaptain` 删除会话后立即调用 `closeSseForSessionTokens`，退出登录的队长/队员旧 SSE 会收到 `kicked` 并关闭。
- SSE 不能只靠连接建立时鉴权：`broadcastNow` 广播前和每 15 秒心跳都会重新校验会话 TTL、角色、队伍与当前 `game.teams`；无效连接先收到 `kicked`，不会收到新的状态快照。
- `getCaptainSession/getOperativeSession` 同时校验角色，Cookie 不能跨角色调用。
- 普通队员每队最多保留 12 个会话，超出时移除最旧会话。
- 普通队员接入面向受控局域网，行动代号会出现在公开上报记录和投影；主持人可关闭上报或吊销移动端会话。

所有带非空 body 的 POST 必须使用 `application/json`；状态修改没有 GET 接口。静态资源限制在 `public/` 内，用户文本使用 `textContent` 或转义。

## 8. 角色序列化

| 数据 | public/screen | operative | captain | host |
| --- | --- | --- | --- | --- |
| 未翻牌颜色 | `color=null` | 同 public | 按队长设置 | 全部 |
| `role` 字段 | 无 | 无 | 无 | 有 |
| 已翻牌颜色 | 有 | 有 | 有 | 有 |
| 游戏结束复盘 | 全部颜色 | 全部颜色 | 全部颜色 | 全部颜色 |
| `viewerTeam/viewerRole` | 无 | 有 | 有 | 无 |
| `viewerName` | 无 | 行动代号 | 无 | 无 |
| 设置 | 公开白名单 | 公开白名单 | 公开 + 队长权限键 | 全部 |
| `keySeed/packStats/bannedWords` | 无 | 无 | 无 | 有 |
| `auditLog/diagnostics/meta` | 无 | 无 | 无 | 有 |
| `captainOnline` | 当前队伍布尔值 | 同左 | 同左 | 详细 presence 另在 meta |

`remaining` 使用 `initialCounts[team] - 已公开的该队翻牌数`，避免后台改未翻牌身份时通过计数变化泄密。

### SSE 缓存隔离

广播负载缓存键为：

- `host`
- `public`
- `captain:<team>`
- `operative:<team>:<viewerName>`

普通队员必须按队伍隔离；不能让多个 operative 共用 `operative` 键。`viewerName` 也进入键和 `serializeFor`，所以广播和初连快照都能保留各自的行动代号。集成测试同时监听两队 operative SSE 并断言 `viewerTeam` 与 `viewerName`，浏览器测试覆盖三队混合连接。

## 9. 事务与撤销

```js
transact(label, actor, fn, options) {
  const draft = clone(this.game);
  const result = fn(draft);      // 抛错则原状态不变
  draft.rev = this.game.rev + 1;
  pushUndoSnapshotIfNeeded();
  this.game = draft;
  afterCommit();                 // 同步计时、保存、广播
  return result;
}
```

开局先在候选对象完成抽词，失败不污染当前牌局。`GAMEPLAY_FIELDS` 包含牌面、回合、线索、比分、计时、`teamMode/teams/eliminatedTeams/elimination/timerResumeAfterOver` 等；不包含 settings、词包配比、公告、历史和审计，因此撤销不会回退刚调整的后台设置。

undo/redo 保留连续历史和审计，`rev` 仍递增。各栈最多 30。标签、计时微调、设置和公告默认不新增撤销快照。计时快照额外保存剩余毫秒数并在恢复时重锚；计时自然到期仍进入撤销栈，但撤销到期的旧快照会把计时器恢复为已超时停止，而不是立刻再次触发 `onTimerFire`。

## 10. 队员上报流程

```text
POST /api/operative/join
  → 校验当前 teams、清理代号、创建 role=operative 会话
  → 返回 operative 序列化（隐藏颜色）+ cn_op

POST /api/operative/guess {index}
  → 会话角色、当前 teams、未暂停、playing、本队回合、guess 阶段
  → allowOperativeReveal、索引合法、未翻牌
  → transact → engine.revealCard(..., operativeName)
  → 公开 history/lastSignal 带队伍和代号
  → 返回最新 operative state，SSE 同步所有端
```

队员确认条只显示词语，不显示身份。上报成功后才能看到该牌颜色。错误回合、重复上报和关闭权限分别由服务端拒绝，前端提示不是权限边界。

## 11. 视觉与音效信号

- `reveal`：`team` 为行动队，`color` 为刚公开身份，`operativeName` 可选。
- `assassin`：两队带 `winner`；三队带 `eliminatedTeam`、`continuing:true`、`nextTurn`。
- `win`：带 `winner`，触发胜利印章和彩带。
- `newGame/turn/timeout/notice/captainHelp` 分别处理重置、提示音和公告。

投影根据 `color===team` 区分己方命中与对方特工。普通队员上报、控制台和队长翻牌共用同一状态迁移和信号路径。

WebAudio 全部本地合成。`CN.SoundFX.onPlay` 提供只读诊断订阅，E2E 用它确认 `correct/neutral/wrong/assassin` 的真实调用，不依赖能否听到扬声器。投影直接按 `lastSignal` 分类播放，控制台本机翻牌也按 `res.state.lastSignal` 分类，不再用翻牌后的 `state.turn` 反推行动队。`prefers-reduced-motion` 下保留文字结果，关闭粒子、扫描和震动。

## 12. HTTP API 速查

错误：

```json
{"ok":false,"code":"ERROR_CODE","error":"可读信息","details":null}
```

成功动作通常返回 `{ok:true,...result,state}`。

常见错误码：`TEAM_ELIMINATED`（已出局队伍不能行动/被代发线索/打标签/判胜）、`INVALID_ROLE`（改底牌身份不适用于当前模式）、`INVALID_BACKUP`（备份结构校验失败，原牌局未变）、`BODY_TOO_LARGE`（请求体超限）。非空请求体必须是 `application/json`。默认 JSON 上限 256KB，`/api/host/action` 为 2MB，`/api/host/restore` 为 5MB；超限时服务器排空并丢弃剩余请求体后返回可读的 413 JSON，而不是直接重置连接。

### 公共

- `GET /api/health`
- `GET /api/public/links`：地址、当前 `teams/teamMode`，不含 PIN/hostKey。
- `GET /api/events?view=screen|host|captain|operative`

### 队长

- `POST /api/captain/login {team,password}`
- `POST /api/captain/logout`
- `GET /api/captain/state`
- `POST /api/captain/validateClue|clue|tag|reveal|endTurn|help`

### 普通队员

- `POST /api/operative/join {team,displayName}`
- `POST /api/operative/logout`
- `GET /api/operative/state`
- `POST /api/operative/guess {index}`
- `GET /api/events?view=operative`

### 主持人

- `POST /api/host/login|logout`
- `GET /api/host/bootstrap|links|backup`
- `POST /api/host/restore`
- `POST /api/host/action {type,...}`

主要 action：`newGame`、`reveal`、`unreveal`、`setCardRole`、`giveClue`、`validateClue`、`endTurn`、`forceTurn`、`undo`、`redo`、`setPaused`、`timer`、`setNotice`、`tag`、`clearTags`、`forceOutcome`、`addScore`、`resetScore`、`updateSettings`、`reloadPacks`、`saveCustomPack`、`revokeSessions`、`revokeOperatives`、`changePassword`、`regenerateHostKey`、`restoreBackup`、`factoryResetGame`。

`changePassword` 的 target 为 `red/blue/green/host`；队伍使用 4 位数字 PIN，host 使用 4～32 位密码。`revokeSessions` 针对队长，`revokeOperatives` 针对普通队员。

## 13. 持久化与备份

- `config.json`：端口、host、basePath、openBrowser、persistState、三队 PIN、hostPassword、hostKey。
- `data/runtime/state.json`：game、undo、redo、sessions，200ms 防抖，临时文件 + rename。
- 加载旧存档时合并默认设置，`normalizeGameTeams` 补经典 teams/score/eliminated 字段。启动恢复与备份导入共用 `normalizeImportedGame`：校验 25 张卡的连续 index、词语唯一、当前模式允许的身份/tag、计时器字段与暂停互斥、`initialCounts`、回合/结算字段等。
- 备份含 game 与最近 10 条 undo，不含 PIN、hostKey、Cookie 或 sessions。
- 恢复备份先在副本上完成结构校验和归一化，再替换当前牌局；畸形备份返回 400 `INVALID_BACKUP`，不会改变原牌局、撤销栈、`rev` 或落盘文件。导入旧模式备份后按新 `teams` 清理会话与 SSE。
- 启动读取到无法校验的持久化牌局时记录警告并创建全新对局，避免坏状态让所有状态接口持续 500。

## 14. 三队仿真

`tools/simulate-triad.js` 使用固定种子 PRNG，可复现。模型：

- 三队实力相同，每回合线索目标 1～3 个词，N+1 次猜测。
- 每次猜测按给定命中率选择己方，否则从非己方剩余牌抽取。
- 刺客淘汰行动队；所有对局有 600 回合上限和停滞统计。
- 对多个命中率、多个牌数配比分别模拟，比较三个行动位胜率、胜率极差、平均回合、猜测和结局。

代表数据和局限见 README“蒙特卡洛校准”。测试套件固定执行 4,000 局/方案回归，验证 8/7/7 的胜率极差小于对称方案、对局能收敛。仿真不建模真实玩家水平、词义关联、团队讨论或主持人干预。

## 15. 测试

```bash
node --check server.js
for f in src/*.js public/js/*.js tools/*.js tests/*.js; do node --check "$f"; done
npm test
npm run test:e2e
npm run simulate:triad -- --games=50000
```

- `tests/engine.test.js`：23 项，经典规则、三队分布/轮转/出局、出局队入口拦截、身份编辑校验、胜负与计时器恢复、计时快照重锚、自定义计时范围、序列化、暂停计时和仿真回归。
- `tests/service.test.js`：6 项，退出登录/会话过期/撤销/恢复备份时的 SSE 与会话清理、过期在线状态清理、旧成员会话不可复活、计时到期自动换回合后撤销不会再次到期。
- `tests/server.test.js`：11 项，HTTP/SSE、防泄密、角色权限、PIN、改密踢人、重启恢复、限流、普通队员、`viewerName` 广播、三队流程、畸形备份原子拒绝和超大 JSON 请求 413。
- `tests/words.test.js`：6 项，词包与抽词。
- 总计 46 项。测试使用系统临时目录，不碰正式配置和存档。
- E2E 七个隔离 context：控制台、投影、红/蓝/绿队长、两个普通队员；另开导航页检查 375/768/1024/1440。
- E2E 检查 DOM 防泄密、真实点击、上报、投影与控制台本机声音分类、特效、PIN 改密、撤销后队员结果条清除、暂停收起过期确认条、调试页签首帧审计日志、队长卡牌无障碍名称与色盲辅助、经典/三队改底牌色板、三队出局、模式切换、零页面错误、零 404/500，并生成展示截图。

本机 Node 18.14.2 的 `node --test` 对中文 TAP 有兼容问题，因此 `tools/run-tests.js` 逐文件直接执行标准 `node:test` 测试并汇总，单文件 60 秒超时。

## 16. Review 清单

1. public 和 operative 的所有未翻牌是否 `color=null` 且没有 `role`？
2. 新状态字段、历史或信号是否会带出 PIN、hostKey、keySeed 或未翻身份？
3. 新 SSE 角色是否按角色 + 队伍缓存，权限失效是否发 `kicked`？
4. 新动作是否走事务，错误时原状态和撤销栈是否不变？
5. 三队轮转是否跳过出局队，经典两队结果是否保持不变？
6. 盖回/撤销是否同步恢复出局状态、比分和 timer，快照计时是否按剩余时间重锚？
7. `timer.running` 与 `paused` 是否始终互斥？
8. 前端是否只使用服务端下发的颜色，用户文本是否转义？
9. SSE 重绘是否保护正在输入的表单？
10. 新控件是否有动作、焦点态、键盘路径和移动触控尺寸？
11. 新音效/特效是否对应公开信号，减少动态效果是否可用？
12. 替换 `game` 或改变 `teams` 的路径是否都会清理离开牌局的会话/SSE，撤销/导入备份后旧 Cookie 是否仍不可用？
13. 修改规则后是否重跑仿真、单元、HTTP 和多角色浏览器测试，并更新文档与截图？

## 17. 已知边界

- 单进程、单房间、单牌局；多房间需要把 GameService 单例状态下沉到 Room。
- 三队同场是自定义派对规则，不应描述为官方三队变体。
- 仿真说明相对平衡趋势，不能证明所有真实玩家配置下单局公平。
- 4 位 PIN 面向受控 Wi-Fi；公网部署需要更强访问层。
- 普通队员无 PIN 是现场便利设计，主持人可关闭上报；若用于不可信网络，应增加房间级队员接入码和主持人审批。
