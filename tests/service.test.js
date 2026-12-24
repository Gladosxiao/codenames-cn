'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { GameService } = require('../src/service');
const { makeTempRoot } = require('./helpers');

function makeService(t) {
  const rootDir = makeTempRoot(t);
  const config = {
    redPassword: '1357',
    bluePassword: '2468',
    greenPassword: '7903',
    hostPassword: '998877',
    hostKey: 'service-test-host-key',
    basePath: '',
    persistState: false
  };
  const service = new GameService({
    rootDir,
    config,
    configFile: path.join(rootDir, 'config.json'),
    persistState: false
  });
  t.after(() => service.close());
  return service;
}

function attachSse(service, options) {
  const client = { raw: '', ended: false };
  const res = {
    write(chunk) { client.raw += String(chunk); return true; },
    end() { client.ended = true; },
    destroy() { client.ended = true; }
  };
  client.id = service.addSseClient({ res, ip: '192.0.2.10', ...options });
  return client;
}

test('退出登录会立即关闭队长和队员的 SSE，且在线设备统计归零', t => {
  const service = makeService(t);
  const captain = service.loginCaptain('red', '1357', '192.0.2.10');
  const captainSse = attachSse(service, { kind: 'captain', team: 'red', sessionToken: captain.token });
  assert.match(captainSse.raw, /event: state/);
  captainSse.raw = '';

  service.logoutCaptain(captain.token);
  assert.equal(captainSse.ended, true);
  assert.match(captainSse.raw, /event: kicked/);
  assert.equal(captainSse.raw.includes('event: state'), false);
  assert.equal(service.sessions.has(captain.token), false);
  assert.equal(service.getPresence().red.devices, 0);

  const operative = service.joinOperative('blue', '夜莺', '192.0.2.11');
  const operativeSse = attachSse(service, {
    kind: 'operative', team: 'blue', sessionToken: operative.token, viewerName: operative.displayName
  });
  assert.match(operativeSse.raw, /event: state/);
  operativeSse.raw = '';
  service.logoutCaptain(operative.token);
  assert.equal(operativeSse.ended, true);
  assert.match(operativeSse.raw, /event: kicked/);
  assert.equal(operativeSse.raw.includes('event: state'), false);
  assert.equal(service.sessions.has(operative.token), false);
  assert.equal(service.getPresence().blue.operatives, 0);
});

test('过期会话在下一次广播前被清除并收到 kicked，而不是继续收到密钥状态', t => {
  const service = makeService(t);
  const session = service.loginCaptain('red', '1357', '192.0.2.10');
  const sse = attachSse(service, { kind: 'captain', team: 'red', sessionToken: session.token });
  sse.raw = '';
  session.createdAt = Date.now() - 8 * 24 * 3600 * 1000;

  service.broadcastNow();
  assert.equal(sse.ended, true);
  assert.match(sse.raw, /event: kicked/);
  assert.equal(sse.raw.includes('event: state'), false);
  assert.equal(sse.raw.includes('"cards"'), false);
  assert.equal(service.sessions.has(session.token), false);
  assert.equal(service.getPresence().red.devices, 0);
});

test('在线状态查询不会把已过期的队长会话或 SSE 设备算作在线', t => {
  const service = makeService(t);
  const session = service.loginCaptain('red', '1357', '192.0.2.10');
  const sse = attachSse(service, { kind: 'captain', team: 'red', sessionToken: session.token });
  sse.raw = '';
  session.createdAt = Date.now() - 8 * 24 * 3600 * 1000;

  const presence = service.getPresence();
  assert.equal(presence.red.devices, 0);
  assert.equal(presence.red.sessions, 0);
  assert.equal(presence.red.online, false);
  assert.equal(service.sessions.has(session.token), false);
  assert.equal(sse.ended, true);
  assert.match(sse.raw, /event: kicked/);
  assert.equal(sse.raw.includes('event: state'), false);
});

test('撤销切回两队时吊销绿队会话与 SSE；再次进入三队也不能复用旧 Cookie', t => {
  const service = makeService(t);
  service.hostAction('updateSettings', { settings: { teamMode: 'triad' } });
  service.hostAction('newGame', { mode: 'fresh' });
  assert.equal(service.game.teamMode, 'triad');
  const greenCaptain = service.loginCaptain('green', '7903', '192.0.2.20');
  const greenOperative = service.joinOperative('green', '青苔', '192.0.2.21');
  const captainSse = attachSse(service, { kind: 'captain', team: 'green', sessionToken: greenCaptain.token });
  const operativeSse = attachSse(service, {
    kind: 'operative', team: 'green', sessionToken: greenOperative.token, viewerName: greenOperative.displayName
  });
  captainSse.raw = '';
  operativeSse.raw = '';

  service.hostAction('undo');
  assert.equal(service.game.teamMode, 'classic');
  assert.deepEqual(service.game.teams, ['red', 'blue']);
  assert.equal(service.sessions.has(greenCaptain.token), false);
  assert.equal(service.sessions.has(greenOperative.token), false);
  for (const sse of [captainSse, operativeSse]) {
    assert.equal(sse.ended, true);
    assert.match(sse.raw, /event: kicked/);
    assert.equal(sse.raw.includes('event: state'), false);
  }

  service.hostAction('updateSettings', { settings: { teamMode: 'triad' } });
  service.hostAction('newGame', { mode: 'fresh' });
  assert.equal(service.game.teamMode, 'triad');
  assert.equal(service.getSession(greenCaptain.token), null);
  assert.equal(service.getSession(greenOperative.token), null);
});

test('恢复旧模式备份时立即吊销被移除队伍的会话与 SSE，重新开局也不复活', t => {
  const service = makeService(t);
  const backup = JSON.parse(JSON.stringify(service.getExportBackup()));
  assert.equal(backup.game.teamMode, 'classic');
  service.hostAction('updateSettings', { settings: { teamMode: 'triad' } });
  service.hostAction('newGame', { mode: 'fresh' });
  const greenCaptain = service.loginCaptain('green', '7903', '192.0.2.30');
  const greenOperative = service.joinOperative('green', '青苔', '192.0.2.31');
  const sse = attachSse(service, { kind: 'captain', team: 'green', sessionToken: greenCaptain.token });
  sse.raw = '';

  service.hostAction('restoreBackup', { backup });
  assert.equal(service.game.teamMode, 'classic');
  assert.equal(service.sessions.has(greenCaptain.token), false);
  assert.equal(service.sessions.has(greenOperative.token), false);
  assert.equal(sse.ended, true);
  assert.match(sse.raw, /event: kicked/);
  assert.equal(sse.raw.includes('event: state'), false);

  service.hostAction('updateSettings', { settings: { teamMode: 'triad' } });
  service.hostAction('newGame', { mode: 'fresh' });
  assert.equal(service.getSession(greenCaptain.token), null);
  assert.equal(service.getSession(greenOperative.token), null);
});

test('计时到期自动换回合后撤销不会立刻再次到期，重做栈保留且牌局不被回滚覆盖', async t => {
  const service = makeService(t);
  service.hostAction('updateSettings', { settings: { timerAutoEndTurn: true } });
  service.hostAction('giveClue', { word: '倒计时', number: 2, force: true });
  service.hostAction('timer', { action: 'start', seconds: 1 });
  const originalTurn = service.game.turn;
  service.game.timer.endsAt = Date.now() - 5;

  const undoBeforeExpiry = service.undoStack.length;
  service.onTimerFire();
  assert.equal(service.game.phase, 'playing');
  assert.notEqual(service.game.turn, originalTurn, '到期应先触发自动换回合');
  assert.equal(service.undoStack.length, undoBeforeExpiry + 1);

  service.hostAction('undo');
  assert.equal(service.game.turn, originalTurn, '撤销应恢复计时结束前的回合');
  assert.equal(service.game.timer.running, false);
  assert.equal(service.game.timer.endsAt, null);
  assert.equal(service.game.timer.timedOut, true);
  const undoAfter = service.undoStack.length;
  const redoAfter = service.redoStack.length;
  const revAfter = service.game.rev;
  assert.equal(redoAfter, 1);

  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(service.undoStack.length, undoAfter, '撤销后不得再次产生计时器归零快照');
  assert.equal(service.redoStack.length, redoAfter, '重做机会不得被再次到期清空');
  assert.equal(service.game.rev, revAfter);
  assert.equal(service.game.turn, originalTurn);
  assert.equal(service.game.timer.running, false);
  assert.equal(service.timerHandle, null);
});
