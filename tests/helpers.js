'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../server');

function makeTempRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codenames-test-'));
  fs.cpSync(path.join(__dirname, '..', 'data', 'words'), path.join(dir, 'data', 'words'), { recursive: true });
  fs.cpSync(path.join(__dirname, '..', 'public'), path.join(dir, 'public'), { recursive: true });
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  return dir;
}

async function startTestApp(t, overrides = {}, persistState = false) {
  const rootDir = overrides.rootDir || makeTempRoot(t);
  const app = createApp({
    rootDir,
    persistState,
    configOverride: {
      port: 0,
      host: '127.0.0.1',
      openBrowser: false,
      persistState,
      ...(overrides.configOverride || {})
    }
  });
  await app.start(0);
  t.after(async () => { await app.stop(); });
  return app;
}

function httpJson(base, urlPath, { method = 'GET', body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + urlPath);
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...(cookie ? { Cookie: cookie } : {})
      }
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', d => { raw += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch { /* not json */ }
        const setCookie = res.headers['set-cookie'] ? res.headers['set-cookie'][0].split(';')[0] : null;
        resolve({ status: res.statusCode, json, raw, cookie: setCookie, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function readNextSseState(base, urlPath, { cookie, timeoutMs = 3000, predicate } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + urlPath);
    let settled = false;
    const req = http.get({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      headers: cookie ? { Cookie: cookie } : {}
    }, res => {
      if (res.statusCode !== 200) {
        settled = true;
        clearTimeout(timer);
        res.resume();
        reject(Object.assign(new Error(`SSE status ${res.statusCode}`), { status: res.statusCode }));
        return;
      }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        if (settled) return;
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLine = block.split('\n').find(l => l.startsWith('data:'));
          if (!dataLine) continue;
          try {
            const parsed = JSON.parse(dataLine.slice(5).trim());
            if (predicate && !predicate(parsed)) continue;
            settled = true;
            clearTimeout(timer);
            req.destroy();
            resolve(parsed);
            return;
          } catch (e) {
            settled = true;
            clearTimeout(timer);
            req.destroy();
            reject(e);
            return;
          }
        }
      });
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new Error('SSE 等待状态超时'));
    }, timeoutMs);
    req.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function hostCookie(app) {
  const r = await httpJson(`http://127.0.0.1:${app.port}`, `/console?key=${app.config.hostKey}`);
  return r.cookie;
}

async function captainLogin(app, team, password) {
  const r = await httpJson(`http://127.0.0.1:${app.port}`, '/api/captain/login', {
    method: 'POST',
    body: { team, password: password || (team === 'red' ? app.config.redPassword : app.config.bluePassword) }
  });
  return r;
}

module.exports = { makeTempRoot, startTestApp, httpJson, readNextSseState, hostCookie, captainLogin };
