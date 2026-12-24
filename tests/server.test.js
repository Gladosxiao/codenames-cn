'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  startTestApp,
  httpJson,
  readNextSseState,
  hostCookie,
  captainLogin,
  makeTempRoot
} = require('./helpers');

async function postHost(app, cookie, type, params = {}) {
  const r = await httpJson(`http://127.0.0.1:${app.port}`, '/api/host/action', {
    method: 'POST',
    cookie,
    body: { type, ...params }
  });
  return r;
}

async function postCaptain(app, cookie, pathPart, body = {}) {
  return httpJson(`http://127.0.0.1:${app.port}`, `/api/captain/${pathPart}`, {
    method: 'POST',
    cookie,
    body
  });
}

test('公共 SSE 流绝不泄露未翻底牌、密码、密钥种子；主持人翻牌后实时推送', async t => {
  const app = await startTestApp(t, {
    configOverride: { redPassword: '1357', bluePassword: '2468' }
  });
  const base = `http://127.0.0.1:${app.port}`;
  const hc = await hostCookie(app);
  assert.ok(hc && hc.startsWith('cn_host='));

  const initialSsePromise = readNextSseState(base, '/api/events?view=screen');
  const pub1 = await initialSsePromise;
  assert.equal(pub1.cards.length, 25);
  for (const c of pub1.cards) {
    assert.equal(c.color, null);
    assert.equal('role' in c, false);
  }
  const raw1 = JSON.stringify(pub1);
  assert.ok(!raw1.includes('1357'));
  assert.ok(!raw1.includes('2468'));
  assert.ok(!raw1.includes(app.config.hostKey));
  assert.ok(!raw1.includes(app.service.game.keySeed));

  // 订阅下一次某个特定位置变为已翻开的 SSE 状态
  const nextPubPromise = readNextSseState(base, '/api/events?view=screen', {
    predicate: s => s.cards[0].revealed === true
  });

  // 先发线索（强制，避免随机线索词恰好撞车）
  const clueRes = await postHost(app, hc, 'giveClue', { word: '测试线索词', number: 2, force: true });
  assert.equal(clueRes.status, 200, clueRes.raw);

  const revealRes = await postHost(app, hc, 'reveal', { index: 0 });
  assert.equal(revealRes.status, 200, revealRes.raw);

  const pub2 = await nextPubPromise;
  assert.equal(pub2.cards[0].revealed, true);
  assert.ok(pub2.cards[0].color);
  assert.equal(pub2.cards.filter(c => c.revealed).length, 1);
  for (const c of pub2.cards) {
    if (!c.revealed) assert.equal(c.color, null);
  }

  // 公共静态页面和链接接口也不泄露密码或控制台 key
  for (const p of ['/', '/screen', '/captain', '/console', '/api/public/links', '/api/health']) {
    const r = await httpJson(base, p);
    assert.equal(r.status, 200);
    assert.ok(!r.raw.includes('1357'));
    assert.ok(!r.raw.includes('2468'));
    assert.ok(!r.raw.includes(app.config.hostKey), `${p} 泄露了 hostKey`);
  }
});

test('队长鉴权、回合权限、标签隔离与权限提升拦截', async t => {
  const app = await startTestApp(t, {
    configOverride: { redPassword: '1357', bluePassword: '2468' }
  });
  const base = `http://127.0.0.1:${app.port}`;
  const hc = await hostCookie(app);

  // 未登录访问队长接口一律 401
  assert.equal((await httpJson(base, '/api/captain/state')).status, 401);
  assert.equal((await postCaptain(app, null, 'clue', { word: 'abc', number: 1 })).status, 401);
  assert.equal((await postCaptain(app, null, 'tag', { index: 0 })).status, 401);

  // view 参数不能提权
  assert.equal((await httpJson(base, '/api/events?view=captain')).status, 401);
  assert.equal((await httpJson(base, '/api/events?view=host')).status, 401);

  // 错误密码、跨队密码均失败
  assert.equal((await captainLogin(app, 'red', 'wrong')).status, 401);
  assert.equal((await captainLogin(app, 'blue', '1357')).status, 401);

  // 正确登录
  const redLogin = await captainLogin(app, 'red');
  const blueLogin = await captainLogin(app, 'blue');
  assert.equal(redLogin.status, 200);
  assert.match(redLogin.headers['set-cookie'][0], /HttpOnly/i);
  assert.equal(redLogin.json.state.viewerTeam, 'red');
  assert.equal(redLogin.json.state.cards.filter(c => c.color !== null).length, 25);

  // 队长 Cookie 不能访问控制台接口
  assert.equal((await httpJson(base, '/api/host/bootstrap', { cookie: redLogin.cookie })).status, 401);
  assert.equal((await postHost(app, redLogin.cookie, 'reveal', { index: 0, force: true })).status, 401);

  // 让红队先行动（强制切到红队）
  assert.equal((await postHost(app, hc, 'forceTurn', { team: 'red' })).status, 200);
  // 默认未开启手机翻牌：403；开启后未发线索翻牌则报 409 BEFORE_CLUE
  assert.equal((await postCaptain(app, redLogin.cookie, 'reveal', { index: 0 })).status, 403);
  await postHost(app, hc, 'updateSettings', { settings: { allowCaptainReveal: true } });
  assert.equal((await postCaptain(app, redLogin.cookie, 'reveal', { index: 0 })).status, 409);

  // 红队发线索；蓝队此时不能发线索
  const rc = await postCaptain(app, redLogin.cookie, 'clue', { word: '红队专属线索词', number: 2 });
  assert.equal(rc.status, 200, rc.raw);
  assert.equal(rc.json.state.turn, 'red');
  assert.equal((await postCaptain(app, blueLogin.cookie, 'clue', { word: '抢话', number: 1 })).status, 403);

  // 标签互不误删
  await postCaptain(app, redLogin.cookie, 'tag', { index: 4 });
  await postCaptain(app, blueLogin.cookie, 'tag', { index: 4 });
  const afterBoth = (await httpJson(base, '/api/captain/state', { cookie: blueLogin.cookie })).json.state;
  assert.deepEqual(afterBoth.cards[4].tags.sort(), ['blue', 'red']);
  await postCaptain(app, redLogin.cookie, 'tag', { index: 4 });
  const afterRedUntag = (await httpJson(base, '/api/captain/state', { cookie: blueLogin.cookie })).json.state;
  assert.deepEqual(afterRedUntag.cards[4].tags, ['blue']);

  // 手机翻牌已开启：红队长可在自己回合翻牌
  const mobRev = await postCaptain(app, redLogin.cookie, 'reveal', { index: 1 });
  assert.equal(mobRev.status, 200, mobRev.raw);
  assert.equal(mobRev.json.state.cards[1].revealed, true);
});

test('控制台 ?key= 换 Cookie、路径穿越防护、改密码踢下线与红蓝密码互斥', async t => {
  const app = await startTestApp(t, {
    configOverride: { redPassword: '1357', bluePassword: '2468' }
  });
  const base = `http://127.0.0.1:${app.port}`;

  // 错误 key 不发 Cookie
  const badKey = await httpJson(base, '/console?key=not-valid');
  assert.equal(badKey.status, 200);
  assert.equal(badKey.cookie, null);

  const goodKey = await httpJson(base, `/console?key=${app.config.hostKey}`);
  assert.equal(goodKey.status, 302);
  assert.equal(goodKey.headers.location, '/console');
  assert.ok(goodKey.cookie.startsWith('cn_host='));

  // 静态资源与尾斜杠重定向
  const css = await httpJson(base, '/css/styles.css');
  assert.equal(css.status, 200);
  assert.match(css.headers['content-type'], /text\/css/);
  assert.equal((await httpJson(base, '/console/')).status, 302);

  const trav = await httpJson(base, '/%2e%2e/server.js');
  assert.ok([403, 404].includes(trav.status));

  // 红队长登录后改红密码 → 旧 cookie 立即失效，蓝不受影响
  const redOld = await captainLogin(app, 'red');
  const blueOld = await captainLogin(app, 'blue');
  const chg = await postHost(app, goodKey.cookie, 'changePassword', { target: 'red', password: '8642', revoke: true });
  assert.equal(chg.status, 200, chg.raw);
  assert.ok(chg.json.revoked >= 1);

  assert.equal((await httpJson(base, '/api/captain/state', { cookie: redOld.cookie })).status, 401);
  assert.equal((await httpJson(base, '/api/captain/state', { cookie: blueOld.cookie })).status, 200);
  assert.equal((await captainLogin(app, 'red', '1357')).status, 401);
  assert.equal((await captainLogin(app, 'red', '8642')).status, 200);

  // 三队 PIN 必须恰好为四位数字且互不相同
  const samePw = await postHost(app, goodKey.cookie, 'changePassword', { target: 'blue', password: '8642' });
  assert.equal(samePw.status, 400);
  const alphaPw = await postHost(app, goodKey.cookie, 'changePassword', { target: 'blue', password: 'BlueNew999' });
  assert.equal(alphaPw.status, 400);

  // 备份文件里不包含密码字段或登录令牌
  const backup = await httpJson(base, '/api/host/backup', { cookie: goodKey.cookie });
  assert.equal(backup.status, 200);
  assert.equal('passwords' in backup.json.game.settings, false);
  assert.ok(!backup.raw.includes('8642'));
  assert.ok(!backup.raw.includes('sessions'));

  // 恢复备份正常工作
  const beforeRev = backup.json.game.rev;
  const restore = await httpJson(base, '/api/host/restore', { method: 'POST', cookie: goodKey.cookie, body: { backup: backup.json } });
  assert.equal(restore.status, 200, restore.raw);
  assert.ok(restore.json.state.rev > beforeRev);
});

test('备份/撤销/重做通过 HTTP 端到端行为一致', async t => {
  const app = await startTestApp(t);
  const base = `http://127.0.0.1:${app.port}`;
  const hc = await hostCookie(app);

  await postHost(app, hc, 'forceTurn', { team: 'blue' });
  await postHost(app, hc, 'giveClue', { word: '天空', number: 2 });
  const gBefore = (await httpJson(base, '/api/host/bootstrap', { cookie: hc })).json.state;
  const r = await postHost(app, hc, 'reveal', { index: 0 });
  assert.equal(r.status, 200);

  const u = await postHost(app, hc, 'undo');
  assert.equal(u.status, 200);
  assert.equal(u.json.state.cards[0].revealed, gBefore.cards[0].revealed);
  assert.equal(u.json.state.clue.word, '天空');
  assert.equal(u.json.state.rev > r.json.state.rev, true, '撤销后 rev 仍单调递增');

  const re = await postHost(app, hc, 'redo');
  assert.equal(re.status, 200);
  assert.equal(re.json.state.cards[0].revealed, true);

  // 开新局后撤销可找回旧牌局
  const oldWords = re.json.state.cards.map(c => c.word).join(',');
  const ng = await postHost(app, hc, 'newGame', { mode: 'fresh' });
  assert.notEqual(ng.json.state.cards.map(c => c.word).join(','), oldWords);
  const u2 = await postHost(app, hc, 'undo');
  assert.equal(u2.json.state.cards.map(c => c.word).join(','), oldWords);
});

test('畸形备份在替换或落盘之前被拒绝，旧牌局可继续且重启仍正常', async t => {
  const rootDir = makeTempRoot(t);
  const app = await startTestApp(t, { rootDir }, true);
  const base = `http://127.0.0.1:${app.port}`;
  const hc = await hostCookie(app);
  const exported = await httpJson(base, '/api/host/backup', { cookie: hc });
  assert.equal(exported.status, 200);
  const before = await httpJson(base, '/api/host/bootstrap', { cookie: hc });
  const savedWords = before.json.state.cards.map(c => c.word);
  const savedRev = before.json.state.rev;

  if (app.service.saveHandle) {
    clearTimeout(app.service.saveHandle);
    app.service.saveHandle = null;
  }
  app.service.saveNow();
  const stateFile = path.join(rootDir, 'data', 'runtime', 'state.json');
  const savedBefore = fs.readFileSync(stateFile, 'utf8');
  const mutations = [
    ['缺少 timer', backup => { delete backup.game.timer; }],
    ['缺少卡牌 tags', backup => { delete backup.game.cards[0].tags; }],
    ['经典模式写入绿队身份', backup => { backup.game.cards[0].role = 'green'; }]
  ];
  for (const [label, mutate] of mutations) {
    const backup = JSON.parse(JSON.stringify(exported.json));
    mutate(backup);
    const res = await httpJson(base, '/api/host/restore', { method: 'POST', cookie: hc, body: { backup } });
    assert.equal(res.status, 400, `${label}: ${res.raw}`);
    assert.equal(res.json.code, 'INVALID_BACKUP');
    const boot = await httpJson(base, '/api/host/bootstrap', { cookie: hc });
    assert.equal(boot.status, 200, `${label} 被拒绝后状态接口仍应可用`);
    assert.deepEqual(boot.json.state.cards.map(c => c.word), savedWords);
    assert.equal(boot.json.state.rev, savedRev, `${label} 被拒绝后不得提交或递增 rev`);
  }
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(fs.readFileSync(stateFile, 'utf8'), savedBefore, '被拒绝的备份不得写入持久化文件');

  await app.stop();
  const app2 = await startTestAppWithoutAutoStop(t, rootDir);
  const hc2 = await hostCookie(app2);
  const boot2 = await httpJson(`http://127.0.0.1:${app2.port}`, '/api/host/bootstrap', { cookie: hc2 });
  assert.equal(boot2.status, 200);
  assert.deepEqual(boot2.json.state.cards.map(c => c.word), savedWords);
  await app2.stop();
});

test('持久化与重启恢复：牌局、计时与已登录队长会话跨重启保留', async t => {
  const rootDir = makeTempRoot(t);
  const app1 = await startTestApp(t, { rootDir }, true);
  const hc1 = await hostCookie(app1);
  const red1 = await captainLogin(app1, 'red');
  assert.equal(red1.status, 200);

  await postHost(app1, hc1, 'forceTurn', { team: 'red' });
  await postHost(app1, hc1, 'giveClue', { word: '持久化', number: 3, force: true });
  await postHost(app1, hc1, 'reveal', { index: 2 });
  app1.service.saveNow();

  const savedWords = app1.service.game.cards.map(c => c.word);
  const savedRound = app1.service.game.round;
  await app1.stop();

  const app2 = await startTestAppWithoutAutoStop(t, rootDir);
  const hc2 = await hostCookie(app2);
  const r = await httpJson(`http://127.0.0.1:${app2.port}`, '/api/host/bootstrap', { cookie: hc2 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.state.cards.map(c => c.word), savedWords);
  assert.equal(r.json.state.round, savedRound);
  assert.equal(r.json.state.cards[2].revealed, app1.service.game.cards[2].revealed);

  // 重启后红队长原 Cookie 免重登
  const stateRed = await httpJson(`http://127.0.0.1:${app2.port}`, '/api/captain/state', { cookie: red1.cookie });
  assert.equal(stateRed.status, 200);
  await app2.stop();
});

async function startTestAppWithoutAutoStop(t, rootDir) {
  // 手动注册到 t.after 只负责兜底，测试内已主动 stop
  const { createApp } = require('../server');
  const app = createApp({
    rootDir,
    persistState: true,
    configOverride: { port: 0, host: '127.0.0.1', openBrowser: false, persistState: true }
  });
  await app.start(0);
  t.after(async () => { await app.stop(); });
  return app;
}

test('干净克隆（未拉取官方词包、无 config.json）开箱可直接开局', async t => {
  const rootDir = makeTempRoot(t);
  fs.rmSync(path.join(rootDir, 'data', 'words', 'official-zh.json'), { force: true });
  assert.equal(fs.existsSync(path.join(rootDir, 'config.json')), false);

  const app = await startTestApp(t, { rootDir }, false);
  const cards = app.service.game.cards;
  assert.equal(cards.length, 25);
  assert.equal(new Set(cards.map(c => c.word)).size, 25);
  assert.equal(app.service.wordBank.get('official-zh'), undefined);
  assert.equal(app.service.game.packMix['classic-plus'], 'add', '无官方词包时自动用原创经典增补默认词包');
  // 还能用默认方案开新一局
  const hc = await hostCookie(app);
  const r = await postHost(app, hc, 'newGame', { mode: 'fresh' });
  assert.equal(r.status, 200, r.raw);
});

test('登录防爆破限流：同 IP 连续错误密码后返回 429', async t => {
  const app = await startTestApp(t);
  let lastStatus = 0;
  for (let i = 0; i < 22; i++) {
    const r = await captainLogin(app, 'red', 'wrong-password-' + i);
    lastStatus = r.status;
  }
  assert.equal(lastStatus, 429);
  // 审计日志记录了失败尝试，但公开 SSE 状态里绝不含这些审计信息
  const pub = app.service.serializeFor('public');
  assert.equal('auditLog' in pub, false);
  assert.ok(app.service.game.auditLog.some(a => a.text.includes('密码错误')));
  assert.equal(fs.existsSync(path.join(app.service.rootDir, 'data', 'words', 'classic-plus.json')), true);
});


test('普通队员接入只见公开牌面，可在本队猜测阶段上报并自动翻牌', async t => {
  const app = await startTestApp(t);
  const base = `http://127.0.0.1:${app.port}`;
  const hc = await hostCookie(app);
  await postHost(app, hc, 'forceTurn', { team: 'red' });

  const red = await httpJson(base, '/api/operative/join', {
    method: 'POST', body: { team: 'red', displayName: '夜莺' }
  });
  const blue = await httpJson(base, '/api/operative/join', {
    method: 'POST', body: { team: 'blue', displayName: '北斗' }
  });
  assert.equal(red.status, 200, red.raw);
  assert.match(red.headers['set-cookie'][0], /cn_op=.*HttpOnly/i);
  assert.equal(red.json.state.viewerRole, 'operative');
  assert.equal(red.json.state.viewerName, '夜莺');
  assert.equal(red.json.state.cards.every(c => c.color === null && !('role' in c)), true);
  assert.equal((await httpJson(base, '/api/captain/state', { cookie: red.cookie })).status, 401);
  assert.equal((await httpJson(base, '/api/host/bootstrap', { cookie: red.cookie })).status, 401);

  const redSse = readNextSseState(base, '/api/events?view=operative', {
    cookie: red.cookie, predicate: s => s.turnStage === 'guess'
  });
  const blueSse = readNextSseState(base, '/api/events?view=operative', {
    cookie: blue.cookie, predicate: s => s.turnStage === 'guess'
  });
  await postHost(app, hc, 'giveClue', { word: '队员上报测试', number: 2, force: true });
  const [redStream, blueStream] = await Promise.all([redSse, blueSse]);
  assert.equal(redStream.viewerTeam, 'red');
  assert.equal(redStream.viewerName, '夜莺', '广播给队员的状态仍要保留其自己的行动代号');
  assert.equal(blueStream.viewerTeam, 'blue', '不同队伍队员 SSE 不得共用视图缓存');
  assert.equal(blueStream.viewerName, '北斗');
  const wrongTurn = await httpJson(base, '/api/operative/guess', {
    method: 'POST', cookie: blue.cookie, body: { index: 0 }
  });
  assert.equal(wrongTurn.status, 403);

  const ownIndex = app.service.game.cards.find(c => c.role === 'red').index;
  const revealed = await httpJson(base, '/api/operative/guess', {
    method: 'POST', cookie: red.cookie, body: { index: ownIndex }
  });
  assert.equal(revealed.status, 200, revealed.raw);
  assert.equal(revealed.json.state.cards[ownIndex].revealed, true);
  assert.equal(revealed.json.state.cards[ownIndex].color, 'red');
  assert.equal(revealed.json.state.cards.filter(c => !c.revealed).every(c => c.color === null && !('role' in c)), true);
  assert.ok(revealed.json.state.history.some(h => h.operativeName === '夜莺'));
  assert.equal(revealed.json.state.lastSignal.operativeName, '夜莺');

  const duplicate = await httpJson(base, '/api/operative/guess', {
    method: 'POST', cookie: red.cookie, body: { index: ownIndex }
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.code, 'ALREADY_REVEALED');

  await postHost(app, hc, 'updateSettings', { settings: { allowOperativeReveal: false } });
  const otherIndex = app.service.game.cards.find(c => !c.revealed).index;
  const disabled = await httpJson(base, '/api/operative/guess', {
    method: 'POST', cookie: red.cookie, body: { index: otherIndex }
  });
  assert.equal(disabled.status, 403);
  assert.equal(disabled.json.code, 'OPERATIVE_REVEAL_DISABLED');

  const token = red.cookie.split('=')[1];
  app.service.sessions.get(token).createdAt = Date.now() - 8 * 24 * 3600 * 1000;
  assert.equal((await httpJson(base, '/api/operative/state', { cookie: red.cookie })).status, 401);
});


test('三队模式 HTTP 全流程：绿队 PIN、队员上报、刺客出局与切回两队踢会话', async t => {
  const app = await startTestApp(t, { configOverride: { greenPassword: '7903' } });
  const base = `http://127.0.0.1:${app.port}`;
  const hc = await hostCookie(app);
  assert.equal((await captainLogin(app, 'green')).status, 400, '经典局不能提前登录绿队');

  await postHost(app, hc, 'updateSettings', { settings: { teamMode: 'triad', startTeamMode: 'red' } });
  const game = await postHost(app, hc, 'newGame', { mode: 'fresh' });
  assert.equal(game.status, 200, game.raw);
  assert.deepEqual(game.json.state.teams, ['red', 'blue', 'green']);
  assert.equal(game.json.state.initialCounts.red, 8);
  assert.equal(game.json.state.initialCounts.blue, 7);
  assert.equal(game.json.state.initialCounts.green, 7);
  assert.equal(game.json.state.cards.filter(c => c.role === 'neutral').length, 2);

  const green = await captainLogin(app, 'green');
  assert.equal(green.status, 200, green.raw);
  assert.equal(green.json.state.cards.every(c => c.color !== null), true);
  const op = await httpJson(base, '/api/operative/join', {
    method: 'POST', body: { team: 'green', displayName: '青苔' }
  });
  assert.equal(op.status, 200, op.raw);
  assert.equal(op.json.state.cards.every(c => c.color === null && !('role' in c)), true);

  await postHost(app, hc, 'forceTurn', { team: 'green' });
  await postHost(app, hc, 'giveClue', { word: '绿队行动', number: 2, team: 'green', force: true });
  const own = app.service.game.cards.find(c => c.role === 'green');
  const hit = await httpJson(base, '/api/operative/guess', {
    method: 'POST', cookie: op.cookie, body: { index: own.index }
  });
  assert.equal(hit.status, 200, hit.raw);
  assert.equal(hit.json.state.cards[own.index].color, 'green');

  const assassin = app.service.game.cards.find(c => c.role === 'assassin');
  const eliminated = await httpJson(base, '/api/operative/guess', {
    method: 'POST', cookie: op.cookie, body: { index: assassin.index }
  });
  assert.equal(eliminated.status, 200, eliminated.raw);
  assert.equal(eliminated.json.state.phase, 'playing');
  assert.deepEqual(eliminated.json.state.eliminatedTeams, ['green']);
  assert.equal(eliminated.json.state.turn, 'red');
  assert.equal(eliminated.json.state.cards.filter(c => !c.revealed).every(c => c.color === null), true);

  await postHost(app, hc, 'updateSettings', { settings: { teamMode: 'classic' } });
  const classic = await postHost(app, hc, 'newGame', { mode: 'fresh' });
  assert.deepEqual(classic.json.state.teams, ['red', 'blue']);
  assert.equal((await httpJson(base, '/api/captain/state', { cookie: green.cookie })).status, 401);
  assert.equal((await httpJson(base, '/api/operative/state', { cookie: op.cookie })).status, 401);
});

test('超大 JSON 请求返回可读的 413，而不是直接断开连接', async t => {
  const app = await startTestApp(t);
  const base = `http://127.0.0.1:${app.port}`;
  const huge = await httpJson(base, '/api/host/login', {
    method: 'POST',
    body: { password: 'x'.repeat(300 * 1024) }
  });
  assert.equal(huge.status, 413, huge.raw);
  assert.equal(huge.json.code, 'BODY_TOO_LARGE');
  assert.match(huge.json.error, /256KB/);
  const health = await httpJson(base, '/api/health');
  assert.equal(health.status, 200, '拒绝超大请求后服务仍可正常响应');
});
