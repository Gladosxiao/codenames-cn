'use strict';

const path = require('path');
const crypto = require('crypto');
const { readJsonFile, writeJsonAtomic, randomHex, GameError } = require('./util');

function randomPin(digits = 4, exclude = []) {
  const max = 10 ** digits;
  for (let i = 0; i < 100; i++) {
    const v = String(crypto.randomInt(0, max)).padStart(digits, '0');
    if (!exclude.includes(v)) return v;
  }
  throw new GameError('无法生成不重复的数字 PIN');
}

function validateConfig(cfg) {
  for (const key of ['redPassword', 'bluePassword', 'greenPassword']) {
    cfg[key] = String(cfg[key] || '');
    if (!/^\d{4}$/.test(cfg[key])) {
      throw new GameError(`config.json 中 ${key} 必须是 4 位数字 PIN`);
    }
  }
  if (new Set([cfg.redPassword, cfg.bluePassword, cfg.greenPassword]).size !== 3) {
    throw new GameError('config.json 中红、蓝、绿队 PIN 必须互不相同');
  }
  const hostPassword = String(cfg.hostPassword || '');
  if (hostPassword.length < 4 || hostPassword.length > 32 || /\s/.test(hostPassword)) {
    throw new GameError('config.json 中 hostPassword 需为 4～32 位且不含空格');
  }
  return cfg;
}

function normalizeBasePath(bp) {
  let s = String(bp || '').trim();
  if (!s || s === '/') return '';
  if (!s.startsWith('/')) s = '/' + s;
  s = s.replace(/\/+$/, '');
  if (!/^\/[a-zA-Z0-9/_-]+$/.test(s)) throw new GameError(`BASE_PATH 格式不合法：${bp}`);
  return s;
}

function loadConfig(rootDir) {
  const file = path.join(rootDir, 'config.json');
  let existing = null;
  try {
    existing = readJsonFile(file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`config.json 解析失败：${err.message}`);
  }

  let dirty = false;
  const cfg = existing && typeof existing === 'object' ? { ...existing } : {};

  const defaults = {
    port: 8080,
    host: '0.0.0.0',
    basePath: '',
    openBrowser: true,
    persistState: true
  };
  for (const [k, v] of Object.entries(defaults)) {
    if (cfg[k] === undefined) {
      cfg[k] = v;
      dirty = true;
    }
  }
  if (!cfg.redPassword) {
    cfg.redPassword = randomPin(4);
    dirty = true;
  }
  if (!cfg.bluePassword) {
    cfg.bluePassword = randomPin(4, [cfg.redPassword]);
    dirty = true;
  }
  if (!cfg.greenPassword) {
    cfg.greenPassword = randomPin(4, [cfg.redPassword, cfg.bluePassword]);
    dirty = true;
  }
  if (!cfg.hostPassword) {
    cfg.hostPassword = randomPin(6);
    dirty = true;
  }
  if (!cfg.hostKey) {
    cfg.hostKey = randomHex(16);
    dirty = true;
  }

  if (process.env.PORT !== undefined) cfg.port = Number(process.env.PORT);
  if (process.env.HOST !== undefined) cfg.host = process.env.HOST;
  if (process.env.BASE_PATH !== undefined) cfg.basePath = process.env.BASE_PATH;
  if (process.env.OPEN_BROWSER !== undefined) cfg.openBrowser = process.env.OPEN_BROWSER !== '0' && process.env.OPEN_BROWSER !== 'false';
  if (process.argv.includes('--no-open')) cfg.openBrowser = false;
  if (process.argv.includes('--open')) cfg.openBrowser = true;

  const portArg = process.argv.find(a => a.startsWith('--port='));
  if (portArg) cfg.port = Number(portArg.split('=')[1]);

  cfg.port = Number(cfg.port);
  if (!Number.isInteger(cfg.port) || cfg.port < 0 || cfg.port > 65535) {
    throw new GameError(`端口不合法：${cfg.port}（应为 0～65535 整数）`);
  }
  cfg.basePath = normalizeBasePath(cfg.basePath);
  validateConfig(cfg);

  if (dirty || !existing) writeJsonAtomic(file, cfg);
  return { config: cfg, file };
}

function saveConfig(config, file) {
  writeJsonAtomic(file, config);
}

module.exports = { loadConfig, saveConfig, normalizeBasePath, randomPin, validateConfig };
