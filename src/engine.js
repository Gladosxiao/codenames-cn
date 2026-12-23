'use strict';

const { GameError, createRng, clone, cleanDisplayText, normalizeWord, teamLabel, randomHex } = require('./util');

const ROLES = ['red', 'blue', 'neutral', 'assassin'];

const DEFAULT_SETTINGS = Object.freeze({
  allowExtraGuess: true,
  allowZeroClue: true,
  strictClue: 'standard',
  captainSeesAllKey: true,
  allowCaptainReveal: false,
  allowCaptainTag: true,

  timerSeconds: 90,
  autoStartTimerOnClue: true,
  autoStartTimerOnTurn: false,
  timerAutoEndTurn: false,

  colorblind: false,
  soundEnabled: true,
  screenTheme: 'dark',
  fontScale: 1,
  showKeyOnScreen: false,
  quickRevealHost: true,

  startTeamMode: 'random',
  autoAwardScore: true,
  publicUrl: ''
});

const PUBLIC_SETTING_KEYS = [
  'colorblind', 'soundEnabled', 'screenTheme', 'fontScale', 'showKeyOnScreen', 'allowCaptainTag'
];

const CAPTAIN_EXTRA_SETTING_KEYS = ['allowCaptainReveal', 'captainSeesAllKey'];

const GAMEPLAY_FIELDS = [
  'phase', 'winner', 'winReason', 'turn', 'startingTeam', 'turnStage', 'clue',
  'guessesMade', 'maxGuesses', 'cards', 'score', 'scoreRecorded', 'lastAwardedWinner',
  'timer', 'paused', 'resumeTimerOnUnpause', 'lastRevealedIndex', 'round',
  'gamesFinished', 'initialCounts', 'packStats', 'keySeed', 'lastStartTeam'
];

function otherTeam(team) {
  return team === 'red' ? 'blue' : 'red';
}

function clampNumber(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeSettingsPatch(current, patch) {
  if (!patch || typeof patch !== 'object') return { ...current };
  const next = { ...current };
  const boolKeys = [
    'allowExtraGuess', 'allowZeroClue', 'captainSeesAllKey', 'allowCaptainReveal', 'allowCaptainTag',
    'autoStartTimerOnClue', 'autoStartTimerOnTurn', 'timerAutoEndTurn', 'colorblind', 'soundEnabled',
    'showKeyOnScreen', 'quickRevealHost', 'autoAwardScore'
  ];
  for (const k of boolKeys) {
    if (k in patch) next[k] = Boolean(patch[k]);
  }
  if ('strictClue' in patch) {
    if (!['loose', 'standard', 'strict'].includes(patch.strictClue)) {
      throw new GameError('strictClue 必须是 loose / standard / strict');
    }
    next.strictClue = patch.strictClue;
  }
  if ('screenTheme' in patch) {
    if (!['dark', 'light'].includes(patch.screenTheme)) throw new GameError('screenTheme 必须是 dark / light');
    next.screenTheme = patch.screenTheme;
  }
  if ('fontScale' in patch) {
    next.fontScale = clampNumber(patch.fontScale, 0.8, 1.5, 1);
  }
  if ('timerSeconds' in patch) {
    next.timerSeconds = Math.round(clampNumber(patch.timerSeconds, 5, 3600, 90));
  }
  if ('startTeamMode' in patch) {
    if (!['random', 'red', 'blue', 'alternate'].includes(patch.startTeamMode)) {
      throw new GameError('startTeamMode 必须是 random / red / blue / alternate');
    }
    next.startTeamMode = patch.startTeamMode;
  }
  if ('publicUrl' in patch) {
    let u = String(patch.publicUrl || '').trim().slice(0, 200);
    if (u && !/^https?:\/\//i.test(u)) u = `http://${u}`;
    next.publicUrl = u.replace(/\/+$/, '');
  }
  return next;
}

function computeTimerRemaining(timer, now = Date.now()) {
  if (!timer) return 0;
  if (timer.running && timer.endsAt != null) {
    return Math.max(0, timer.endsAt - now);
  }
  return Math.max(0, timer.remainingMs || 0);
}

function startTimerFresh(timer, durationSec, now = Date.now()) {
  const ms = Math.max(1000, Math.round(durationSec * 1000));
  timer.durationSec = Math.round(durationSec);
  timer.running = true;
  timer.remainingMs = ms;
  timer.endsAt = now + ms;
  timer.timedOut = false;
}

function nextSeq(game) {
  game.seq = (game.seq || 0) + 1;
  return game.seq;
}

function pushHistory(game, type, text, actor = 'system', extra = {}) {
  game.history = Array.isArray(game.history) ? game.history : [];
  game.history.push({
    id: nextSeq(game),
    ts: Date.now(),
    type,
    text: String(text),
    actor,
    ...extra
  });
  if (game.history.length > 120) game.history = game.history.slice(-120);
}

function pushAudit(game, text, actor = 'host', extra = {}) {
  game.auditLog = Array.isArray(game.auditLog) ? game.auditLog : [];
  game.auditLog.push({ id: nextSeq(game), ts: Date.now(), text: String(text), actor, ...extra });
  if (game.auditLog.length > 300) game.auditLog = game.auditLog.slice(-300);
}

function emitSignal(game, kind, data = {}) {
  game.lastSignal = { seq: nextSeq(game), kind, ts: Date.now(), ...data };
}

function generateRoles(startingTeam, rng) {
  const roles = [
    ...Array(startingTeam === 'red' ? 9 : 8).fill('red'),
    ...Array(startingTeam === 'blue' ? 9 : 8).fill('blue'),
    ...Array(7).fill('neutral'),
    'assassin'
  ];
  return rng.shuffle(roles);
}

function resolveStartingTeam(settings, prevStartingTeam, rng, explicitStartTeam) {
  if (explicitStartTeam === 'red' || explicitStartTeam === 'blue') return explicitStartTeam;
  const mode = settings.startTeamMode || 'random';
  if (mode === 'red' || mode === 'blue') return mode;
  if (mode === 'alternate') return prevStartingTeam ? otherTeam(prevStartingTeam) : (rng.next() < 0.5 ? 'red' : 'blue');
  return rng.next() < 0.5 ? 'red' : 'blue';
}

function buildCardsFromWords(words, roles) {
  return words.map((word, index) => ({
    index,
    word: String(word),
    role: roles[index],
    revealed: false,
    revealedAt: null,
    revealedBy: null,
    tags: []
  }));
}

function createGame(options) {
  const {
    words,
    packStats = [],
    settings: rawSettings,
    packMix = {},
    bannedWords = [],
    prev = null,
    mode = 'fresh',
    explicitStartTeam = undefined,
    seed = undefined,
    now = Date.now()
  } = options;

  if (!Array.isArray(words) || words.length !== 25) {
    throw new GameError('开局必须提供 25 个词', 500, 'BAD_WORD_COUNT');
  }
  const settings = sanitizeSettingsPatch({ ...DEFAULT_SETTINGS }, rawSettings || {});
  const rng = createRng(seed || randomHex(8));

  const startingTeam = resolveStartingTeam(
    settings,
    prev ? prev.startingTeam : null,
    rng,
    explicitStartTeam
  );
  // fresh / sameWordsNewKey / shuffleWordsNewKey 均使用相同次数的 PRNG 分配新密钥，保证同种子结果稳定
  const roles = generateRoles(startingTeam, rng);
  const finalWords = mode === 'shuffleWordsNewKey' && prev ? rng.shuffle(words.map(String)) : words.map(String);

  const cards = buildCardsFromWords(finalWords, roles);
  const initialCounts = {
    red: cards.filter(c => c.role === 'red').length,
    blue: cards.filter(c => c.role === 'blue').length
  };

  const timerSec = settings.timerSeconds;
  const timer = {
    durationSec: timerSec,
    running: settings.autoStartTimerOnTurn,
    endsAt: settings.autoStartTimerOnTurn ? now + timerSec * 1000 : null,
    remainingMs: timerSec * 1000,
    timedOut: false
  };

  const game = {
    version: 1,
    rev: prev ? prev.rev + 1 : 1,
    seq: prev ? prev.seq || 0 : 0,
    createdAt: prev ? prev.createdAt : now,
    updatedAt: now,
    phase: 'playing',
    winner: null,
    winReason: null,
    turn: startingTeam,
    startingTeam,
    lastStartTeam: startingTeam,
    turnStage: 'clue',
    clue: null,
    guessesMade: 0,
    maxGuesses: 0,
    cards,
    initialCounts,
    score: prev && prev.score ? { red: Number(prev.score.red) || 0, blue: Number(prev.score.blue) || 0 } : { red: 0, blue: 0 },
    scoreRecorded: false,
    lastAwardedWinner: null,
    round: prev ? (Number(prev.round) || 1) + 1 : 1,
    gamesFinished: prev ? Number(prev.gamesFinished) || 0 : 0,
    paused: false,
    resumeTimerOnUnpause: false,
    lastRevealedIndex: null,
    timer,
    settings,
    packMix: { ...packMix },
    bannedWords: Array.isArray(bannedWords) ? bannedWords.slice() : [],
    packStats: Array.isArray(packStats) ? packStats : [],
    keySeed: rng.seed,
    notice: '',
    lastSignal: { seq: 0, kind: 'init', ts: now },
    history: prev && Array.isArray(prev.history) ? prev.history.slice(-40) : [],
    auditLog: prev && Array.isArray(prev.auditLog) ? prev.auditLog.slice(-100) : []
  };

  pushHistory(game, 'game', `第 ${game.round} 局开始：${teamLabel(startingTeam)}先手（${initialCounts.red === 9 ? '红 9 蓝 8' : '红 8 蓝 9'}），刺客已就位`, 'system');
  pushAudit(game, `开局 mode=${mode} seed=${game.keySeed} 先手=${startingTeam}`, 'system');
  emitSignal(game, 'newGame', { team: startingTeam });
  return game;
}

function takeSnapshot(game) {
  const snap = {};
  for (const k of GAMEPLAY_FIELDS) snap[k] = clone(game[k]);
  return snap;
}

function applySnapshot(game, snap) {
  for (const k of GAMEPLAY_FIELDS) {
    if (k in snap) game[k] = clone(snap[k]);
  }
}

function unrevealedCountOfRole(game, role) {
  return game.cards.reduce((n, c) => n + (c.role === role && !c.revealed ? 1 : 0), 0);
}

function computeRemaining(game) {
  const revealedRed = game.cards.reduce((n, c) => n + (c.revealed && c.role === 'red' ? 1 : 0), 0);
  const revealedBlue = game.cards.reduce((n, c) => n + (c.revealed && c.role === 'blue' ? 1 : 0), 0);
  return {
    red: Math.max(0, game.initialCounts.red - revealedRed),
    blue: Math.max(0, game.initialCounts.blue - revealedBlue)
  };
}

function validateClue(game, rawWord, rawNumber, rawUnlimited) {
  const errors = [];
  const warnings = [];
  const word = cleanDisplayText(rawWord, 24).replace(/\s+/g, '');
  const unlimited = Boolean(rawUnlimited);
  let number = 0;
  if (!unlimited) {
    number = Number(rawNumber);
    if (!Number.isInteger(number) || number < 0 || number > 20) {
      errors.push('线索数字必须是 0～20 的整数（或勾选 ∞ 无限）');
    }
  }
  if (!word) errors.push('线索词不能为空');
  if (word.length > 20) errors.push('线索词过长（最多 20 字）');
  if (word && /[^\p{L}\p{N}\p{Script=Han}]/u.test(word)) {
    // 中文/英文/数字之外的符号给出提示而不直接拦截，兼容特殊约定词
    warnings.push('线索包含特殊符号，请确认符合现场约定');
  }

  const mode = game.settings.strictClue || 'standard';
  const norm = normalizeWord(word);
  if (norm && mode !== 'loose') {
    for (const c of game.cards) {
      if (c.revealed) continue;
      const cn = normalizeWord(c.word);
      if (!cn) continue;
      if (cn === norm) {
        errors.push(`线索「${word}」与场上未翻开的词「${c.word}」完全相同`);
      } else if (cn.length >= 1 && norm.length >= 1 && (norm.includes(cn) || cn.includes(norm))) {
        const msg = `线索「${word}」与未翻词「${c.word}」存在包含关系`;
        if (mode === 'strict') errors.push(msg);
        else warnings.push(`${msg}（字面重合提醒，请自行把握）`);
      }
    }
  }

  if (!unlimited && number === 0 && !game.settings.allowZeroClue) {
    errors.push('当前规则关闭了 0 线索');
  }

  return { valid: errors.length === 0, word, number: unlimited ? -1 : number, unlimited, errors, warnings };
}

function resetTurnState(game, now = Date.now()) {
  game.turnStage = 'clue';
  game.clue = null;
  game.guessesMade = 0;
  game.maxGuesses = 0;
  game.lastRevealedIndex = null;
  for (const c of game.cards) c.tags = [];
  const sec = game.settings.timerSeconds || 90;
  game.timer = {
    durationSec: sec,
    running: Boolean(game.settings.autoStartTimerOnTurn),
    endsAt: game.settings.autoStartTimerOnTurn ? now + sec * 1000 : null,
    remainingMs: sec * 1000,
    timedOut: false
  };
}

function endTurnInternal(game, reasonText, now = Date.now(), explicitToTeam = null, emitSignalFlag = true) {
  const from = game.turn;
  const to = explicitToTeam || otherTeam(from);
  game.turn = to;
  resetTurnState(game, now);
  pushHistory(game, 'turn', `${reasonText}，轮到${teamLabel(to)}`, 'system', { team: to, fromTeam: from });
  if (emitSignalFlag) emitSignal(game, 'turn', { team: to, fromTeam: from });
}

function awardWin(game, winner, reason, detailText, now = Date.now()) {
  if (game.phase === 'over') return;
  const remainMs = computeTimerRemaining(game.timer, now);
  game.phase = 'over';
  game.winner = winner;
  game.winReason = reason;
  game.timer.running = false;
  game.timer.endsAt = null;
  game.timer.remainingMs = remainMs;
  game.gamesFinished = (game.gamesFinished || 0) + 1;
  for (const c of game.cards) c.tags = [];

  if (game.settings.autoAwardScore !== false && !game.scoreRecorded) {
    game.score[winner] = (game.score[winner] || 0) + 1;
    game.scoreRecorded = true;
    game.lastAwardedWinner = winner;
  }

  pushHistory(game, 'win', `${teamLabel(winner)}获胜！${detailText}`, 'system', { winner, reason });
  emitSignal(game, reason === 'assassin' ? 'assassin' : 'win', { winner, team: winner });
}

function giveClue(game, params, actor = 'host', now = Date.now()) {
  if (game.phase !== 'playing') throw new GameError('本局已经结束，请先开新一局', 409, 'GAME_OVER');
  if (game.paused && actor !== 'host') throw new GameError('游戏暂停中，暂时不能发布线索', 409, 'PAUSED');
  const force = Boolean(params.force) && actor === 'host';
  const allowReplace = actor === 'host' && Boolean(params.replace);

  const targetTeam = actor === 'host' && (params.team === 'red' || params.team === 'blue')
    ? params.team
    : game.turn;
  if ((actor === 'red' || actor === 'blue') && targetTeam !== actor) {
    throw new GameError('只能在自己队伍回合发布线索', 403, 'NOT_YOUR_TURN');
  }
  if (actor !== 'host' && game.turn !== actor) {
    throw new GameError('还没轮到你的队伍', 403, 'NOT_YOUR_TURN');
  }
  if (game.turnStage !== 'clue' && !force && !allowReplace) {
    throw new GameError('本回合已经发布过线索，队员正在猜测', 409, 'CLUE_ALREADY_GIVEN');
  }

  const check = validateClue(game, params.word, params.number, params.unlimited);
  if (!check.valid && !force) {
    throw new GameError(check.errors[0], 400, 'INVALID_CLUE', check);
  }

  const word = check.word || cleanDisplayText(params.word, 20).replace(/\s+/g, '');
  const unlimited = check.unlimited;
  const number = unlimited ? -1 : check.number;
  const wasStage = game.turnStage;

  game.turn = targetTeam;
  game.turnStage = 'guess';
  game.clue = { word, number, unlimited, team: targetTeam, createdAt: now };
  game.guessesMade = 0;
  game.maxGuesses = unlimited
    ? null
    : Math.max(1, number + (game.settings.allowExtraGuess ? 1 : 0));
  for (const c of game.cards) c.tags = [];

  if (game.settings.autoStartTimerOnClue) {
    startTimerFresh(game.timer, game.settings.timerSeconds || 90, now);
  } else {
    game.timer.timedOut = false;
  }

  const numText = unlimited ? '∞' : String(number);
  const guessText = game.maxGuesses === null ? '不限次数' : `最多可猜 ${game.maxGuesses} 次`;
  const who = actor === 'host' ? `主持人（${teamLabel(targetTeam)}）` : `${teamLabel(targetTeam)}队长`;
  pushHistory(
    game,
    'clue',
    `${wasStage === 'guess' ? '【线索修正】' : ''}${who}：「${word}」 ${numText}（${guessText}）`,
    actor,
    { team: targetTeam }
  );
  emitSignal(game, 'clue', { team: targetTeam });
  return { warnings: check.warnings, errors: check.errors, forced: force };
}

function revealCard(game, params, actor = 'host', now = Date.now()) {
  if (game.phase !== 'playing') throw new GameError('本局已经结束，请先开新一局', 409, 'GAME_OVER');
  const force = Boolean(params.force) && actor === 'host';
  if (game.paused && !force && actor !== 'host') {
    throw new GameError('游戏暂停中，不能翻牌', 409, 'PAUSED');
  }
  const index = Number(params.index);
  if (!Number.isInteger(index) || index < 0 || index >= game.cards.length) {
    throw new GameError('卡牌序号不合法', 400, 'BAD_INDEX');
  }
  const card = game.cards[index];
  if (card.revealed) throw new GameError(`「${card.word}」已经翻开了`, 409, 'ALREADY_REVEALED');
  if (game.turnStage !== 'guess' && !force) {
    throw new GameError('尚未发布线索，确定要提前翻牌吗？', 409, 'BEFORE_CLUE');
  }
  if (actor === 'red' || actor === 'blue') {
    if (actor !== game.turn) throw new GameError('还没轮到你的队伍翻牌', 403, 'NOT_YOUR_TURN');
    if (game.turnStage !== 'guess') throw new GameError('发线索后才能翻牌', 409, 'BEFORE_CLUE');
  }

  card.revealed = true;
  card.revealedAt = now;
  card.revealedBy = actor === 'host' ? `host(${game.turn})` : actor;
  card.tags = [];
  game.lastRevealedIndex = card.index;

  const acting = game.turn;
  const roleText = teamLabel(card.role);
  pushHistory(game, 'reveal', `翻开「${card.word}」→ ${roleText}`, actor, { team: acting, color: card.role, index: card.index });

  if (card.role === 'assassin') {
    const winner = otherTeam(acting);
    awardWin(game, winner, 'assassin', `${teamLabel(acting)}误触刺客「${card.word}」。`, now);
    return { card, outcome: 'assassin', winner };
  }

  const remRed = unrevealedCountOfRole(game, 'red');
  const remBlue = unrevealedCountOfRole(game, 'blue');
  if (remRed === 0 || remBlue === 0) {
    const winner = remRed === 0 && remBlue === 0 ? acting : (remRed === 0 ? 'red' : 'blue');
    awardWin(game, winner, 'allFound', '全部己方特工已找出。', now);
    return { card, outcome: 'win', winner };
  }

  if (card.role === acting) {
    game.guessesMade += 1;
    if (game.maxGuesses !== null && game.guessesMade >= game.maxGuesses) {
      endTurnInternal(game, `「${card.word}」猜中，已用完本回合可猜次数`, now, null, false);
      emitSignal(game, 'reveal', { color: card.role, team: acting, index: card.index, turnEnded: true, nextTurn: game.turn });
      return { card, outcome: 'continue-ended', winner: null };
    }
    emitSignal(game, 'reveal', { color: card.role, team: acting, index: card.index, keepGoing: true });
    return { card, outcome: 'correct', winner: null };
  }

  const why = card.role === 'neutral' ? `「${card.word}」是平民` : `「${card.word}」属于${teamLabel(card.role)}`;
  endTurnInternal(game, why, now, null, false);
  emitSignal(game, 'reveal', { color: card.role, team: acting, index: card.index, turnEnded: true, nextTurn: game.turn });
  return { card, outcome: card.role === 'neutral' ? 'neutral' : 'opponent', winner: null };
}

function endTurn(game, params = {}, actor = 'host', now = Date.now()) {
  if (game.phase !== 'playing') throw new GameError('本局已经结束', 409, 'GAME_OVER');
  if (game.paused && actor !== 'host') throw new GameError('游戏暂停中', 409, 'PAUSED');
  const toTeam = params.toTeam === 'red' || params.toTeam === 'blue' ? params.toTeam : otherTeam(game.turn);
  endTurnInternal(game, params.reason || (params.toTeam ? `裁判切换回合至${teamLabel(toTeam)}` : '手动结束回合'), now, toTeam);
  return { turn: game.turn };
}

function setPaused(game, paused, now = Date.now()) {
  const target = Boolean(paused);
  if (game.paused === target) return;
  if (target) {
    if (game.timer.running) {
      game.timer.remainingMs = computeTimerRemaining(game.timer, now);
      game.timer.endsAt = null;
      game.timer.running = false;
      game.resumeTimerOnUnpause = game.timer.remainingMs > 0;
    } else {
      game.resumeTimerOnUnpause = false;
    }
    game.paused = true;
    pushHistory(game, 'pause', '游戏已暂停（倒计时冻结）', 'host');
    emitSignal(game, 'pause', {});
  } else {
    game.paused = false;
    if (game.resumeTimerOnUnpause && game.timer.remainingMs > 0) {
      game.timer.running = true;
      game.timer.endsAt = now + game.timer.remainingMs;
    }
    game.resumeTimerOnUnpause = false;
    pushHistory(game, 'pause', '游戏继续', 'host');
    emitSignal(game, 'resume', {});
  }
}

function setTimer(game, params = {}, now = Date.now()) {
  const action = String(params.action || '');
  const t = game.timer;
  const sec = params.seconds !== undefined ? Math.round(clampNumber(params.seconds, 1, 3600, 30)) : 30;
  if (action === 'start' && game.paused) {
    throw new GameError('游戏暂停中，请先点击“继续游戏”再启动计时', 409, 'PAUSED');
  }
  if (action === 'start') {
    const customSec = params.seconds !== undefined ? Math.round(clampNumber(params.seconds, 1, 3600, 30)) : null;
    const rem = customSec ? customSec * 1000 : computeTimerRemaining(t, now);
    const base = rem > 0 ? rem : (t.durationSec || game.settings.timerSeconds) * 1000;
    t.running = true;
    t.durationSec = customSec || t.durationSec || game.settings.timerSeconds;
    if (customSec) game.settings.timerSeconds = customSec;
    t.remainingMs = base;
    t.endsAt = now + base;
    t.timedOut = false;
    pushHistory(game, 'timer', `计时器开始（${Math.round(base / 1000)} 秒）`, 'host');
  } else if (action === 'pause') {
    t.remainingMs = computeTimerRemaining(t, now);
    t.running = false;
    t.endsAt = null;
    pushHistory(game, 'timer', '计时器暂停', 'host');
  } else if (action === 'reset') {
    const dur = Math.round(clampNumber(params.seconds, 5, 3600, t.durationSec || game.settings.timerSeconds));
    t.durationSec = dur;
    game.settings.timerSeconds = dur;
    t.running = false;
    t.endsAt = null;
    t.remainingMs = dur * 1000;
    t.timedOut = false;
    pushHistory(game, 'timer', `计时器重置为 ${dur} 秒`, 'host');
  } else if (action === 'add') {
    const addMs = sec * 1000;
    if (t.running && t.endsAt != null) {
      t.endsAt += addMs;
      t.remainingMs = computeTimerRemaining(t, now);
    } else {
      t.remainingMs = Math.max(0, (t.remainingMs || 0) + addMs);
    }
    t.timedOut = false;
    pushHistory(game, 'timer', `计时器增加 ${sec} 秒`, 'host');
  } else if (action === 'subtract') {
    const subMs = sec * 1000;
    if (t.running && t.endsAt != null) {
      t.endsAt = Math.max(now, t.endsAt - subMs);
      t.remainingMs = computeTimerRemaining(t, now);
    } else {
      t.remainingMs = Math.max(0, (t.remainingMs || 0) - subMs);
    }
  } else {
    throw new GameError(`未知计时器操作：${action}`);
  }
  emitSignal(game, 'timer', { action });
}

function expireTimerIfNeeded(game, now = Date.now()) {
  const t = game.timer;
  if (!t || !t.running || t.endsAt == null || t.endsAt > now) return false;
  t.running = false;
  t.endsAt = null;
  t.remainingMs = 0;
  t.timedOut = true;
  pushHistory(game, 'timer', '倒计时结束！时间到', 'timer');
  emitSignal(game, 'timeout', {});
  if (game.settings.timerAutoEndTurn && game.phase === 'playing' && game.turnStage === 'guess' && !game.paused) {
    endTurnInternal(game, '倒计时结束，自动结束回合', now, null, false);
  }
  return true;
}

function unrevealCard(game, index, now = Date.now()) {
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= game.cards.length) throw new GameError('卡牌序号不合法');
  const card = game.cards[idx];
  if (!card.revealed) throw new GameError('这张牌本来就是未翻开状态');
  card.revealed = false;
  card.revealedAt = null;
  card.revealedBy = null;
  if (game.phase === 'over') {
    if (game.scoreRecorded && game.lastAwardedWinner && game.score[game.lastAwardedWinner] > 0) {
      game.score[game.lastAwardedWinner] -= 1;
    }
    game.scoreRecorded = false;
    game.lastAwardedWinner = null;
    game.gamesFinished = Math.max(0, (game.gamesFinished || 0) - 1);
    game.phase = 'playing';
    game.winner = null;
    game.winReason = null;
  }
  if (game.lastRevealedIndex === idx) {
    const still = game.cards.filter(c => c.revealed).sort((a, b) => (b.revealedAt || 0) - (a.revealedAt || 0));
    game.lastRevealedIndex = still.length ? still[0].index : null;
  }
  pushHistory(game, 'debug', `裁判将「${card.word}」盖回未翻开状态`, 'host', { index: idx });
  pushAudit(game, `调试盖回卡牌 #${idx}「${card.word}」（原身份 ${card.role}）`, 'host');
  emitSignal(game, 'undo', { index: idx });
}

function setCardRole(game, index, role) {
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= game.cards.length) throw new GameError('卡牌序号不合法');
  if (!ROLES.includes(role)) throw new GameError('身份必须是 red / blue / neutral / assassin');
  const card = game.cards[idx];
  const oldRole = card.role;
  card.role = role;
  pushAudit(game, `调试修改卡牌 #${idx}「${card.word}」身份：${oldRole} → ${role}（已翻开=${card.revealed}）`, 'host');
  if (card.revealed) {
    pushHistory(game, 'debug', `裁判修正了「${card.word}」的颜色为 ${teamLabel(role)}`, 'host', { index: idx });
  }
  emitSignal(game, 'roleEdit', { index: idx });
}

function forceOutcome(game, winner) {
  const now = Date.now();
  if (winner === null || winner === 'none') {
    if (game.phase === 'playing') throw new GameError('本局正在进行，无需取消结算');
    if (game.scoreRecorded && game.lastAwardedWinner && game.score[game.lastAwardedWinner] > 0) {
      game.score[game.lastAwardedWinner] -= 1;
    }
    game.scoreRecorded = false;
    game.lastAwardedWinner = null;
    game.gamesFinished = Math.max(0, (game.gamesFinished || 0) - 1);
    game.phase = 'playing';
    game.winner = null;
    game.winReason = null;
    pushHistory(game, 'debug', '裁判取消了本局结束状态，游戏继续', 'host');
    emitSignal(game, 'resume', {});
    return;
  }
  if (winner !== 'red' && winner !== 'blue') throw new GameError('winner 必须是 red / blue / null');
  if (game.phase === 'over' && game.winner === winner) return;
  if (game.phase === 'over' && game.winner !== winner) {
    if (game.scoreRecorded && game.lastAwardedWinner && game.score[game.lastAwardedWinner] > 0) {
      game.score[game.lastAwardedWinner] -= 1;
    }
    game.scoreRecorded = false;
    game.lastAwardedWinner = null;
    game.phase = 'playing';
    game.winner = null;
  }
  awardWin(game, winner, 'manual', '由裁判直接判定胜负。', now);
}

function toggleTag(game, team, index, actor = team) {
  if (team !== 'red' && team !== 'blue') throw new GameError('只有红蓝两队可以打标签');
  if (!game.settings.allowCaptainTag && actor !== 'host') {
    throw new GameError('主持人已关闭队长讨论标签功能', 403, 'TAG_DISABLED');
  }
  if (game.phase !== 'playing') throw new GameError('本局已结束');
  if (game.paused && actor !== 'host') throw new GameError('游戏暂停中');
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= game.cards.length) throw new GameError('卡牌序号不合法');
  const card = game.cards[idx];
  if (card.revealed) throw new GameError('已翻开的卡牌不能打标签');
  if (!Array.isArray(card.tags)) card.tags = [];
  const has = card.tags.includes(team);
  card.tags = has ? card.tags.filter(t => t !== team) : [...card.tags, team];
  return { index: idx, tagged: !has, tags: card.tags.slice() };
}

function clearTags(game) {
  for (const c of game.cards) c.tags = [];
}

function publicSettings(settings) {
  const out = {};
  for (const k of PUBLIC_SETTING_KEYS) out[k] = settings[k];
  return out;
}

function captainSettings(settings) {
  const out = publicSettings(settings);
  for (const k of CAPTAIN_EXTRA_SETTING_KEYS) out[k] = settings[k];
  return out;
}

/**
 * 角色视图序列化（防泄密核心）：
 * - public（投影大屏）：只有已翻开、游戏结束复盘、或显式开启 showKeyOnScreen 时才有 color；
 *   未公开卡牌对象里绝不包含 role / 原身份字段。
 * - captain：默认看到完整密钥卡（经典规则两位队长共用一张密钥卡）；captainSeesAllKey=false 时只看本队底牌。
 * - host：完整底牌、审计日志、调试诊断。
 */
function serializeState(game, viewer = { kind: 'public' }, extras = undefined) {
  const kind = viewer.kind || 'public';
  const revealAllPublic = game.phase === 'over' || Boolean(game.settings.showKeyOnScreen);

  const cards = game.cards.map(c => {
    if (kind === 'host') {
      return {
        index: c.index,
        word: c.word,
        role: c.role,
        color: c.role,
        revealed: c.revealed,
        revealedBy: c.revealedBy || null,
        tags: c.tags.slice(),
        lastRevealed: c.index === game.lastRevealedIndex
      };
    }
    let color = null;
    if (kind === 'captain') {
      const seesAll = game.settings.captainSeesAllKey !== false;
      color = (c.revealed || seesAll || c.role === viewer.team) ? c.role : null;
    } else {
      color = c.revealed || revealAllPublic ? c.role : null;
    }
    return {
      index: c.index,
      word: c.word,
      color,
      revealed: c.revealed,
      tags: c.tags.slice(),
      lastRevealed: c.index === game.lastRevealedIndex
    };
  });

  const timer = {
    durationSec: game.timer.durationSec,
    running: game.timer.running,
    endsAt: game.timer.endsAt,
    remainingMs: game.timer.remainingMs,
    timedOut: game.timer.timedOut
  };

  const base = {
    version: 1,
    rev: game.rev,
    serverTime: Date.now(),
    phase: game.phase,
    winner: game.winner,
    winReason: game.winReason,
    turn: game.turn,
    startingTeam: game.startingTeam,
    turnStage: game.turnStage,
    clue: game.clue ? { ...game.clue } : null,
    guessesMade: game.guessesMade,
    maxGuesses: game.maxGuesses,
    remaining: computeRemaining(game),
    score: { ...game.score },
    round: game.round,
    paused: game.paused,
    timer,
    notice: game.notice || '',
    lastRevealedIndex: game.lastRevealedIndex,
    lastSignal: game.lastSignal ? { ...game.lastSignal } : null,
    settings: kind === 'host' ? { ...game.settings } : kind === 'captain' ? captainSettings(game.settings) : publicSettings(game.settings),
    cards,
    history: (game.history || []).slice(kind === 'host' ? -100 : -30),
    initialCounts: { ...game.initialCounts }
  };

  base.captainOnline = extras && extras.captainOnline
    ? { red: Boolean(extras.captainOnline.red), blue: Boolean(extras.captainOnline.blue) }
    : { red: false, blue: false };

  if (kind === 'captain') {
    base.viewerTeam = viewer.team;
  }

  if (kind === 'host') {
    base.packMix = { ...(game.packMix || {}) };
    base.bannedWords = Array.isArray(game.bannedWords) ? game.bannedWords.slice() : [];
    base.packStats = Array.isArray(game.packStats) ? game.packStats : [];
    base.keySeed = game.keySeed;
    base.undoCount = extras && Number.isInteger(extras.undoCount) ? extras.undoCount : 0;
    base.redoCount = extras && Number.isInteger(extras.redoCount) ? extras.redoCount : 0;
    base.undoPreview = extras && Array.isArray(extras.undoPreview) ? extras.undoPreview : [];
    base.auditLog = (game.auditLog || []).slice(-150).reverse();
    base.diagnostics = extras ? extras.diagnostics || null : null;
    base.meta = extras ? extras.meta || {} : {};
  }

  return base;
}

module.exports = {
  ROLES,
  DEFAULT_SETTINGS,
  GAMEPLAY_FIELDS,
  otherTeam,
  computeTimerRemaining,
  startTimerFresh,
  pushHistory,
  pushAudit,
  emitSignal,
  createGame,
  takeSnapshot,
  applySnapshot,
  computeRemaining,
  validateClue,
  giveClue,
  revealCard,
  endTurn,
  setPaused,
  setTimer,
  expireTimerIfNeeded,
  unrevealCard,
  setCardRole,
  forceOutcome,
  toggleTag,
  clearTags,
  serializeState,
  sanitizeSettingsPatch
};
