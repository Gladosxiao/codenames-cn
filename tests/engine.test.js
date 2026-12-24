'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/engine');
const { simulate } = require('../tools/simulate-triad');

function makeGame(opts = {}) {
  const words = Array.from({ length: 25 }, (_, i) => `词${i + 1}`);
  return engine.createGame({
    words,
    settings: { ...engine.DEFAULT_SETTINGS, ...(opts.settings || {}) },
    explicitStartTeam: opts.startTeam || 'red',
    seed: opts.seed || 'test-seed-1',
    now: opts.now !== undefined ? opts.now : Date.now()
  });
}

function throwCode(fn, code) {
  assert.throws(fn, err => {
    assert.equal(err.code, code, `期望错误码 ${code}，实际 ${err.code}（${err.message}）`);
    return true;
  });
}

function forceClue(g, word = '大海', number = 2, team = g.turn) {
  engine.giveClue(g, { word, number, team, force: true }, 'host');
}

test('密钥卡生成符合经典 9/8/7/1 分布且词不重复', () => {
  for (let i = 0; i < 50; i++) {
    const start = i % 2 === 0 ? 'red' : 'blue';
    const g = makeGame({ startTeam: start, seed: 's' + i });
    assert.equal(g.cards.length, 25);
    assert.equal(new Set(g.cards.map(c => c.word)).size, 25);
    const count = r => g.cards.filter(c => c.role === r).length;
    assert.equal(count('assassin'), 1);
    assert.equal(count('neutral'), 7);
    assert.equal(count('red') + count('blue'), 17);
    assert.equal(count(start), 9);
    assert.equal(count(engine.otherTeam(start)), 8);
    assert.equal(g.turn, start);
    assert.equal(g.turnStage, 'clue');
  }
});

test('同种子可精确复现密钥与牌面', () => {
  const a = makeGame({ seed: 'fixed-42' });
  const b = makeGame({ seed: 'fixed-42' });
  assert.deepEqual(a.cards.map(c => [c.word, c.role]), b.cards.map(c => [c.word, c.role]));
});

test('线索合法性：空词/非法数字/未翻同词拦截；已翻同词允许；0 线索规则', () => {
  const g = makeGame();
  assert.equal(engine.validateClue(g, '', 2).valid, false);
  assert.equal(engine.validateClue(g, '测试', 1.5).valid, false);
  assert.equal(engine.validateClue(g, '测试', -1).valid, false);
  assert.equal(engine.validateClue(g, '测试', 21).valid, false);

  const w = g.cards[3].word;
  throwCode(() => engine.giveClue(g, { word: w, number: 2 }, 'red'), 'INVALID_CLUE');
  // 空白与符号绕过无效
  throwCode(() => engine.giveClue(g, { word: ` ${w} `, number: 2 }, 'red'), 'INVALID_CLUE');
  // 未发线索前不能进入猜牌；发布后同一条线人不能再发
  forceClue(g, '山川', 2);
  throwCode(() => engine.giveClue(g, { word: '另一词', number: 1 }, 'red'), 'CLUE_ALREADY_GIVEN');
  // host 勾选 replace 可以修正线索
  engine.giveClue(g, { word: '修正词', number: 3, replace: true }, 'host');
  assert.equal(g.clue.word, '修正词');
  assert.equal(g.maxGuesses, 4);

  // 让某张卡翻开后，同词可作为新线索（经典规则）
  const target = g.cards.find(c => c.role === 'red');
  engine.revealCard(g, { index: target.index }, 'red');
  // 把其他未翻词不与该词包含即可通过
  assert.equal(engine.validateClue(g, target.word, 1).errors.some(e => e.includes('完全相同')), false);

  // 0 线索
  const g2 = makeGame({ settings: { allowZeroClue: false } });
  throwCode(() => engine.giveClue(g2, { word: '零线索', number: 0 }, 'red'), 'INVALID_CLUE');
  const g3 = makeGame({ settings: { allowZeroClue: true, allowExtraGuess: false } });
  engine.giveClue(g3, { word: '零线索', number: 0 }, 'red');
  assert.equal(g3.maxGuesses, 1, '0 线索且关闭+1 时仍保留至少 1 次猜测机会');
});

test('strictClue 三种模式的字面重合策略', () => {
  const g = makeGame({ settings: { strictClue: 'standard' } });
  // 构造一个词为「冰箱」
  g.cards[0].word = '冰箱';
  assert.equal(engine.validateClue(g, '冰', 2).errors.length, 0);
  assert.ok(engine.validateClue(g, '冰', 2).warnings.length >= 1);

  g.settings.strictClue = 'strict';
  assert.ok(engine.validateClue(g, '冰', 2).errors.length >= 1);

  g.settings.strictClue = 'loose';
  assert.equal(engine.validateClue(g, '冰箱', 2).errors.length, 0);
});

test('猜牌流程：己方猜中可继续，达上限自动换回合并清空线索与标签', () => {
  const g = makeGame({ startTeam: 'red' });
  // 固定前 6 张为红、其余蓝/民/刺
  g.cards.forEach((c, i) => { c.role = i < 6 ? 'red' : i < 14 ? 'blue' : i < 24 ? 'neutral' : 'assassin'; });
  g.initialCounts = { red: 6, blue: 8 };

  forceClue(g, '大海', 2); // maxGuesses = 3
  assert.equal(g.maxGuesses, 3);
  engine.toggleTag(g, 'red', 10, 'red');
  assert.deepEqual(g.cards[10].tags, ['red']);

  engine.revealCard(g, { index: 0 }, 'red');
  assert.equal(g.turn, 'red');
  assert.equal(g.guessesMade, 1);
  assert.equal(g.lastSignal.kind, 'reveal');

  engine.revealCard(g, { index: 1 }, 'red');
  assert.equal(g.guessesMade, 2);

  engine.revealCard(g, { index: 2 }, 'red');
  assert.equal(g.turn, 'blue', '第 3 次猜中后达到 N+1 上限，自动换蓝队');
  assert.equal(g.turnStage, 'clue');
  assert.equal(g.clue, null);
  assert.equal(g.cards[10].tags.length, 0, '换回合后标签清空');
  assert.equal(g.lastSignal.kind, 'reveal', '翻牌信号保留');
  assert.equal(g.lastSignal.turnEnded, true);
});

test('关闭额外猜测时 N=2 只能猜 2 次；非己方牌立即结束回合', () => {
  const g = makeGame({ settings: { allowExtraGuess: false }, startTeam: 'red' });
  g.cards.forEach((c, i) => { c.role = i < 9 ? 'red' : i < 17 ? 'blue' : i < 24 ? 'neutral' : 'assassin'; });
  g.initialCounts = { red: 9, blue: 8 };
  forceClue(g, '大海', 2);
  assert.equal(g.maxGuesses, 2);

  engine.revealCard(g, { index: 0 }, 'red');
  assert.equal(g.turn, 'red');
  engine.revealCard(g, { index: 1 }, 'red');
  assert.equal(g.turn, 'blue', '猜满 2 次结束');

  // 蓝队回合翻红色（对方）→ 立刻结束回红队，且公开蓝剩余不受影响
  forceClue(g, '蓝天', 1, 'blue');
  engine.revealCard(g, { index: 2 }, 'blue');
  assert.equal(g.turn, 'red');
  assert.equal(engine.computeRemaining(g).blue, 8);

  // 红队回合翻蓝色（对方）→ 公开蓝剩余 -1，回合换蓝队
  forceClue(g, '红色', 1, 'red');
  engine.revealCard(g, { index: 10 }, 'red');
  assert.equal(engine.computeRemaining(g).blue, 7);
  assert.equal(g.turn, 'blue');

  // 翻平民 → 结束回合
  forceClue(g, '路人', 1, 'blue');
  engine.revealCard(g, { index: 18 }, 'blue');
  assert.equal(g.turn, 'red');
});

test('未发线索翻牌保护：非 force 报 BEFORE_CLUE，host force 可强翻', () => {
  const g = makeGame({ startTeam: 'red' });
  throwCode(() => engine.revealCard(g, { index: 0 }, 'red'), 'BEFORE_CLUE');
  throwCode(() => engine.revealCard(g, { index: 0 }, 'host'), 'BEFORE_CLUE');
  engine.revealCard(g, { index: 0, force: true }, 'host');
  assert.equal(g.cards[0].revealed, true);
});

test('胜负判定：全找出获胜、对方回合帮翻最后一张也获胜、刺客立即输、胜场不重复加', () => {
  // 1. 红队找齐 2 个红词获胜
  const g1 = makeGame({ startTeam: 'red' });
  g1.cards.forEach((c, i) => { c.role = i < 2 ? 'red' : i < 10 ? 'blue' : i < 24 ? 'neutral' : 'assassin'; });
  g1.initialCounts = { red: 2, blue: 8 };
  forceClue(g1, '胜利', 2);
  engine.revealCard(g1, { index: 0 }, 'red');
  assert.equal(g1.phase, 'playing');
  engine.revealCard(g1, { index: 1 }, 'red');
  assert.equal(g1.phase, 'over');
  assert.equal(g1.winner, 'red');
  assert.equal(g1.winReason, 'allFound');
  assert.equal(g1.score.red, 1);
  assert.equal(g1.scoreRecorded, true);
  assert.throws(() => engine.revealCard(g1, { index: 2 }, 'red'), err => err.code === 'GAME_OVER');

  // 2. 红队回合翻到蓝队最后一张 → 蓝队获胜
  const g2 = makeGame({ startTeam: 'red' });
  g2.cards.forEach((c, i) => { c.role = i === 0 ? 'blue' : i < 9 ? 'red' : i < 24 ? 'neutral' : 'assassin'; });
  g2.initialCounts = { red: 8, blue: 1 };
  forceClue(g2, '意外', 1);
  engine.revealCard(g2, { index: 0 }, 'red');
  assert.equal(g2.phase, 'over');
  assert.equal(g2.winner, 'blue', '对方回合帮翻最后一张对方词，对方获胜');
  assert.equal(g2.score.blue, 1);

  // 3. 刺客：红队回合翻刺客 → 蓝队胜
  const g3 = makeGame({ startTeam: 'red' });
  const assassinIdx = g3.cards.findIndex(c => c.role === 'assassin');
  forceClue(g3, '试探', 2);
  engine.revealCard(g3, { index: assassinIdx }, 'red');
  assert.equal(g3.phase, 'over');
  assert.equal(g3.winner, 'blue');
  assert.equal(g3.winReason, 'assassin');
  assert.equal(g3.score.blue, 1);
  assert.equal(engine.serializeState(g3, { kind: 'public' }).cards.filter(c => c.color !== null).length, 25, '结束后公开所有底牌');

  // 手动取消结束状态不重复加分
  engine.forceOutcome(g3, null);
  assert.equal(g3.phase, 'playing');
  assert.equal(g3.score.blue, 0, '取消结算回退本次胜场');
});

test('防泄密序列化：投影未翻牌无颜色、无 role 字段、无密钥种子、无敏感设置', () => {
  const g = makeGame();
  g.settings.publicUrl = 'http://example.com';
  const pub = engine.serializeState(g, { kind: 'public' });
  for (const c of pub.cards) {
    assert.equal(c.color, null);
    assert.equal('role' in c, false);
  }
  assert.equal('keySeed' in pub, false);
  assert.equal('auditLog' in pub, false);
  assert.equal('bannedWords' in pub, false);
  assert.equal('strictClue' in pub.settings, false);
  assert.equal('passwords' in pub.settings, false);
  assert.equal(pub.settings.publicUrl, undefined);

  // 开启演示模式后公开颜色；关闭后重新隐藏
  g.settings.showKeyOnScreen = true;
  assert.equal(engine.serializeState(g, { kind: 'public' }).cards.filter(c => c.color !== null).length, 25);
  g.settings.showKeyOnScreen = false;
  assert.equal(engine.serializeState(g, { kind: 'public' }).cards.filter(c => c.color !== null).length, 0);

  // 队长默认看全图；关闭看全图后只看本队+已翻
  const capAll = engine.serializeState(g, { kind: 'captain', team: 'red' });
  assert.equal(capAll.cards.filter(c => c.color !== null).length, 25);
  assert.equal('role' in capAll.cards[0], false);

  g.settings.captainSeesAllKey = false;
  const redCard = g.cards.find(c => c.role === 'blue');
  const capPartial = engine.serializeState(g, { kind: 'captain', team: 'red' });
  assert.equal(capPartial.cards[redCard.index].color, null);
});

test('标签权限：红蓝标签互不误删；开关关闭后队长不能打但 host 可以', () => {
  const g = makeGame();
  engine.toggleTag(g, 'blue', 5, 'blue');
  engine.toggleTag(g, 'red', 5, 'red');
  assert.deepEqual(g.cards[5].tags.sort(), ['blue', 'red']);
  engine.toggleTag(g, 'red', 5, 'red');
  assert.deepEqual(g.cards[5].tags, ['blue']);

  g.settings.allowCaptainTag = false;
  throwCode(() => engine.toggleTag(g, 'red', 6, 'red'), 'TAG_DISABLED');
  engine.toggleTag(g, 'red', 6, 'host');
  assert.deepEqual(g.cards[6].tags, ['red']);
});

test('暂停冻结计时并阻止队长操作；恢复继续计时；running 与 paused 互斥', () => {
  const now = 1700000000000;
  const g = makeGame({ settings: { timerSeconds: 60, autoStartTimerOnClue: true }, now });
  engine.giveClue(g, { word: '计时测试', number: 2, team: 'red' }, 'host', now);
  assert.equal(g.timer.running, true);
  assert.ok(g.timer.endsAt > now);

  engine.setPaused(g, true, now + 5000);
  assert.equal(g.paused, true);
  assert.equal(g.timer.running, false);
  assert.equal(g.timer.remainingMs, 55000);
  assert.equal(g.resumeTimerOnUnpause, true);

  throwCode(() => engine.giveClue(g, { word: 'xx', number: 1 }, 'blue'), 'PAUSED');
  throwCode(() => engine.revealCard(g, { index: 0 }, 'red'), 'PAUSED');
  throwCode(() => engine.setTimer(g, { action: 'start' }, now + 6000), 'PAUSED');

  engine.setPaused(g, false, now + 20000);
  assert.equal(g.paused, false);
  assert.equal(g.timer.running, true);
  assert.equal(g.timer.endsAt, now + 20000 + 55000);
});

test('计时到期：默认只提醒；开启 timerAutoEndTurn 时猜牌阶段自动换人且保留 timeout 信号', () => {
  const now = Date.now();
  const g = makeGame({ settings: { timerAutoEndTurn: false } });
  forceClue(g, '时间', 2);
  const deadline = g.timer.endsAt;
  assert.equal(engine.expireTimerIfNeeded(g, deadline - 10), false);
  assert.equal(engine.expireTimerIfNeeded(g, deadline), true);
  assert.equal(g.timer.timedOut, true);
  assert.equal(g.timer.running, false);
  assert.equal(g.turn, 'red');
  assert.equal(g.lastSignal.kind, 'timeout');

  const g2 = makeGame({ settings: { timerAutoEndTurn: true, autoStartTimerOnTurn: false } });
  forceClue(g2, '时间', 2);
  assert.equal(engine.expireTimerIfNeeded(g2, g2.timer.endsAt), true);
  assert.equal(g2.turn, 'blue');
  assert.equal(g2.lastSignal.kind, 'timeout');

  // 线索阶段超时不会因为没有发线索而误换队
  const g3 = makeGame({ settings: { timerAutoEndTurn: true, autoStartTimerOnTurn: true } });
  assert.equal(g3.timer.running, true);
  assert.equal(engine.expireTimerIfNeeded(g3, g3.timer.endsAt), true);
  assert.equal(g3.turn, 'red');
});

test('自定义启动秒数只作用于当前计时，重置把默认时长夹回 5～3600 秒', () => {
  const g = makeGame({ settings: { timerSeconds: 60 } });
  engine.setTimer(g, { action: 'start', seconds: 1 }, 1000);
  assert.equal(g.timer.durationSec, 1);
  assert.equal(g.timer.running, true);
  assert.equal(g.settings.timerSeconds, 60, '临时启动不应降低持久化的默认计时设置');

  engine.setTimer(g, { action: 'reset', seconds: 1 }, 2000);
  assert.equal(g.timer.durationSec, 5);
  assert.equal(g.timer.remainingMs, 5000);
  assert.equal(g.timer.running, false);
  assert.equal(g.settings.timerSeconds, 5);
});

test('快照回滚只恢复牌局字段，不冲掉后台刚改的设置与密码无关字段', () => {
  const g = makeGame();
  const snap = engine.takeSnapshot(g);
  forceClue(g, '会变', 1);
  engine.revealCard(g, { index: 0 }, 'red');
  g.settings.colorblind = true; // 翻牌之后主持人改的显示设置
  engine.applySnapshot(g, snap);
  assert.equal(g.cards[0].revealed, false);
  assert.equal(g.clue, null);
  assert.equal(g.turnStage, 'clue');
  assert.equal(g.settings.colorblind, true, '撤销翻牌不应把后改的设置退回');
});


test('三队模式使用 25 词、先手 8 / 其余 7 / 2 平民 / 1 刺客并可种子复现', () => {
  for (const start of ['red', 'blue', 'green']) {
    const g = makeGame({ startTeam: start, seed: `triad-${start}`, settings: { teamMode: 'triad' } });
    const count = role => g.cards.filter(c => c.role === role).length;
    assert.deepEqual(g.teams, ['red', 'blue', 'green']);
    assert.equal(g.teamMode, 'triad');
    assert.equal(g.cards.length, 25);
    assert.equal(count(start), 8);
    for (const team of g.teams.filter(team => team !== start)) assert.equal(count(team), 7);
    assert.equal(count('neutral'), 2);
    assert.equal(count('assassin'), 1);
    assert.equal(g.initialCounts[start], 8);
    const copy = makeGame({ startTeam: start, seed: `triad-${start}`, settings: { teamMode: 'triad' } });
    assert.deepEqual(g.cards.map(c => [c.word, c.role]), copy.cards.map(c => [c.word, c.role]));
  }
});

test('三队回合按红蓝绿循环，刺客只淘汰行动队且其余两队继续', () => {
  const g = makeGame({ settings: { teamMode: 'triad' }, startTeam: 'red' });
  assert.equal(engine.otherTeam('red', g.teams), 'blue');
  assert.equal(engine.otherTeam('blue', g.teams), 'green');
  assert.equal(engine.otherTeam('green', g.teams), 'red');
  forceClue(g, '三队线索', 2, 'red');
  const assassin = g.cards.find(c => c.role === 'assassin');
  const result = engine.revealCard(g, { index: assassin.index, operativeName: '夜莺' }, 'red');
  assert.equal(result.outcome, 'assassin-eliminated');
  assert.equal(g.phase, 'playing');
  assert.equal(g.winner, null);
  assert.deepEqual(g.eliminatedTeams, ['red']);
  assert.equal(g.turn, 'blue');
  assert.equal(g.lastSignal.kind, 'assassin');
  assert.equal(g.lastSignal.continuing, true);
  assert.equal(g.lastSignal.operativeName, '夜莺');

  engine.endTurn(g, { toTeam: 'green' }, 'host');
  engine.endTurn(g, {}, 'host');
  assert.equal(g.turn, 'blue', '回合切换跳过已出局的红队');

  engine.unrevealCard(g, assassin.index);
  assert.deepEqual(g.eliminatedTeams, [], '盖回刺客牌同时恢复队伍资格');
  assert.equal(g.elimination, null);
});

test('三队任一队找齐即获胜，公开序列化只暴露已翻颜色', () => {
  const g = makeGame({ settings: { teamMode: 'triad' }, startTeam: 'green' });
  for (const card of g.cards.filter(c => c.role === 'green').slice(0, -1)) card.revealed = true;
  forceClue(g, '绿队终局', 1, 'green');
  const last = g.cards.find(c => c.role === 'green' && !c.revealed);
  engine.revealCard(g, { index: last.index }, 'green');
  assert.equal(g.phase, 'over');
  assert.equal(g.winner, 'green');
  assert.equal(g.score.green, 1);

  const hiddenGame = makeGame({ settings: { teamMode: 'triad' }, startTeam: 'green' });
  const pub = engine.serializeState(hiddenGame, { kind: 'public' });
  assert.deepEqual(pub.teams, ['red', 'blue', 'green']);
  assert.equal(pub.cards.every(c => c.color === null && !('role' in c)), true);
  const cap = engine.serializeState(hiddenGame, { kind: 'captain', team: 'green' });
  assert.equal(cap.cards.filter(c => c.color !== null).length, 25);
  assert.equal(cap.viewerTeam, 'green');
});

test('暂停中代发线索保持计时器冻结，继续后才恢复倒计时', () => {
  const g = makeGame();
  engine.setPaused(g, true, 1000);
  engine.giveClue(g, { word: '暂停代录', number: 2, force: true }, 'host', 1100);
  assert.equal(g.paused, true);
  assert.equal(g.timer.running, false);
  assert.equal(g.timer.endsAt, null);
  assert.equal(g.resumeTimerOnUnpause, true);
  engine.setPaused(g, false, 2000);
  assert.equal(g.timer.running, true);
  assert.equal(g.timer.endsAt, 2000 + g.timer.remainingMs);
});

test('三队出局队伍不能行动、被代发线索、打标签或被判胜', () => {
  const g = makeGame({ settings: { teamMode: 'triad' }, startTeam: 'red' });
  forceClue(g, '三队线索', 2, 'red');
  const assassin = g.cards.find(c => c.role === 'assassin');
  engine.revealCard(g, { index: assassin.index }, 'red');
  assert.equal(g.turn, 'blue');
  assert.deepEqual(g.eliminatedTeams, ['red']);
  const otherIndex = g.cards.find(c => !c.revealed).index;
  const frozen = JSON.stringify(g);

  throwCode(() => engine.giveClue(g, { word: '亡者线索', number: 1, team: 'red', force: true }, 'host'), 'TEAM_ELIMINATED');
  throwCode(() => engine.endTurn(g, { toTeam: 'red' }, 'host'), 'TEAM_ELIMINATED');
  throwCode(() => engine.revealCard(g, { index: otherIndex }, 'red'), 'TEAM_ELIMINATED');
  throwCode(() => engine.toggleTag(g, 'red', otherIndex, 'red'), 'TEAM_ELIMINATED');
  throwCode(() => engine.forceOutcome(g, 'red'), 'TEAM_ELIMINATED');
  assert.equal(JSON.stringify(g), frozen, '被拒绝的出局队操作不得改变牌局');

  // 出局限制只针对参赛行动，不阻断主持人操作仍在场队伍或打调试标签。
  engine.giveClue(g, { word: '蓝队线索', number: 1, team: 'blue' }, 'host');
  assert.equal(g.clue.team, 'blue');
  engine.toggleTag(g, 'red', otherIndex, 'host');
  assert.deepEqual(g.cards[otherIndex].tags, ['red']);
});

test('改底牌只接受当前模式的身份，三队模式可设置绿队底牌', () => {
  const g = makeGame();
  const originalRole = g.cards[0].role;
  throwCode(() => engine.setCardRole(g, 0, 'green'), 'INVALID_ROLE');
  throwCode(() => engine.setCardRole(g, 0, 'unknown'), 'INVALID_ROLE');
  assert.equal(g.cards[0].role, originalRole);

  const triad = makeGame({ settings: { teamMode: 'triad' } });
  engine.setCardRole(triad, 0, 'green');
  assert.equal(triad.cards[0].role, 'green');
  engine.setCardRole(triad, 1, 'neutral');
  assert.equal(triad.cards[1].role, 'neutral');
});

test('盖回胜牌或取消结算后恢复获胜前计时，未启动的计时器不误启动', () => {
  const g = makeGame({ settings: { autoStartTimerOnClue: true, timerSeconds: 60 } });
  g.cards.forEach((c, i) => { c.role = i === 0 ? 'red' : i < 10 ? 'blue' : i < 24 ? 'neutral' : 'assassin'; });
  g.initialCounts = { red: 1, blue: 9 };
  engine.giveClue(g, { word: '恢复计时', number: 1 }, 'host');
  engine.revealCard(g, { index: 0 }, 'red');
  assert.equal(g.phase, 'over');
  assert.equal(g.timer.running, false);
  const remainingAtWin = g.timer.remainingMs;
  assert.ok(remainingAtWin > 0);

  const resumeAt = Date.now() + 1000;
  engine.unrevealCard(g, 0, resumeAt);
  assert.equal(g.phase, 'playing');
  assert.equal(g.timer.running, true);
  assert.equal(g.timer.remainingMs, remainingAtWin);
  assert.equal(g.timer.endsAt, resumeAt + remainingAtWin);

  engine.forceOutcome(g, 'red');
  assert.equal(g.timer.running, false);
  const remainingAtManualWin = g.timer.remainingMs;
  const cancelAt = Date.now();
  engine.forceOutcome(g, null);
  assert.equal(g.timer.running, true);
  assert.equal(g.timer.remainingMs, remainingAtManualWin);
  assert.ok(g.timer.endsAt > cancelAt);

  const neverStarted = makeGame({ settings: { autoStartTimerOnClue: false } });
  forceClue(neverStarted, '不启动', 1);
  assert.equal(neverStarted.timer.running, false);
  engine.forceOutcome(neverStarted, 'red');
  engine.forceOutcome(neverStarted, null);
  assert.equal(neverStarted.timer.running, false);
  assert.equal(neverStarted.timer.endsAt, null);
});

test('计时快照以剩余时长重锚，已耗尽的快照不会恢复为运行中', () => {
  const base = 1700000000000;
  const g = makeGame({ now: base, settings: { autoStartTimerOnClue: true, timerSeconds: 30 } });
  engine.giveClue(g, { word: '快照计时', number: 1 }, 'host', base);
  const snap = engine.takeSnapshot(g, base + 5000);
  engine.applySnapshot(g, snap, base + 100000);
  assert.equal(g.timer.running, true);
  assert.equal(g.timer.remainingMs, 25000);
  assert.equal(g.timer.endsAt, base + 125000);
  assert.equal(g.timer.timedOut, false);

  const exhausted = engine.takeSnapshot(g, base + 125000);
  engine.applySnapshot(g, exhausted, base + 200000);
  assert.equal(g.timer.running, false);
  assert.equal(g.timer.endsAt, null);
  assert.equal(g.timer.remainingMs, 0);
  assert.equal(g.timer.timedOut, true, '撤销不能复活已到期的绝对时间戳');
});


test('蒙特卡洛回归：先手补偿方案降低行动位胜率极差且对局均可收敛', () => {
  const balanced = simulate({ games: 4000, scheme: 'balanced', accuracy: 0.78, seed: 'regression-balanced' });
  const compensated = simulate({ games: 4000, scheme: 'compensated', accuracy: 0.78, seed: 'regression-compensated' });
  assert.ok(compensated.maxPositionSpreadPoints < balanced.maxPositionSpreadPoints);
  assert.equal(compensated.reasons.stalled, 0);
  assert.equal(compensated.reasons.allFound, 100);
  assert.ok(compensated.averageTurns > 3 && compensated.averageTurns < 30);
});
