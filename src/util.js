'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class GameError extends Error {
  constructor(message, status = 400, code = 'BAD_REQUEST', details = undefined) {
    super(message);
    this.name = 'GameError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function randomHex(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function hashToken(salt, value) {
  return crypto.createHash('sha256').update(`${salt}:${value}`).digest('hex');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJsonFile(file, fallback = undefined) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
}

function writeJsonAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function normalizeWord(w) {
  return String(w || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function cleanDisplayText(s, maxLen = 100) {
  return String(s ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function () {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createRng(seed) {
  const seedStr = String(seed ?? randomHex(6));
  const next = mulberry32(xmur3(seedStr)());
  return {
    seed: seedStr,
    next,
    int(max) {
      return Math.floor(next() * max);
    },
    shuffle(arr) {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    },
    sample(arr, n) {
      return this.shuffle(arr).slice(0, Math.min(n, arr.length));
    }
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isLoopbackAddress(addr) {
  const a = String(addr || '').toLowerCase();
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || a.startsWith('127.');
}

function getLanIPv4Addresses() {
  const os = require('os');
  const nets = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(nets)) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      list.push({ name, address: a.address });
    }
  }
  list.sort((a, b) => {
    const rank = x => {
      if (x.startsWith('192.168.')) return 0;
      if (x.startsWith('10.')) return 1;
      if (/^172\.(1[6-9]|2\d|3[01])\./.test(x)) return 2;
      return 3;
    };
    return rank(a.address) - rank(b.address);
  });
  return list;
}

function teamLabel(team) {
  if (team === 'red') return '红队';
  if (team === 'blue') return '蓝队';
  if (team === 'green') return '绿队';
  if (team === 'neutral') return '平民';
  if (team === 'assassin') return '刺客';
  return String(team);
}

module.exports = {
  GameError,
  randomHex,
  safeEqual,
  hashToken,
  ensureDir,
  readJsonFile,
  writeJsonAtomic,
  parseCookies,
  normalizeWord,
  cleanDisplayText,
  createRng,
  clone,
  isLoopbackAddress,
  getLanIPv4Addresses,
  teamLabel
};
