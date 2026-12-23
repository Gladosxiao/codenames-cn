'use strict';

const path = require('path');
const crypto = require('crypto');
const { readJsonFile, writeJsonAtomic, randomHex, GameError } = require('./util');

function randomPin(digits = 4, exclude = []) {
  const min = 10 ** (digits - 1);
  const max = 10 ** digits - 1;
  for (let i = 0; i < 100; i++) {
    const v = String(crypto.randomInt(min, max + 1));
    if (!exclude.includes(v)) return v;
  }
  return String(min);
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
  if (!cfg.bluePassword || cfg.bluePassword === cfg.redPassword) {
    cfg.bluePassword = randomPin(4, [cfg.redPassword]);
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

  for (const k of ['redPassword', 'bluePassword', 'hostPassword']) {
    cfg[k] = String(cfg[k]);
    if (cfg[k].length < 4 || cfg[k].length > 32) {
      throw new GameError(`config.json 中 ${k} 长度需为 4～32 位`);
    }
  }
  if (cfg.redPassword === cfg.bluePassword) {
    throw new GameError('config.json 中红队与蓝队密码不能相同');
  }

  if (dirty || !existing) writeJsonAtomic(file, cfg);
  return { config: cfg, file };
}

function saveConfig(config, file) {
  writeJsonAtomic(file, config);
}

module.exports = { loadConfig, saveConfig, normalizeBasePath, randomPin };
