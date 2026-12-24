'use strict';

const path = require('path');
const { EventEmitter } = require('events');
const { WordBank } = require('./words');
const { saveConfig } = require('./config');

const TEAM_IDS = ['red', 'blue', 'green'];
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function isTeam(team) {
  return TEAM_IDS.includes(team);
}

function passwordForTeam(config, team) {
  return config[`${team}Password`];
}
const engine = require('./engine');
const {
  GameError,
  randomHex,
  safeEqual,
  hashToken,
  clone,
  readJsonFile,
  writeJsonAtomic,
  ensureDir,
  cleanDisplayText,
  getLanIPv4Addresses,
  teamLabel
} = require('./util');

class GameService extends EventEmitter {
  constructor({ rootDir, config, configFile, wordBank, persistState }) {
    super();
    this.rootDir = rootDir;
    this.config = config;
    this.configFile = configFile;
    this.wordBank = wordBank || new WordBank(path.join(rootDir, 'data', 'words'));
    this.persistEnabled = persistState !== undefined ? Boolean(persistState) : config.persistState !== false;
    this.runtimeDir = path.join(rootDir, 'data', 'runtime');
    this.stateFile = path.join(this.runtimeDir, 'state.json');

    this.game = null;
    this.undoStack = [];
    this.redoStack = [];
    this.sessions = new Map();
    this.sseClients = new Map();
    this.loginAttempts = new Map();

    this.timerHandle = null;
    this.saveHandle = null;
    this.broadcastHandle = null;
    this.startedAt = Date.now();

    this.loadInitialState();
    this.pruneSessionsOutsideCurrentTeams();
    this.sessions.forEach(s => {
      s.lastSeenAt = Math.min(s.lastSeenAt || Date.now(), Date.now());
    });
    this.syncTimer();
  }

  loadInitialState() {
    const forceFresh = process.argv.includes('--fresh') || process.env.FRESH_START === '1';
    let loaded = null;
    if (this.persistEnabled && !forceFresh) {
      try {
        loaded = readJsonFile(this.stateFile, null);
      } catch (err) {
        console.warn(`[状态] 读取存档失败，将开新局：${err.message}`);
      }
    }
    if (loaded && loaded.game) {
      let restored = null;
      try {
        restored = this.normalizeImportedGame(loaded.game);
      } catch (err) {
        console.warn(`[状态] 存档内容无效，将开新局：${err.message}`);
      }
      if (restored) {
        this.game = restored;
        this.game.rev = Number(this.game.rev) || 1;
        this.game.seq = Number(this.game.seq) || 1;
        this.undoStack = Array.isArray(loaded.undoStack)
          ? loaded.undoStack.filter(e => e && e.snapshot && typeof e.snapshot === 'object').slice(-30)
          : [];
        this.redoStack = Array.isArray(loaded.redoStack)
          ? loaded.redoStack.filter(e => e && e.snapshot && typeof e.snapshot === 'object').slice(-30)
          : [];
        if (Array.isArray(loaded.sessions)) {
          for (const s of loaded.sessions) {
            if (s && s.token && isTeam(s.team)) {
              if (!s.createdAt) s.createdAt = Date.now();
              if (!s.role) s.role = 'captain';
              this.sessions.set(s.token, s);
            }
          }
        }
        // 停机期间到期的计时器安静结算为超时（不在恢复时突然自动换队）
        const t = this.game.timer;
        if (t && t.running && t.endsAt && t.endsAt <= Date.now()) {
          t.running = false;
          t.endsAt = null;
          t.remainingMs = 0;
          t.timedOut = true;
          engine.pushAudit(this.game, '服务器恢复时发现计时器已在停机期间到期', 'system');
        }
        engine.pushAudit(this.game, '服务器启动：已恢复上次持久化对局', 'system');
        console.log(`[状态] 已恢复存档（第 ${this.game.round} 局，rev=${this.game.rev}）`);
        return;
      }
    }

    this.startFreshGame('fresh', {}, 'system', false);
    engine.pushAudit(this.game, '服务器启动：创建全新对局', 'system');
  }

  buildInitialGame(mode = 'fresh', opts = {}) {
    const packMix = opts.packMix
      ? this.wordBank.cleanPackMix(opts.packMix)
      : (this.game && this.game.packMix
        ? this.wordBank.cleanPackMix(this.game.packMix)
        : this.wordBank.defaultPackMix());
    const settings = opts.settings
      ? engine.sanitizeSettingsPatch(engine.DEFAULT_SETTINGS, { ...this.game?.settings, ...opts.settings })
      : { ...engine.DEFAULT_SETTINGS, ...(this.game ? this.game.settings : {}) };

    let words;
    let packStats = [];
    let seed = opts.seed || undefined;
    if (mode !== 'fresh' && this.game && Array.isArray(this.game.cards) && this.game.cards.length === 25) {
      words = this.game.cards.map(c => c.word);
    } else {
      const sel = this.wordBank.selectWords(packMix, opts.bannedWords !== undefined ? opts.bannedWords : (this.game?.bannedWords || []), seed, 25);
      words = sel.words;
      packStats = sel.packStats;
      seed = sel.seed;
    }

    return engine.createGame({
      words,
      packStats,
      settings,
      packMix,
      bannedWords: opts.bannedWords !== undefined ? opts.bannedWords : (this.game?.bannedWords || []),
      prev: this.game,
      mode,
      explicitStartTeam: opts.startTeam,
      seed: seed || opts.seed,
      now: Date.now()
    });
  }

  startFreshGame(mode, opts, actor, recordUndo = true) {
    if (!['fresh', 'sameWordsNewKey', 'shuffleWordsNewKey'].includes(mode)) {
      throw new GameError(`未知开局模式：${mode}`);
    }
    // 先在副本上校验并生成，失败不影响当前牌局
    const candidate = this.buildInitialGame(mode, opts);
    if (recordUndo && this.game) {
      this.pushUndoSnapshot(`开局（${mode}）`, actor);
    }
    this.game = candidate;
    this.redoStack = [];
    this.afterCommit(actor, recordUndo);
    return candidate;
  }

  pruneSessionsOutsideCurrentTeams() {
    const activeTeams = new Set(this.game.teams || ['red', 'blue']);
    const removedTokens = [];
    for (const [token, session] of this.sessions) {
      if (!activeTeams.has(session.team)) {
        this.sessions.delete(token);
        removedTokens.push(token);
      }
    }
    if (removedTokens.length) this.closeSseForSessionTokens(removedTokens);
    return removedTokens.length;
  }

  pushUndoSnapshot(label, actor) {
    this.undoStack.push({ label, snapshot: engine.takeSnapshot(this.game), ts: Date.now(), actor });
    if (this.undoStack.length > 30) this.undoStack = this.undoStack.slice(-30);
  }

  /**
   * 草稿副本事务：所有修改先在深拷贝副本上执行，抛错则原状态完全不变；
   * 成功后一次性替换，rev 单调递增，并记录 undo（可选）、同步计时器、触发持久化与广播。
   */
  transact(label, actor, fn, { snapshot = true, clearRedo = true } = {}) {
    const draft = clone(this.game);
    const result = fn(draft);
    draft.updatedAt = Date.now();
    draft.rev = (Number(this.game.rev) || 0) + 1;
    if (snapshot) this.pushUndoSnapshot(label, actor);
    if (clearRedo) this.redoStack = [];
    this.game = draft;
    this.afterCommit(actor, snapshot || clearRedo);
    return result || {};
  }

  afterCommit(actor, touchUndoMeta) {
    void actor;
    void touchUndoMeta;
    // 开新局、撤销/重做和导入存档都可能改变当前牌局的 teams；离开牌局的移动端会话必须永久吊销。
    this.pruneSessionsOutsideCurrentTeams();
    this.syncTimer();
    this.scheduleSave();
    this.scheduleBroadcast();
    this.emit('change', this.game);
  }

  syncTimer() {
    if (this.timerHandle) {
      clearTimeout(this.timerHandle);
      this.timerHandle = null;
    }
    const t = this.game && this.game.timer;
    if (!t || !t.running || t.endsAt == null || (this.game.paused && !t.running)) return;
    if (this.game.paused) return;
    const delay = Math.max(0, t.endsAt - Date.now());
    this.timerHandle = setTimeout(() => {
      try {
        this.onTimerFire();
      } catch (err) {
        console.error('[计时器] 触发异常：', err);
      }
    }, delay + 15);
    if (this.timerHandle.unref) this.timerHandle.unref();
  }

  onTimerFire() {
    const now = Date.now();
    if (!this.game.timer || !this.game.timer.running) return;
    if (this.game.timer.endsAt > now) {
      this.syncTimer();
      return;
    }
    this.transact('计时器归零', 'timer', draft => {
      engine.expireTimerIfNeeded(draft, now);
    }, { snapshot: true });
  }

  scheduleSave() {
    if (!this.persistEnabled || this.saveHandle) return;
    this.saveHandle = setTimeout(() => {
      this.saveHandle = null;
      this.saveNow();
    }, 200);
    if (this.saveHandle.unref) this.saveHandle.unref();
  }

  saveNow() {
    if (!this.persistEnabled || !this.game) return;
    try {
      ensureDir(this.runtimeDir);
      const payload = {
        savedAt: Date.now(),
        game: this.game,
        undoStack: this.undoStack,
        redoStack: this.redoStack,
        sessions: [...this.sessions.values()]
      };
      writeJsonAtomic(this.stateFile, payload);
    } catch (err) {
      console.error(`[持久化] 保存状态失败：${err.message}`);
    }
  }

  saveConfigNow() {
    saveConfig(this.config, this.configFile);
  }

  normalizeImportedGame(rawGame) {
    const invalid = message => {
      throw new GameError(`存档格式不正确：${message}`, 400, 'INVALID_BACKUP');
    };
    if (!rawGame || typeof rawGame !== 'object' || Array.isArray(rawGame) ||
        !Array.isArray(rawGame.cards) || rawGame.cards.length !== 25) {
      invalid('缺少 25 张卡牌的 game 对象');
    }
    const draft = clone(rawGame);
    engine.normalizeGameTeams(draft);
    draft.settings = engine.sanitizeSettingsPatch({ ...engine.DEFAULT_SETTINGS }, draft.settings || {});
    const teams = draft.teams;
    const validRole = role => teams.includes(role) || role === 'neutral' || role === 'assassin';

    if (!['playing', 'over'].includes(draft.phase)) invalid('phase 必须是 playing 或 over');
    if (!teams.includes(draft.turn)) invalid('turn 不是当前牌局的队伍');
    if (!teams.includes(draft.startingTeam)) invalid('startingTeam 不是当前牌局的队伍');
    if (!['clue', 'guess'].includes(draft.turnStage)) invalid('turnStage 必须是 clue 或 guess');
    if (draft.phase === 'playing' && draft.eliminatedTeams.includes(draft.turn)) invalid('行动队伍已经出局');
    if (!draft.initialCounts || typeof draft.initialCounts !== 'object' || Array.isArray(draft.initialCounts)) {
      invalid('缺少 initialCounts');
    }
    for (const team of teams) {
      const n = draft.initialCounts[team];
      if (!Number.isInteger(n) || n < 0 || n > 25) invalid('initialCounts 队伍计数非法');
    }

    const seenWords = new Set();
    for (let i = 0; i < draft.cards.length; i += 1) {
      const c = draft.cards[i];
      if (!c || typeof c !== 'object' || Array.isArray(c)) invalid(`第 ${i + 1} 张卡牌格式错误`);
      if (c.index !== i) invalid(`第 ${i + 1} 张卡牌 index 不连续`);
      if (typeof c.word !== 'string' || !c.word.trim()) invalid(`第 ${i + 1} 张卡牌缺少词语`);
      const key = c.word.trim().toLowerCase();
      if (seenWords.has(key)) invalid(`卡牌词语重复：${c.word}`);
      seenWords.add(key);
      if (!engine.ROLES.includes(c.role) || !validRole(c.role)) invalid(`第 ${i + 1} 张卡牌身份不适用于当前模式`);
      if (typeof c.revealed !== 'boolean') invalid(`第 ${i + 1} 张卡牌缺少 revealed 状态`);
      if (!Array.isArray(c.tags) || c.tags.some(tag => !teams.includes(tag))) {
        invalid(`第 ${i + 1} 张卡牌标签格式错误`);
      }
      c.revealedAt = c.revealedAt == null ? null : Number(c.revealedAt);
      if (c.revealedAt !== null && !Number.isFinite(c.revealedAt)) invalid(`第 ${i + 1} 张卡牌揭示时间非法`);
      c.revealedBy = c.revealedBy == null ? null : String(c.revealedBy);
    }

    const timer = draft.timer;
    if (!timer || typeof timer !== 'object' || Array.isArray(timer)) invalid('缺少计时器 timer');
    if (!Number.isFinite(timer.durationSec) || timer.durationSec <= 0) invalid('timer.durationSec 非法');
    if (!Number.isFinite(timer.remainingMs) || timer.remainingMs < 0) invalid('timer.remainingMs 非法');
    if (typeof timer.running !== 'boolean' || typeof timer.timedOut !== 'boolean') invalid('timer 状态非法');
    if (timer.running && (!Number.isFinite(timer.endsAt) || timer.endsAt <= 0)) invalid('运行中的计时器缺少 endsAt');
    if (timer.endsAt != null && !Number.isFinite(timer.endsAt)) invalid('timer.endsAt 非法');
    if (typeof draft.paused !== 'boolean') invalid('paused 必须是布尔值');
    if (draft.paused && timer.running) invalid('暂停状态与运行中的计时器冲突');
    draft.resumeTimerOnUnpause = Boolean(draft.resumeTimerOnUnpause);
    draft.timerResumeAfterOver = Boolean(draft.timerResumeAfterOver);

    if (draft.phase === 'over') {
      if (!teams.includes(draft.winner) || draft.eliminatedTeams.includes(draft.winner)) invalid('结算胜者不合法');
      if (!['allFound', 'assassin', 'survival', 'manual'].includes(draft.winReason)) invalid('结算原因不合法');
    } else if (draft.winner != null) {
      invalid('进行中的牌局不应有 winner');
    }
    if (draft.elimination != null) {
      const e = draft.elimination;
      if (!e || typeof e !== 'object' || !teams.includes(e.team) ||
          !Number.isInteger(e.index) || e.index < 0 || e.index >= 25) {
        invalid('elimination 格式错误');
      }
    }
    if (draft.clue != null) {
      const c = draft.clue;
      if (!c || typeof c !== 'object' || typeof c.word !== 'string' || !teams.includes(c.team) ||
          !Number.isFinite(c.number) || typeof c.unlimited !== 'boolean') {
        invalid('clue 格式错误');
      }
    }
    if (!Number.isInteger(draft.guessesMade) || draft.guessesMade < 0) invalid('guessesMade 非法');
    if (draft.maxGuesses !== null && (!Number.isInteger(draft.maxGuesses) || draft.maxGuesses < 0)) {
      invalid('maxGuesses 非法');
    }
    if (draft.lastRevealedIndex != null &&
        (!Number.isInteger(draft.lastRevealedIndex) || draft.lastRevealedIndex < 0 || draft.lastRevealedIndex >= 25)) {
      invalid('lastRevealedIndex 非法');
    }

    draft.round = Number.isInteger(draft.round) && draft.round >= 1 ? draft.round : 1;
    draft.gamesFinished = Number.isInteger(draft.gamesFinished) && draft.gamesFinished >= 0 ? draft.gamesFinished : 0;
    draft.scoreRecorded = Boolean(draft.scoreRecorded);
    draft.lastAwardedWinner = teams.includes(draft.lastAwardedWinner) ? draft.lastAwardedWinner : null;
    draft.history = Array.isArray(draft.history) ? draft.history : [];
    draft.auditLog = Array.isArray(draft.auditLog) ? draft.auditLog : [];
    draft.bannedWords = Array.isArray(draft.bannedWords)
      ? draft.bannedWords.map(x => String(x).trim()).filter(Boolean).slice(0, 2000)
      : [];
    draft.packStats = Array.isArray(draft.packStats) ? draft.packStats : [];
    draft.packMix = this.wordBank.cleanPackMix(draft.packMix || this.wordBank.defaultPackMix());
    draft.notice = String(draft.notice || '');
    draft.version = 1;
    if (!draft.lastSignal || typeof draft.lastSignal !== 'object' || Array.isArray(draft.lastSignal)) {
      draft.lastSignal = { seq: Number(draft.seq) || 0, kind: 'init', ts: Date.now() };
    }
    return draft;
  }

  // ---------------- 会话与权限 ----------------

  getHostCookieValue() {
    return hashToken('cn-host-v1', `${this.config.hostKey}:${this.config.hostPassword}`);
  }

  verifyHostToken(token) {
    return Boolean(token) && safeEqual(String(token), this.getHostCookieValue());
  }

  getSession(token) {
    if (!token) return null;
    const s = this.sessions.get(token);
    if (!s) return null;
    if (Date.now() - (s.createdAt || 0) >= SESSION_TTL_MS) {
      this.sessions.delete(token);
      this.closeSseForSessionTokens([token]);
      this.scheduleSave();
      return null;
    }
    return s;
  }

  touchSession(token) {
    const s = this.sessions.get(token);
    if (s) s.lastSeenAt = Date.now();
  }

  checkLoginRateLimit(ip) {
    const now = Date.now();
    const windowMs = 5 * 60 * 1000;
    const arr = (this.loginAttempts.get(ip) || []).filter(t => now - t < windowMs);
    if (arr.length >= 20) {
      const waitSec = Math.ceil((arr[0] + windowMs - now) / 1000);
      throw new GameError(`该 IP 密码尝试过于频繁，请 ${Math.max(10, waitSec)} 秒后再试`, 429, 'RATE_LIMITED');
    }
  }

  recordLoginAttempt(ip) {
    const now = Date.now();
    const arr = (this.loginAttempts.get(ip) || []).filter(t => now - t < 5 * 60 * 1000);
    arr.push(now);
    this.loginAttempts.set(ip, arr);
  }

  clearLoginAttempts(ip) {
    this.loginAttempts.delete(ip);
  }

  loginCaptain(team, password, ip = '') {
    const activeTeams = this.game.teams || ['red', 'blue'];
    if (!activeTeams.includes(team)) throw new GameError('请选择当前模式中的队伍', 400, 'BAD_TEAM');
    this.checkLoginRateLimit(ip || 'unknown');
    const expected = passwordForTeam(this.config, team);
    if (!/^\d{4}$/.test(String(password || '')) || !safeEqual(password || '', expected)) {
      this.recordLoginAttempt(ip || 'unknown');
      engine.pushAudit(this.game, `队长登录失败：${teamLabel(team)}密码错误，来源 IP=${ip || '未知'}`, 'auth');
      this.scheduleBroadcast();
      this.scheduleSave();
      throw new GameError(`${teamLabel(team)} PIN 不正确，请核对控制台显示的 4 位数字`, 401, 'BAD_PASSWORD');
    }
    this.clearLoginAttempts(ip || 'unknown');
    const token = randomHex(24);
    const session = { token, team, role: 'captain', createdAt: Date.now(), lastSeenAt: Date.now(), ip: String(ip || '') };
    this.sessions.set(token, session);
    engine.pushAudit(this.game, `${teamLabel(team)}队长登录成功，IP=${ip || '未知'}`, 'auth');
    this.scheduleSave();
    this.scheduleBroadcast();
    return session;
  }

  logoutCaptain(token) {
    const s = token ? this.sessions.get(token) : null;
    if (token) this.sessions.delete(token);
    if (token) this.closeSseForSessionTokens([token]);
    if (s) {
      engine.pushAudit(this.game, `${teamLabel(s.team)}${s.role === 'operative' ? `队员 ${s.displayName || ''}` : '队长'}主动退出登录`, 'auth');
      this.scheduleBroadcast();
      this.scheduleSave();
    }
    return s;
  }

  joinOperative(team, displayName, ip = '') {
    const activeTeams = this.game.teams || ['red', 'blue'];
    if (!activeTeams.includes(team)) throw new GameError('请选择当前模式中的队伍', 400, 'BAD_TEAM');
    const name = cleanDisplayText(displayName, 12).replace(/\s+/g, '');
    if (!name) throw new GameError('请输入 1～12 字的队员代号', 400, 'BAD_OPERATIVE_NAME');
    const existing = [...this.sessions.values()].filter(s => s.role === 'operative' && s.team === team);
    if (existing.length >= 12) {
      existing.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      this.sessions.delete(existing[0].token);
      this.closeSseForSessionTokens([existing[0].token]);
    }
    const token = randomHex(24);
    const session = {
      token,
      team,
      role: 'operative',
      displayName: name,
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
      ip: String(ip || '')
    };
    this.sessions.set(token, session);
    engine.pushAudit(this.game, `${teamLabel(team)}队员「${name}」接入，IP=${ip || '未知'}`, 'auth');
    this.scheduleSave();
    this.scheduleBroadcast();
    return session;
  }

  operativeAction(session, type, params = {}) {
    if (!session || session.role !== 'operative' || !isTeam(session.team)) {
      throw new GameError('队员接入已失效，请重新选择队伍', 401, 'OPERATIVE_AUTH_REQUIRED');
    }
    if (type !== 'guess') throw new GameError(`未知的队员操作：${type}`, 404, 'UNKNOWN_ACTION');
    if ((this.game.eliminatedTeams || []).includes(session.team)) {
      throw new GameError(`${teamLabel(session.team)}已在本局出局，请等待下一局`, 403, 'TEAM_ELIMINATED');
    }
    if (this.game.paused) throw new GameError('游戏暂停中，请等待主持人继续', 409, 'PAUSED');
    if (this.game.phase !== 'playing') throw new GameError('本局已结束，请等待下一局', 409, 'GAME_OVER');
    if (this.game.turn !== session.team) throw new GameError('还没轮到你们队伍上报', 403, 'NOT_YOUR_TURN');
    if (this.game.turnStage !== 'guess') throw new GameError('队长发布线索后才能上报猜词', 409, 'BEFORE_CLUE');
    if (this.game.settings.allowOperativeReveal === false) {
      throw new GameError('主持人已暂停队员上报，请口头告知主持人', 403, 'OPERATIVE_REVEAL_DISABLED');
    }
    return this.transact(`队员上报猜词（${teamLabel(session.team)}·${session.displayName}）`, session.team, draft => {
      return engine.revealCard(draft, {
        index: params.index,
        operativeName: session.displayName
      }, session.team);
    });
  }

  closeSseForSessionTokens(tokens) {
    const set = new Set(tokens);
    for (const [id, c] of this.sseClients) {
      if (c.sessionToken && set.has(c.sessionToken)) {
        try {
          c.res.write('event: kicked\ndata: {"reason":"session_revoked"}\n\n');
          c.res.end();
        } catch { /* ignore */ }
        clearInterval(c.heartbeat);
        this.sseClients.delete(id);
      }
    }
  }

  revokeSessions(target = 'all', role = null) {
    const removedTokens = [];
    for (const [token, s] of this.sessions) {
      if ((target === 'all' || s.team === target) && (!role || (s.role || 'captain') === role)) {
        this.sessions.delete(token);
        removedTokens.push(token);
      }
    }
    this.closeSseForSessionTokens(removedTokens);
    engine.pushAudit(this.game, `管理员吊销了${target === 'all' ? '全部队伍' : teamLabel(target)}的${role === 'operative' ? '队员' : role === 'captain' ? '队长' : '移动端'}会话（${removedTokens.length} 个）`, 'host');
    this.scheduleSave();
    this.scheduleBroadcast();
    return removedTokens.length;
  }

  // ---------------- 角色序列化与 SSE ----------------

  getPresence() {
    const now = Date.now();
    this.pruneInvalidSseClients();
    const result = {};
    for (const team of this.game.teams || ['red', 'blue']) {
      result[team] = { devices: 0, online: false, ips: [], sessions: 0, lastSeenAgoSec: null, operatives: 0 };
    }
    for (const c of this.sseClients.values()) {
      if (c.kind === 'captain' && result[c.team]) {
        const r = result[c.team];
        r.devices += 1;
        if (!r.ips.includes(c.ip)) r.ips.push(c.ip);
      }
      if (c.kind === 'operative' && result[c.team]) result[c.team].operatives += 1;
    }
    for (const token of [...this.sessions.keys()]) {
      const s = this.getSession(token);
      if (!s) continue;
      const r = result[s.team];
      if (!r || s.role === 'operative') continue;
      r.sessions += 1;
      const ago = Math.max(0, Math.floor((now - (s.lastSeenAt || now)) / 1000));
      if (r.lastSeenAgoSec === null || ago < r.lastSeenAgoSec) r.lastSeenAgoSec = ago;
    }
    for (const team of Object.keys(result)) {
      const r = result[team];
      r.online = r.devices > 0 || (r.lastSeenAgoSec !== null && r.lastSeenAgoSec <= 45);
    }
    return result;
  }

  buildHostExtras() {
    const totals = { red: 0, blue: 0, green: 0, neutral: 0, assassin: 0 };
    const unrevealed = { red: 0, blue: 0, green: 0, neutral: 0, assassin: 0 };
    for (const c of this.game.cards) {
      if (totals[c.role] !== undefined) totals[c.role] += 1;
      if (!c.revealed && unrevealed[c.role] !== undefined) unrevealed[c.role] += 1;
    }
    const words = new Set(this.game.cards.map(c => c.word));
    const sseCounts = { host: 0, captainRed: 0, captainBlue: 0, captainGreen: 0, operatives: 0, public: 0 };
    for (const c of this.sseClients.values()) {
      if (c.kind === 'host') sseCounts.host += 1;
      else if (c.kind === 'public') sseCounts.public += 1;
      else if (c.kind === 'operative') sseCounts.operatives += 1;
      else if (c.kind === 'captain' && c.team === 'red') sseCounts.captainRed += 1;
      else if (c.kind === 'captain' && c.team === 'blue') sseCounts.captainBlue += 1;
      else if (c.kind === 'captain' && c.team === 'green') sseCounts.captainGreen += 1;
    }

    return {
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      undoPreview: this.undoStack.slice(-5).reverse().map(u => u.label),
      diagnostics: {
        roleTotals: totals,
        roleUnrevealed: unrevealed,
        uniqueWords: words.size,
        boardHealthy: words.size === 25 && Object.values(totals).reduce((sum, count) => sum + count, 0) === 25,
        countMismatch: (this.game.teams || ['red', 'blue']).some(team => totals[team] !== this.game.initialCounts[team]),
        sseCounts,
        packErrors: this.wordBank.errors,
        poolPreview: this.wordBank.previewPool(this.game.packMix, this.game.bannedWords),
        uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
        timerHandleActive: Boolean(this.timerHandle)
      },
      meta: {
        captainPresence: this.getPresence(),
        publicUrlSetting: this.game.settings.publicUrl || '',
        serverStartedAt: this.startedAt
      }
    };
  }

  serializeFor(kind, team, viewerName = '') {
    const presence = this.getPresence();
    const extras = {
      captainOnline: Object.fromEntries(Object.entries(presence).map(([team, value]) => [team, value.online])),
      viewerName
    };
    if (kind === 'host') {
      Object.assign(extras, this.buildHostExtras());
      return engine.serializeState(this.game, { kind: 'host' }, extras);
    }
    if (kind === 'captain' || kind === 'operative') {
      return engine.serializeState(this.game, { kind, team }, extras);
    }
    return engine.serializeState(this.game, { kind: 'public' }, extras);
  }

  scheduleBroadcast() {
    if (this.broadcastHandle) return;
    this.broadcastHandle = setTimeout(() => {
      this.broadcastHandle = null;
      this.broadcastNow();
    }, 20);
    if (this.broadcastHandle.unref) this.broadcastHandle.unref();
  }

  isSseSessionAuthorized(client) {
    if (client.kind !== 'captain' && client.kind !== 'operative') return true;
    const session = this.getSession(client.sessionToken);
    const role = session && (session.role || 'captain');
    return Boolean(session && role === client.kind && session.team === client.team &&
      (this.game.teams || ['red', 'blue']).includes(client.team));
  }

  pruneInvalidSseClients() {
    const invalidTokens = new Set();
    for (const c of [...this.sseClients.values()]) {
      if (!this.isSseSessionAuthorized(c)) invalidTokens.add(c.sessionToken || '');
    }
    if (invalidTokens.size) this.closeSseForSessionTokens([...invalidTokens]);
  }

  broadcastNow() {
    if (this.broadcastHandle) {
      clearTimeout(this.broadcastHandle);
      this.broadcastHandle = null;
    }
    // 广播前重新核对会话：已过期或已离开当前模式的连接不得再收到密钥快照。
    this.pruneInvalidSseClients();
    const cache = {};
    const getPayload = (kind, team, viewerName) => {
      const key = kind === 'operative'
        ? `${kind}:${team}:${viewerName || ''}`
        : kind === 'captain' ? `${kind}:${team}` : kind;
      if (!cache[key]) cache[key] = JSON.stringify(this.serializeFor(kind, team, kind === 'operative' ? viewerName : ''));
      return cache[key];
    };

    for (const [id, c] of [...this.sseClients]) {
      try {
        const data = getPayload(c.kind, c.team, c.viewerName || '');
        const ok = c.res.write(`event: state\nid: ${this.game.rev}\ndata: ${data}\n\n`);
        c.lastSentAt = Date.now();
        if (ok === false) {
          // SSE 状态报文较小且局域网直连，忽略短暂缓冲；若持续写不动由客户端心跳断开清理
        }
      } catch {
        this.removeSseClient(id);
      }
    }
  }

  addSseClient({ res, kind, team = null, sessionToken = null, viewerName = '', ip = '' }) {
    const id = randomHex(8);
    const client = { id, res, kind, team, sessionToken, viewerName, ip, connectedAt: Date.now(), lastSentAt: 0 };
    this.sseClients.set(id, client);

    const sendOne = () => {
      const payload = JSON.stringify(this.serializeFor(kind, team, viewerName));
      res.write(`event: state\nid: ${this.game.rev}\ndata: ${payload}\n\n`);
    };
    try {
      sendOne();
    } catch {
      this.sseClients.delete(id);
      return null;
    }

    client.heartbeat = setInterval(() => {
      if ((kind === 'captain' || kind === 'operative') && sessionToken) {
        if (!this.isSseSessionAuthorized(client)) {
          this.closeSseForSessionTokens([sessionToken]);
          return;
        }
        this.touchSession(sessionToken);
      }
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        this.removeSseClient(id);
      }
    }, 15000);
    if (client.heartbeat.unref) client.heartbeat.unref();

    if (kind === 'captain' || kind === 'operative') this.scheduleBroadcast();
    return id;
  }

  removeSseClient(id) {
    const c = this.sseClients.get(id);
    if (!c) return;
    if (c.heartbeat) clearInterval(c.heartbeat);
    this.sseClients.delete(id);
    try { c.res.end(); } catch { /* ignore */ }
    if (c.kind === 'captain') this.scheduleBroadcast();
  }

  // ---------------- 队长动作 ----------------

  validateClue(params = {}) {
    return engine.validateClue(this.game, params.word, params.number, params.unlimited);
  }

  assertCaptainCanAct(session, actionType) {
    if (!session || !(this.game.teams || ['red', 'blue']).includes(session.team) || session.role === 'operative') {
      throw new GameError('请先输入队长密码解锁权限', 401, 'AUTH_REQUIRED');
    }
    if (this.game.paused) throw new GameError('游戏暂停中，请稍等主持人继续', 409, 'PAUSED');
    if (this.game.phase !== 'playing' && actionType !== 'tag' && actionType !== 'help') {
      throw new GameError('本局已结束，等待裁判开新一局', 409, 'GAME_OVER');
    }
    if ((actionType === 'clue' || actionType === 'reveal' || actionType === 'endTurn') && this.game.turn !== session.team) {
      throw new GameError('现在不是你们队伍的回合', 403, 'NOT_YOUR_TURN');
    }
  }

  captainAction(session, type, params = {}) {
    if (!session) throw new GameError('请先输入队长密码解锁权限', 401, 'AUTH_REQUIRED');
    const team = session.team;
    if (['clue', 'reveal', 'tag', 'endTurn'].includes(type) &&
        (this.game.eliminatedTeams || []).includes(team)) {
      throw new GameError(`${teamLabel(team)}已在本局出局，请等待下一局`, 403, 'TEAM_ELIMINATED');
    }

    if (type === 'clue') {
      this.assertCaptainCanAct(session, 'clue');
      if (this.game.turnStage !== 'clue') throw new GameError('本回合已发过线索，队员猜测中', 409, 'CLUE_ALREADY_GIVEN');
      return this.transact(`队长发布线索（${teamLabel(team)}）`, team, draft => {
        return engine.giveClue(draft, params, team);
      });
    }

    if (type === 'reveal') {
      this.assertCaptainCanAct(session, 'reveal');
      if (!this.game.settings.allowCaptainReveal) {
        throw new GameError('主持人未开启手机翻牌（请由电脑控制台翻牌，或点牌打讨论标记）', 403, 'CAPTAIN_REVEAL_DISABLED');
      }
      if (this.game.turnStage !== 'guess') throw new GameError('发布线索后才能翻牌', 409, 'BEFORE_CLUE');
      return this.transact(`队长翻牌（${teamLabel(team)}）`, team, draft => {
        return engine.revealCard(draft, { index: params.index, force: false }, team);
      });
    }

    if (type === 'tag') {
      if (!this.game.settings.allowCaptainTag) throw new GameError('主持人已关闭讨论标签', 403, 'TAG_DISABLED');
      const result = this.transact(
        `标签调整（${teamLabel(team)}）`,
        team,
        draft => engine.toggleTag(draft, team, params.index, team),
        { snapshot: false }
      );
      return result;
    }

    if (type === 'endTurn') {
      this.assertCaptainCanAct(session, 'endTurn');
      if (this.game.turnStage !== 'guess') throw new GameError('请先发线索；如需跳过线索请让控制台代操作', 409, 'NO_CLUE_YET');
      return this.transact(`队长结束回合（${teamLabel(team)}）`, team, draft => engine.endTurn(draft, {}, team));
    }

    if (type === 'help') {
      return this.transact('队长呼叫主持人', team, draft => {
        engine.pushAudit(draft, `【呼叫主持人】${teamLabel(team)}队长在手机端点击了“请求主持人协助”，IP=${session.ip || ''}`, 'help');
        engine.emitSignal(draft, 'captainHelp', { team });
      }, { snapshot: false });
    }

    throw new GameError(`未知的队长操作：${type}`);
  }

  // ---------------- 控制台动作 ----------------

  hostAction(type, params = {}) {
    switch (type) {
      case 'newGame': {
        const mode = params.mode || 'fresh';
        const result = this.startFreshGame(mode, {
          startTeam: params.startTeam,
          seed: params.seed ? String(params.seed) : undefined
        }, 'host', true);
        return { ok: true, round: result.round, turn: result.turn };
      }

      case 'reveal':
        return this.transact('控制台翻牌', 'host', draft => engine.revealCard(draft, params, 'host'));

      case 'unreveal':
        return this.transact('控制台盖回卡牌', 'host', draft => engine.unrevealCard(draft, params.index));

      case 'setCardRole':
        return this.transact('控制台修改卡牌身份', 'host', draft => engine.setCardRole(draft, params.index, params.role));

      case 'giveClue':
        return this.transact('控制台发布/修正线索', 'host', draft => engine.giveClue(draft, {
          word: params.word,
          number: params.number,
          unlimited: params.unlimited,
          team: params.team,
          force: Boolean(params.force),
          replace: params.replace !== false
        }, 'host'));

      case 'validateClue': {
        const check = engine.validateClue(this.game, params.word, params.number, params.unlimited);
        return { ok: true, check };
      }

      case 'endTurn':
        return this.transact('控制台结束回合', 'host', draft => engine.endTurn(draft, params, 'host'));

      case 'forceTurn':
        return this.transact('控制台强制换队', 'host', draft => {
          const to = params.team;
          if (!(draft.teams || ['red', 'blue']).includes(to)) throw new GameError('team 必须是当前模式中的队伍');
          if ((draft.eliminatedTeams || []).includes(to)) throw new GameError('该队已因刺客退出本局，不能强制行动');
          engine.endTurn(draft, { toTeam: to, reason: `裁判直接指定由${teamLabel(to)}行动` }, 'host');
        });

      case 'undo': {
        if (!this.undoStack.length) throw new GameError('没有可撤销的操作了', 409, 'NOTHING_TO_UNDO');
        const entry = this.undoStack.pop();
        this.redoStack.push({ label: entry.label, snapshot: engine.takeSnapshot(this.game), ts: Date.now(), actor: 'host' });
        const currentHistory = this.game.history;
        const currentAudit = this.game.auditLog;
        const prevSeq = this.game.seq;
        engine.applySnapshot(this.game, entry.snapshot);
        this.game.history = currentHistory;
        this.game.auditLog = currentAudit;
        this.game.seq = Math.max(prevSeq, this.game.seq || 0);
        engine.pushHistory(this.game, 'undo', `已撤销：${entry.label}`, 'host');
        engine.pushAudit(this.game, `撤销操作：${entry.label}`, 'host');
        engine.emitSignal(this.game, 'undo', { label: entry.label });
        this.game.rev += 1;
        this.afterCommit('host', true);
        return { undone: entry.label, undoCount: this.undoStack.length };
      }

      case 'redo': {
        if (!this.redoStack.length) throw new GameError('没有可重做的操作', 409, 'NOTHING_TO_REDO');
        const entry = this.redoStack.pop();
        this.undoStack.push({ label: entry.label, snapshot: engine.takeSnapshot(this.game), ts: Date.now(), actor: 'host' });
        const currentHistory = this.game.history;
        const currentAudit = this.game.auditLog;
        engine.applySnapshot(this.game, entry.snapshot);
        this.game.history = currentHistory;
        this.game.auditLog = currentAudit;
        engine.pushHistory(this.game, 'undo', `已重做：${entry.label}`, 'host');
        engine.pushAudit(this.game, `重做操作：${entry.label}`, 'host');
        engine.emitSignal(this.game, 'undo', { label: entry.label, redo: true });
        this.game.rev += 1;
        this.afterCommit('host', true);
        return { redone: entry.label };
      }

      case 'setPaused':
        return this.transact(params.paused ? '暂停游戏' : '继续游戏', 'host', draft => {
          engine.setPaused(draft, Boolean(params.paused));
        }, { snapshot: true });

      case 'timer':
        return this.transact(`计时器 ${params.action || ''}`, 'host', draft => engine.setTimer(draft, params), { snapshot: false });

      case 'setNotice': {
        const text = cleanDisplayText(params.text || '', 100);
        return this.transact('大屏公告', 'host', draft => {
          draft.notice = text;
          if (text) engine.pushHistory(draft, 'notice', `全场公告：${text}`, 'host');
          engine.emitSignal(draft, 'notice', { text });
        }, { snapshot: false });
      }

      case 'tag': {
        return this.transact('控制台标签调整', 'host', draft => engine.toggleTag(draft, params.team, params.index, 'host'), { snapshot: false });
      }

      case 'clearTags':
        return this.transact('清空所有讨论标签', 'host', draft => {
          engine.clearTags(draft);
          engine.emitSignal(draft, 'undo', {});
        }, { snapshot: true });

      case 'forceOutcome':
        return this.transact('裁判判定胜负/恢复', 'host', draft => engine.forceOutcome(draft, params.winner ?? null));

      case 'addScore':
        return this.transact('手动加分', 'host', draft => {
          if (!(draft.teams || ['red', 'blue']).includes(params.team)) throw new GameError('team 必须是当前模式中的队伍');
          draft.score[params.team] += 1;
          engine.pushHistory(draft, 'score', `${teamLabel(params.team)}胜场 +1（手动记分）`, 'host');
        }, { snapshot: true });

      case 'resetScore':
        return this.transact('清零胜场比分', 'host', draft => {
          draft.score = Object.fromEntries((draft.teams || ['red', 'blue']).map(team => [team, 0]));
          engine.pushHistory(draft, 'score', '胜场比分已清零', 'host');
        }, { snapshot: true });

      case 'updateSettings': {
        return this.transact('更新设置', 'host', draft => {
          const next = engine.sanitizeSettingsPatch(draft.settings, params.settings || {});
          draft.settings = next;
          if (params.settings && 'timerSeconds' in params.settings && !draft.timer.running) {
            draft.timer.durationSec = next.timerSeconds;
            draft.timer.remainingMs = next.timerSeconds * 1000;
          }
          if (params.packMix !== undefined) {
            draft.packMix = this.wordBank.cleanPackMix(params.packMix);
          }
          if (params.bannedWords !== undefined) {
            if (!Array.isArray(params.bannedWords)) throw new GameError('bannedWords 必须是数组');
            draft.bannedWords = params.bannedWords.map(x => String(x).trim()).filter(Boolean).slice(0, 2000);
          }
          if (params.presetMix !== undefined) {
            draft.packMix = this.wordBank.cleanPackMix(this.wordBank.presetMix(params.presetMix));
          }
          engine.pushAudit(draft, `更新后台设置：${Object.keys(params.settings || {}).join(', ')}${params.packMix || params.presetMix ? ' + 词包配比' : ''}`, 'host');
        }, { snapshot: false });
      }

      case 'reloadPacks': {
        const meta = this.wordBank.reload();
        const pool = this.wordBank.previewPool(this.game.packMix, this.game.bannedWords);
        engine.pushAudit(this.game, `重新扫描词包目录：加载 ${meta.length} 个词包，错误 ${this.wordBank.errors.length} 个`, 'host');
        this.scheduleSave();
        this.scheduleBroadcast();
        return { packs: meta, errors: this.wordBank.errors, pool };
      }

      case 'saveCustomPack': {
        const result = this.wordBank.saveCustomWords(params.words || []);
        engine.pushAudit(this.game, `保存自定义词包：${result.count} 个词`, 'host');
        this.scheduleBroadcast();
        return result;
      }

      case 'revokeSessions': {
        const n = this.revokeSessions(params.team || 'all', 'captain');
        return { revoked: n };
      }

      case 'revokeOperatives': {
        const n = this.revokeSessions(params.team || 'all', 'operative');
        return { revoked: n };
      }

      case 'changePassword': {
        const target = params.target;
        const password = String(params.password || '').trim();
        if (![...TEAM_IDS, 'host'].includes(target)) throw new GameError('target 必须是 red / blue / green / host');
        if (target === 'host') {
          if (password.length < 4 || password.length > 32 || /\s/.test(password)) {
            throw new GameError('控制台密码需为 4～32 位且不含空格');
          }
        } else {
          if (!/^\d{4}$/.test(password)) throw new GameError('队长 PIN 必须恰好是 4 位数字');
          const conflict = TEAM_IDS.some(team => team !== target && passwordForTeam(this.config, team) === password);
          if (conflict) throw new GameError('三队 PIN 必须互不相同');
        }

        const shouldRevoke = params.revoke !== false;
        let revoked = 0;
        if (isTeam(target)) {
          this.config[`${target}Password`] = password;
          if (shouldRevoke) revoked = this.revokeSessions(target, 'captain');
        } else {
          this.config.hostPassword = password;
          this.revokeAllHostSseExceptCurrent();
        }
        this.saveConfigNow();
        engine.pushAudit(this.game, `修改了${target === 'host' ? '控制台' : teamLabel(target)}密码（撤销旧会话=${shouldRevoke}）`, 'host');
        this.scheduleBroadcast();
        const out = { ok: true, revoked };
        if (target === 'host') out.newHostCookie = this.getHostCookieValue();
        return out;
      }

      case 'regenerateHostKey': {
        this.config.hostKey = randomHex(16);
        this.saveConfigNow();
        engine.pushAudit(this.game, '重新生成了控制台免密登录链接密钥（旧链接失效）', 'host');
        this.scheduleBroadcast();
        return { ok: true, newHostCookie: this.getHostCookieValue() };
      }

      case 'restoreBackup': {
        const b = params.backup;
        if (!b || typeof b !== 'object' || !b.game) {
          throw new GameError('存档格式不正确（缺少 25 张卡牌的 game 对象）', 400, 'INVALID_BACKUP');
        }
        // 先完整校验并在副本上准备状态；校验失败不得替换当前牌局或写入坏存档。
        const draft = this.normalizeImportedGame(b.game);
        draft.rev = (Number(this.game.rev) || 0) + 1;
        draft.seq = Number(draft.seq) || 1;
        let exportedAt = '未知时间';
        if (b.exportedAt) {
          const exportedDate = new Date(b.exportedAt);
          if (Number.isFinite(exportedDate.getTime())) exportedAt = exportedDate.toISOString();
        }
        this.pushUndoSnapshot('导入存档前的状态', 'host');
        engine.pushHistory(draft, 'system', '裁判从备份文件恢复了对局', 'host');
        engine.pushAudit(draft, `导入备份存档（导出于 ${exportedAt}）`, 'host');
        engine.emitSignal(draft, 'resume', {});
        this.game = draft;
        this.redoStack = [];
        this.afterCommit('host', true);
        return { ok: true, round: this.game.round };
      }

      case 'factoryResetGame':
        this.startFreshGame('fresh', {}, 'host', false);
        this.game.score = Object.fromEntries((this.game.teams || ['red', 'blue']).map(team => [team, 0]));
        this.game.round = 1;
        this.undoStack = [];
        this.redoStack = [];
        this.scheduleSave();
        return { ok: true };

      default:
        throw new GameError(`未知的控制台操作：${type}`, 404, 'UNKNOWN_ACTION');
    }
  }

  revokeAllHostSseExceptCurrent() {
    for (const [id, c] of [...this.sseClients]) {
      if (c.kind === 'host') this.removeSseClient(id);
    }
  }

  close() {
    if (this.timerHandle) clearTimeout(this.timerHandle);
    if (this.saveHandle) clearTimeout(this.saveHandle);
    if (this.broadcastHandle) clearTimeout(this.broadcastHandle);
    for (const id of [...this.sseClients.keys()]) this.removeSseClient(id);
    this.saveNow();
  }

  getLanUrls(port) {
    const base = this.config.basePath || '';
    const ips = getLanIPv4Addresses();
    return ips.map(x => ({
      name: x.name,
      ip: x.address,
      url: `http://${x.address}:${port}${base}`
    }));
  }

  getEffectivePublicBase(port, reqHost) {
    const base = this.config.basePath || '';
    const custom = (this.game && this.game.settings.publicUrl) || '';
    if (custom) return `${custom}${base}`;
    const lan = getLanIPv4Addresses();
    if (lan.length) return `http://${lan[0].address}:${port}${base}`;
    return `http://127.0.0.1:${port}${base}`;
  }

  getExportBackup() {
    return {
      app: 'codenames-cn-lan',
      formatVersion: 1,
      exportedAt: Date.now(),
      note: '仅包含牌局与规则设置，不包含密码和登录令牌。导入不会修改密码。',
      game: this.game,
      undoStack: this.undoStack.slice(-10)
    };
  }
}

module.exports = { GameService };
