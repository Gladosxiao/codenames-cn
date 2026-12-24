(function () {
  'use strict';

  const rawBase = window.__BASE_PATH__ || '';
  const BASE = rawBase && rawBase !== '/' ? rawBase.replace(/\/+$/, '') : '';
  const cbSymbols = { red: '●', blue: '▲', green: '◆', neutral: '■', assassin: '✕' };

  const ROLE_META = {
    red: { label: '红队特工', short: '红队', keyShort: '红', color: '#ff6b52', cb: cbSymbols.red, icon: 'user' },
    blue: { label: '蓝队特工', short: '蓝队', keyShort: '蓝', color: '#3dd1ee', cb: cbSymbols.blue, icon: 'user' },
    green: { label: '绿队特工', short: '绿队', keyShort: '绿', color: '#b7f34a', cb: cbSymbols.green, icon: 'user' },
    neutral: { label: '平民路人', short: '平民', keyShort: '民', color: '#d99b52', cb: cbSymbols.neutral, icon: 'users' },
    assassin: { label: '刺客', short: '刺客', keyShort: '刺', color: '#ef4444', cb: cbSymbols.assassin, icon: 'skull' }
  };

  function icon(name, extraClass) {
    const paths = {
      spy: '<path d="M12 3l8 4-1.5 3H5.5L4 7l8-4z"/><path d="M3 12h18"/><path d="M7 12l-1 6c2 2 10 2 12 0l-1-6"/><path d="M9 15h6"/>',
      shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/>',
      skull: '<circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><path d="M8 21h8v-2l2-2a7 7 0 10-12 0l2 2v2z"/><path d="M10 21v-2m4 2v-2"/>',
      user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
      users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 2.9-6 6.5-6s6.5 2.5 6.5 6"/><path d="M16 4.5a3.5 3.5 0 010 7M18 14.5c2 .8 3.5 2.6 3.5 5.5"/>',
      eye: '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>',
      eyeOff: '<path d="M3 3l18 18M10.6 6c.5-.05.9-.05 1.4-.05 6.5 0 10 6.05 10 6.05a17 17 0 01-3.2 3.8M6.3 6.8C3.6 8.7 2 12 2 12s3.5 6.5 10 6.5c1.9 0 3.5-.4 4.8-1"/>',
      hand: '<path d="M8 12V5.5a1.5 1.5 0 013 0V11m0-5.5a1.5 1.5 0 013 0V11m0-4a1.5 1.5 0 013 0v6c0 4.5-2.5 8-6.5 8-3 0-4.5-1.5-6-4l-2-3.5a1.5 1.5 0 012.5-1.5L8 14"/>',
      tag: '<path d="M20.6 13.4L12 22l-9-9V3h10l7.6 7.6a2 2 0 010 2.8z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
      wifi: '<path d="M2.5 8.5a15 15 0 0119 0M5.8 12.2a10 10 0 0112.4 0M9 15.8a5 5 0 016 0"/><circle cx="12" cy="19" r="1" fill="currentColor"/>',
      clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      trophy: '<path d="M8 4h8v5a4 4 0 01-8 0V4z"/><path d="M8 5H4v2a4 4 0 004 4M16 5h4v2a4 4 0 01-4 4M12 13v5M8 21h8M9 18h6"/>',
      undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 016 6v1a6 6 0 01-6 6H9"/>',
      redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 00-6 6v1a6 6 0 006 6h5"/>',
      settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 01-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 01-4 0v-.1a1.7 1.7 0 00-1.1-1.6 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 01-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 010-4h.1A1.7 1.7 0 004.6 9a1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 012.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 014 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 012.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9c.2.7.8 1.1 1.5 1H21a2 2 0 010 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
      wrench: '<path d="M14.7 6.3a4.5 4.5 0 00-6 5.9L3 18l3 3 5.8-5.7a4.5 4.5 0 005.9-6l-3 3-2.5-.5-.5-2.5 3-3z"/>',
      book: '<path d="M4 4h6a3 3 0 013 3v14a2.5 2.5 0 00-2.5-2.5H4V4z"/><path d="M20 4h-4a3 3 0 00-3 3v14a2.5 2.5 0 012.5-2.5H20V4z"/>',
      volume: '<path d="M11 5L6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13"/>',
      maximize: '<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>',
      copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>',
      play: '<path d="M6 4l14 8-14 8V4z"/>',
      pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
      rotate: '<path d="M3 12a9 9 0 109-9 9.7 9.7 0 00-6.7 2.7L3 8"/><path d="M3 3v5h5"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      minus: '<path d="M5 12h14"/>',
      alert: '<path d="M10.3 3.6L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.6a2 2 0 00-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
      check: '<path d="M20 6L9 17l-5-5"/>',
      refresh: '<path d="M21 12a9 9 0 11-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
      key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L21 2m-4 4l3 3m-6 0l2.5 2.5"/>',
      monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
      phone: '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>',
      tv: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M7 2l5 3 5-3"/>',
      arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
      external: '<path d="M14 3h7v7M10 14L21 3M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/>',
      x: '<path d="M18 6L6 18M6 6l12 12"/>',
      lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>',
      megaphone: '<path d="M3 11l18-6v14l-18-6v-2z" transform="translate(0,1)"/><path d="M11.6 16.8a3 3 0 11-5.8-1.6"/>',
      help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 014.9.7c0 1.8-2.4 2.1-2.4 3.8M12 17h.01"/>',
      download: '<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>',
      upload: '<path d="M12 16V4M7 9l5-5 5 5M4 21h16"/>',
      logout: '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>',
      info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
      heart: '<path d="M20.8 4.6a5.5 5.5 0 00-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 00-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 000-7.8z"/>'
    };
    return `<svg class="icon ${extraClass || ''}" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.info}</svg>`;
  }

  async function api(path, opts = {}) {
    const { method = 'GET', body, timeoutMs = 15000 } = opts;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    try {
      const res = await fetch(BASE + path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        credentials: 'same-origin',
        signal: ctrl.signal,
        cache: 'no-store'
      });
      let json = null;
      try { json = await res.json(); } catch { json = null; }
      if (!res.ok || (json && json.ok === false)) {
        const err = new Error((json && json.error) || `请求失败（HTTP ${res.status}）`);
        err.status = res.status;
        err.code = (json && json.code) || 'HTTP_' + res.status;
        err.details = json && json.details;
        throw err;
      }
      return json;
    } catch (e) {
      if (e.name === 'AbortError') {
        const err = new Error('请求超时，请检查手机 Wi-Fi 与服务器连接');
        err.code = 'TIMEOUT';
        throw err;
      }
      if (!e.status && !e.code) {
        const err = new Error('无法连接服务器，请确认与电脑在同一 Wi-Fi');
        err.code = 'NETWORK_ERROR';
        throw err;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  function connectSSE(view, { onState, onConnection, onKicked }) {
    let es = null;
    let closed = false;
    function open() {
      if (closed) return;
      es = new EventSource(`${BASE}/api/events?view=${encodeURIComponent(view)}`);
      es.onopen = () => onConnection && onConnection('connected');
      es.addEventListener('state', ev => {
        try {
          const s = JSON.parse(ev.data);
          onState && onState(s);
        } catch (err) {
          console.error('[SSE] 状态解析失败', err);
        }
      });
      es.addEventListener('kicked', () => {
        if (es) es.close();
        onKicked && onKicked();
      });
      es.onerror = () => {
        if (!closed) onConnection && onConnection('reconnecting');
      };
    }
    open();
    return {
      close() {
        closed = true;
        if (es) es.close();
      },
      reopen() {
        closed = false;
        if (es) es.close();
        open();
      }
    };
  }

  const SoundFX = (function () {
    let ctx = null;
    let unlocked = false;
    const listeners = new Set();
    const playListeners = new Set();

    function ensureCtx() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
      }
      return ctx;
    }

    function unlock() {
      const c = ensureCtx();
      if (!c) return false;
      if (c.state === 'suspended') c.resume().catch(() => {});
      unlocked = true;
      listeners.forEach(fn => fn(unlocked));
      return true;
    }

    function tone({ freq = 440, endFreq = null, type = 'sine', dur = 0.15, gain = 0.14, delay = 0 }) {
      const c = ensureCtx();
      if (!c) return;
      const t0 = c.currentTime + delay;
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + Math.min(0.02, dur / 4));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g);
      g.connect(c.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    }

    function noise({ dur = 0.09, gain = 0.15, filterFreq = 1800, delay = 0 }) {
      const c = ensureCtx();
      if (!c) return;
      const t0 = c.currentTime + delay;
      const len = Math.max(1, Math.floor(c.sampleRate * dur));
      const buffer = c.createBuffer(1, len, c.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
      const src = c.createBufferSource();
      src.buffer = buffer;
      const filter = c.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = filterFreq;
      filter.Q.value = 0.9;
      const g = c.createGain();
      g.gain.setValueAtTime(gain, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter);
      filter.connect(g);
      g.connect(c.destination);
      src.start(t0);
    }

    function play(name) {
      playListeners.forEach(listener => { try { listener(name); } catch { /* ignore */ } });
      const c = ensureCtx();
      if (!c) return;
      if (c.state === 'suspended') c.resume().catch(() => {});
      switch (name) {
        case 'flip':
          noise({ dur: 0.09, gain: 0.22, filterFreq: 2200 });
          tone({ freq: 420, endFreq: 720, type: 'triangle', dur: 0.1, gain: 0.08, delay: 0.04 });
          break;
        case 'correct':
          noise({ dur: 0.055, gain: 0.1, filterFreq: 3200, delay: 0.04 });
          [523.25, 659.25, 1046.5].forEach((f, i) => tone({ freq: f, type: 'square', dur: 0.11, gain: 0.075, delay: 0.05 + i * 0.065 }));
          tone({ freq: 261.6, type: 'triangle', dur: 0.32, gain: 0.11, delay: 0.06 });
          break;
        case 'neutral':
          noise({ dur: 0.16, gain: 0.17, filterFreq: 480, delay: 0.04 });
          tone({ freq: 174.6, endFreq: 82, type: 'square', dur: 0.28, gain: 0.1, delay: 0.05 });
          tone({ freq: 116.5, type: 'triangle', dur: 0.34, gain: 0.12, delay: 0.11 });
          break;
        case 'wrong':
          noise({ dur: 0.14, gain: 0.16, filterFreq: 900, delay: 0.04 });
          [392, 311, 233].forEach((f, i) => tone({ freq: f, endFreq: f * 0.72, type: 'sawtooth', dur: 0.2, gain: 0.075, delay: 0.04 + i * 0.12 }));
          tone({ freq: 92, type: 'square', dur: 0.38, gain: 0.08, delay: 0.18 });
          break;
        case 'clue':
          tone({ freq: 659.25, type: 'sine', dur: 0.22, gain: 0.14 });
          tone({ freq: 880, type: 'sine', dur: 0.34, gain: 0.14, delay: 0.14 });
          break;
        case 'turn':
          tone({ freq: 523.25, type: 'triangle', dur: 0.14, gain: 0.11 });
          tone({ freq: 659.25, type: 'triangle', dur: 0.18, gain: 0.11, delay: 0.12 });
          break;
        case 'win':
          [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
            tone({ freq: f, type: 'triangle', dur: 0.38, gain: 0.15, delay: i * 0.11 });
            tone({ freq: f / 2, type: 'sine', dur: 0.42, gain: 0.09, delay: i * 0.11 });
          });
          break;
        case 'assassin':
          noise({ dur: 0.5, gain: 0.26, filterFreq: 380 });
          tone({ freq: 160, endFreq: 48, type: 'sawtooth', dur: 1.1, gain: 0.14 });
          tone({ freq: 130.8, endFreq: 49, type: 'sawtooth', dur: 1.2, gain: 0.1, delay: 0.05 });
          tone({ freq: 196, endFreq: 55, type: 'triangle', dur: 1.2, gain: 0.12, delay: 0.05 });
          [0, 0.18, 0.36].forEach(d => tone({ freq: 740, endFreq: 420, type: 'square', dur: 0.12, gain: 0.07, delay: d }));
          break;
        case 'timeout':
          [0, 0.24, 0.48].forEach(d => tone({ freq: 880, type: 'square', dur: 0.14, gain: 0.06, delay: d }));
          break;
        case 'notice':
          tone({ freq: 987.77, type: 'sine', dur: 0.18, gain: 0.12 });
          tone({ freq: 1318.5, type: 'sine', dur: 0.3, gain: 0.1, delay: 0.12 });
          break;
        case 'help':
          [0, 0.16, 0.32].forEach(d => tone({ freq: 1046.5, type: 'sine', dur: 0.12, gain: 0.13, delay: d }));
          break;
        case 'newGame':
          [392, 523.25, 659.25, 783.99].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.22, gain: 0.12, delay: i * 0.08 }));
          break;
        case 'click':
        default:
          tone({ freq: 640, type: 'sine', dur: 0.04, gain: 0.05 });
          break;
      }
    }

    function playSignal(sig) {
      if (!sig || !sig.kind) return;
      switch (sig.kind) {
        case 'clue':
          play('clue');
          break;
        case 'reveal':
          play('flip');
          if (sig.color === sig.team) play('correct');
          else if (sig.color === 'neutral') play('neutral');
          else play('wrong');
          if (sig.turnEnded) {
            setTimeout(() => { try { play('turn'); } catch {} }, 520);
          }
          break;
        case 'win':
          play('win');
          break;
        case 'assassin':
          play('assassin');
          if (!sig.continuing) setTimeout(() => { try { play('win'); } catch {} }, 900);
          break;
        case 'turn':
          play('turn');
          break;
        case 'timeout':
          play('timeout');
          break;
        case 'notice':
          play('notice');
          break;
        case 'newGame':
          play('newGame');
          break;
        case 'captainHelp':
          play('help');
          break;
        default:
          break;
      }
    }

    return {
      unlock,
      play,
      playSignal,
      isUnlocked: () => unlocked && ctx && ctx.state === 'running',
      onPlay: fn => { playListeners.add(fn); return () => playListeners.delete(fn); },
      onUnlockChange: fn => { listeners.add(fn); return () => listeners.delete(fn); }
    };
  })();

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  }

  function computeTimer(state, clockOffset = 0) {
    const t = state.timer || {};
    const now = Date.now() + clockOffset;
    const ms = t.running && t.endsAt != null ? Math.max(0, t.endsAt - now) : Math.max(0, t.remainingMs || 0);
    const sec = ms > 0 ? Math.ceil(ms / 1000) : 0;
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    const totalMs = Math.max(1000, (t.durationSec || state.settings?.timerSeconds || 90) * 1000);
    return {
      ms,
      text: `${mm}:${ss}`,
      ratio: Math.max(0, Math.min(1, ms / totalMs)),
      running: Boolean(t.running),
      timedOut: Boolean(t.timedOut) || (ms === 0 && !t.running && t.timedOut),
      urgent: Boolean(t.running) && ms <= 10000
    };
  }

  function buildCard(card, opts = {}) {
    const {
      view = 'screen',
      colorblind = false,
      viewerTeam = null,
      phase = 'playing',
      onClick = null,
      showPalette = false,
      onSetRole = null,
      shortRoleBadge = false
    } = opts;

    const el = document.createElement('div');
    const word = String(card.word ?? '');
    const len = Array.from(word).length;
    const lenCls = `len-${Math.min(7, Math.max(1, len))}`;
    el.className = `cn-card ${lenCls}`;

    const color = card.role || card.color || null;
    if (card.revealed) {
      el.classList.add('is-revealed');
      if (color) el.classList.add(`c-${color}`);
    } else if ((view === 'captain' || view === 'host') && color) {
      el.classList.add(`c-${color}`);
      if (view === 'captain' && viewerTeam && color === viewerTeam) el.classList.add('is-mine-target');
    } else if (color && view !== 'captain' && view !== 'host') {
      if (phase === 'over') el.classList.add(`c-${color}`, 'is-postgame');
      else el.classList.add(`c-${color}`, 'is-key-preview');
    } else if (view === 'host' && !color) {
      el.classList.add('c-hidden');
    }

    if (opts.extraClass) el.classList.add(...opts.extraClass.split(/\s+/).filter(Boolean));
    el.dataset.index = String(card.index);
    el.setAttribute('role', 'button');
    let ariaRole = '';
    if (color) {
      if (view === 'captain' && viewerTeam) {
        if (color === 'assassin') ariaRole = '刺客';
        else if (color === 'neutral') ariaRole = '平民';
        else ariaRole = color === viewerTeam ? '我方特工' : '对方特工';
      } else {
        ariaRole = ROLE_META[color].short;
      }
    }
    el.setAttribute('aria-label', `${word}${ariaRole ? `，${ariaRole}` : ''}${card.revealed ? '，已翻开' : ''}`);

    // 顶栏：身份小标 + 色盲符号
    const top = document.createElement('div');
    top.className = 'card-top';
    let badgeText = opts.badgeText || '';
    if (!badgeText) {
      if (view === 'captain' && color) {
        if (color === 'assassin') badgeText = '刺客';
        else if (color === 'neutral') badgeText = '路人';
        else if (viewerTeam && color === viewerTeam) badgeText = '我方';
        else badgeText = '对方';
      } else if (view === 'host' && color) {
        badgeText = shortRoleBadge ? ROLE_META[color].keyShort : ROLE_META[color].short;
      } else if (card.revealed && color) {
        badgeText = ROLE_META[color].short;
      } else if (color && phase !== 'over' && view === 'screen') {
        badgeText = '演示';
      } else if (color && phase === 'over' && view === 'screen') {
        badgeText = ROLE_META[color].short;
      }
    }

    if (badgeText) {
      const b = document.createElement('span');
      const rbColor = color ? `rb-${color}` : '';
      b.className = `card-role-badge ${rbColor}`;
      b.textContent = badgeText;
      top.appendChild(b);
    } else {
      const spacer = document.createElement('span');
      top.appendChild(spacer);
    }
    if (colorblind && color && (card.revealed || view !== 'screen' || phase === 'over' || !card.revealed)) {
      // 色盲符号只出现在颜色已知（已公开或本人有权查看）的卡上
      const visibleCb = card.revealed || view === 'captain' || view === 'host' || phase === 'over' || card.color !== null;
      if (visibleCb) {
        const cb = document.createElement('span');
        cb.className = 'card-cb';
        cb.textContent = cbSymbols[color] || '';
        cb.title = ROLE_META[color].label;
        top.appendChild(cb);
      }
    }
    el.appendChild(top);

    const w = document.createElement('div');
    w.className = 'card-word';
    w.textContent = word;
    el.appendChild(w);

    // 标签（改色调试模式下底部留给色板，避免重叠）
    if (!showPalette && Array.isArray(card.tags) && card.tags.length) {
      const tagsWrap = document.createElement('div');
      tagsWrap.className = 'card-tags';
      if (card.tags.includes('red')) {
        const tr = document.createElement('span');
        tr.className = 'tag-pill tag-red';
        tr.textContent = '红队';
        tagsWrap.appendChild(tr);
      } else {
        const sp = document.createElement('span');
        tagsWrap.appendChild(sp);
      }
      if (card.tags.includes('blue')) {
        const tb = document.createElement('span');
        tb.className = 'tag-pill tag-blue';
        tb.textContent = '蓝队';
        tagsWrap.appendChild(tb);
      }
      if (card.tags.includes('green')) {
        const tg = document.createElement('span');
        tg.className = 'tag-pill tag-green';
        tg.textContent = '绿队';
        tagsWrap.appendChild(tg);
      }
      el.appendChild(tagsWrap);
    }

    // 控制台调试改色小按钮
    if (showPalette && !card.revealed && onSetRole) {
      const pal = document.createElement('div');
      pal.className = 'card-mini-palette';
      const items = [
        ['red', '红'],
        ['blue', '蓝'],
        ...(opts.teamMode === 'triad' ? [['green', '绿']] : []),
        ['neutral', '民'],
        ['assassin', '刺']
      ];
      for (const [r, label] of items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `mp-btn mp-${r}`;
        b.textContent = label;
        b.title = `设为${ROLE_META[r].label}`;
        b.addEventListener('click', ev => {
          ev.stopPropagation();
          onSetRole(card.index, r);
        });
        pal.appendChild(b);
      }
      el.appendChild(pal);
    }

    if (onClick) {
      el.style.cursor = 'pointer';
      el.tabIndex = 0;
      el.addEventListener('click', () => onClick(card, el));
      el.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick(card, el);
        }
      });
    } else {
      el.removeAttribute('role');
      el.tabIndex = -1;
    }
    return el;
  }

  function renderBoard(container, cards, opts) {
    const frag = document.createDocumentFragment();
    const justSet = opts && opts.justRevealedSet;
    for (const c of cards) {
      const el = buildCard(c, opts);
      if (justSet && justSet.has(c.index) && c.revealed) el.classList.add('just-revealed');
      frag.appendChild(el);
    }
    container.replaceChildren(frag);
  }

  function toast(msg, type = 'info', opts = {}) {
    let root = document.getElementById('toastRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'toastRoot';
      document.body.appendChild(root);
    }
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.setAttribute('role', type === 'err' || type === 'warn' ? 'alert' : 'status');
    el.setAttribute('aria-live', type === 'err' || type === 'warn' ? 'assertive' : 'polite');
    const span = document.createElement('span');
    span.textContent = String(msg);
    el.appendChild(span);
    const dismiss = () => { if (el.parentNode) el.parentNode.removeChild(el); };
    if (opts.actionText && typeof opts.onAction === 'function') {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = opts.actionText;
      b.addEventListener('click', () => { dismiss(); opts.onAction(); });
      el.appendChild(b);
    }
    root.appendChild(el);
    while (root.children.length > 4) root.removeChild(root.firstChild);
    setTimeout(dismiss, opts.duration || 3200);
  }

  function confirmDialog({ title = '确认操作', body = '', okText = '确定', cancelText = '取消', danger = false, extraHtml = '' }) {
    return new Promise(resolve => {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML = `
        <div class="modal" role="dialog" aria-modal="true">
          <div class="modal-head"><span>${escapeHtml(title)}</span><button type="button" class="btn btn-ghost btn-sm" data-act="cancel">${icon('x')}</button></div>
          <div class="modal-body"><div>${escapeHtml(body)}</div>${extraHtml ? `<div class="mt8">${extraHtml}</div>` : ''}</div>
          <div class="modal-foot">
            <button type="button" class="btn btn-outline" data-act="cancel">${escapeHtml(cancelText)}</button>
            <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok">${escapeHtml(okText)}</button>
          </div>
        </div>`;
      const done = val => {
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        resolve(val);
      };
      const onKey = e => {
        if (e.key === 'Escape') done(false);
        if (e.key === 'Enter' && document.activeElement && document.activeElement.dataset.act === 'ok') done(true);
      };
      backdrop.querySelectorAll('[data-act]').forEach(b => {
        b.addEventListener('click', () => done(b.dataset.act === 'ok'));
      });
      backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) done(false); });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(backdrop);
      const okBtn = backdrop.querySelector('[data-act="ok"]');
      if (okBtn) okBtn.focus();
    });
  }

  const Confetti = (function () {
    let activeCanvas = null;
    let rafId = 0;
    function burst(colors = ['#f8543a', '#3dd1ee', '#fbbf24', '#34d399']) {
      stop();
      const canvas = document.createElement('canvas');
      canvas.className = 'confetti-canvas';
      document.body.appendChild(canvas);
      activeCanvas = canvas;
      const ctx = canvas.getContext('2d');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.scale(dpr, dpr);
      const parts = [];
      for (let i = 0; i < 110; i++) {
        parts.push({
          x: w * 0.5 + (Math.random() - 0.5) * w * 0.55,
          y: h * 0.2 + (Math.random() - 0.5) * 60,
          vx: (Math.random() - 0.5) * 16,
          vy: -Math.random() * 13 - 4,
          size: 6 + Math.random() * 7,
          color: colors[i % colors.length],
          rot: Math.random() * Math.PI * 2,
          vr: (Math.random() - 0.5) * 0.28
        });
      }
      const start = performance.now();
      function frame(now) {
        const elapsed = now - start;
        ctx.clearRect(0, 0, w, h);
        if (elapsed > 3800) { stop(); return; }
        for (const p of parts) {
          p.vy += 0.34;
          p.vx *= 0.992;
          p.x += p.vx;
          p.y += p.vy;
          p.rot += p.vr;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.globalAlpha = Math.max(0, 1 - Math.max(0, elapsed - 2500) / 1300);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
          ctx.restore();
        }
        rafId = requestAnimationFrame(frame);
      }
      rafId = requestAnimationFrame(frame);
    }
    function stop() {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      if (activeCanvas) { activeCanvas.remove(); activeCanvas = null; }
    }
    return { burst, stop };
  })();

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {
        toast('浏览器限制自动全屏，请按 F11 全屏', 'warn');
      });
    }
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function hydrateIcons(root = document) {
    root.querySelectorAll('[data-icon]').forEach(el => {
      el.innerHTML = icon(el.dataset.icon);
      el.classList.add('icon-slot');
    });
  }

  window.CN = {
    BASE,
    ROLE_META,
    icon,
    api,
    connectSSE,
    SoundFX,
    Confetti,
    escapeHtml,
    fmtTime,
    computeTimer,
    buildCard,
    renderBoard,
    toast,
    confirmDialog,
    toggleFullscreen,
    copyText,
    hydrateIcons
  };
  hydrateIcons();
})();
