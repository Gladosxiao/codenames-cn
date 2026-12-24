'use strict';

const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { loadConfig, validateConfig } = require('./src/config');
const { WordBank } = require('./src/words');
const { GameService } = require('./src/service');
const {
  GameError,
  safeEqual,
  parseCookies,
  getLanIPv4Addresses
} = require('./src/util');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        reject(new GameError(`请求体过大（上限 ${Math.round(maxBytes / 1024)}KB）`, 413, 'BODY_TOO_LARGE'));
        // 不销毁入站流：继续排空并丢弃剩余字节，才能把可读的 413 响应完整送回客户端。
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (!chunks.length) return resolve({});
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!contentType.startsWith('application/json')) {
        return reject(new GameError('POST 请求必须使用 application/json', 415, 'UNSUPPORTED_MEDIA_TYPE'));
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new GameError('请求 JSON 必须是对象', 400, 'BAD_JSON'));
        }
        resolve(parsed);
      } catch {
        reject(new GameError('请求 JSON 格式不正确', 400, 'BAD_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function createApp(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const { config, file: configFile } = loadConfig(rootDir);
  if (options.configOverride) {
    Object.assign(config, options.configOverride);
    validateConfig(config);
  }

  const publicDir = path.join(rootDir, 'public');
  const basePath = config.basePath || '';
  const cookiePath = basePath ? `${basePath}/` : '/';

  const wordBank = options.wordBank || new WordBank(path.join(rootDir, 'data', 'words'));
  const service = new GameService({
    rootDir,
    config,
    configFile,
    wordBank,
    persistState: options.persistState !== undefined ? options.persistState : config.persistState
  });

  let boundPort = Number(config.port) || 8080;

  function getCookieHost() {
    return service.getHostCookieValue();
  }

  function isHostReq(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    return service.verifyHostToken(cookies.cn_host);
  }

  function getCaptainSession(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies.cn_cap || '';
    const session = service.getSession(token);
    if (session && (session.role || 'captain') === 'captain') service.touchSession(token);
    return { session: session && (session.role || 'captain') === 'captain' ? session : null, token };
  }

  function getOperativeSession(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies.cn_op || '';
    const session = service.getSession(token);
    if (session && session.role === 'operative') service.touchSession(token);
    return { session: session && session.role === 'operative' ? session : null, token };
  }

  function requireHost(req) {
    if (!isHostReq(req)) throw new GameError('控制台未登录或登录已失效，请输入控制台密码', 401, 'HOST_AUTH_REQUIRED');
  }

  function requireCaptain(req) {
    const { session, token } = getCaptainSession(req);
    if (!session) throw new GameError('队长权限未解锁，请输入 4 位数字 PIN', 401, 'CAPTAIN_AUTH_REQUIRED');
    if (!(service.game.teams || ['red', 'blue']).includes(session.team)) {
      throw new GameError('当前牌局不包含该队，请重新选择队伍', 401, 'CAPTAIN_AUTH_REQUIRED');
    }
    return { session, token };
  }

  function requireOperative(req) {
    const { session, token } = getOperativeSession(req);
    if (!session) throw new GameError('队员接入已失效，请重新选择队伍与代号', 401, 'OPERATIVE_AUTH_REQUIRED');
    if (!(service.game.teams || ['red', 'blue']).includes(session.team)) {
      throw new GameError('当前牌局不包含该队，请重新接入', 401, 'OPERATIVE_AUTH_REQUIRED');
    }
    return { session, token };
  }

  function hostCookieHeader(value, maxAge = 7 * 24 * 3600) {
    return `cn_host=${encodeURIComponent(value)}; HttpOnly; Path=${cookiePath}; Max-Age=${maxAge}; SameSite=Lax`;
  }

  function capCookieHeader(value, maxAge = 7 * 24 * 3600) {
    return `cn_cap=${encodeURIComponent(value)}; HttpOnly; Path=${cookiePath}; Max-Age=${maxAge}; SameSite=Lax`;
  }

  function opCookieHeader(value, maxAge = 7 * 24 * 3600) {
    return `cn_op=${encodeURIComponent(value)}; HttpOnly; Path=${cookiePath}; Max-Age=${maxAge}; SameSite=Lax`;
  }

  function clearCookieHeader(name) {
    return `${name}=; HttpOnly; Path=${cookiePath}; Max-Age=0; SameSite=Lax`;
  }

  function clientIp(req) {
    const a = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
    return a.replace(/^::ffff:/, '');
  }

  function buildLinks(req) {
    const port = boundPort || Number(config.port) || 8080;
    const base = service.getEffectivePublicBase(port, req.headers.host);
    const lanUrls = service.getLanUrls(port);
    const redUrl = `${base}/captain?team=red`;
    const blueUrl = `${base}/captain?team=blue`;
    return {
      port,
      basePath,
      teams: (service.game.teams || ['red', 'blue']).slice(),
      teamMode: service.game.teamMode || 'classic',
      effectiveBase: base,
      lanUrls,
      localBase: `http://127.0.0.1:${port}${basePath}`,
      screenPath: `${basePath}/screen`,
      consolePath: `${basePath}/console`,
      captainPath: `${basePath}/captain`,
      operativePath: `${basePath}/operative`,
      redCaptainUrl: redUrl,
      blueCaptainUrl: blueUrl,
      captainCommonUrl: `${base}/captain`,
      operativeCommonUrl: `${base}/operative`
    };
  }

  function serveHtml(res, fileName) {
    const file = path.join(publicDir, fileName);
    fs.readFile(file, 'utf8', (err, content) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('页面文件不存在');
        return;
      }
      const inject = `<script>window.__BASE_PATH__=${JSON.stringify(basePath)};</script>\n</head>`;
      const html = content.includes('</head>') ? content.replace('</head>', inject) : inject + content;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'no-referrer'
      });
      res.end(html);
    });
  }

  function serveStatic(req, res, pathname) {
    const rel = pathname.replace(/^\/+/, '');
    const full = path.resolve(publicDir, rel);
    if (full !== publicDir && !full.startsWith(publicDir + path.sep)) {
      sendJson(res, 403, { ok: false, error: '禁止访问该路径' });
      return;
    }
    fs.stat(full, (err, stat) => {
      if (err || !stat.isFile()) {
        sendJson(res, 404, { ok: false, error: '资源不存在' });
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(full).pipe(res);
    });
  }

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return sendJson(res, 400, { ok: false, error: 'URL 解析失败' });
    }

    let pathname = url.pathname;
    if (basePath) {
      if (pathname === '/' || pathname === '') {
        res.writeHead(302, { Location: `${basePath}/` });
        return res.end();
      }
      if (pathname === basePath) pathname = '/';
      else if (pathname.startsWith(basePath + '/')) pathname = pathname.slice(basePath.length);
      else return sendJson(res, 404, { ok: false, error: `请访问带前缀的地址：${basePath}/...` });
    }

    const method = req.method || 'GET';
    const ip = clientIp(req);

    try {
      // 尾斜杠规范化，确保相对静态资源路径稳定
      if (method === 'GET' && /^\/(console|screen|captain|operative)\/$/.test(pathname)) {
        const qs = url.search || '';
        res.writeHead(302, { Location: `${basePath}${pathname.slice(0, -1)}${qs}` });
        return res.end();
      }

      // ---------- 页面 ----------
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        return serveHtml(res, 'index.html');
      }
      if (method === 'GET' && pathname === '/screen') return serveHtml(res, 'screen.html');
      if (method === 'GET' && pathname === '/captain') return serveHtml(res, 'captain.html');
      if (method === 'GET' && pathname === '/operative') return serveHtml(res, 'operative.html');
      if (method === 'GET' && pathname === '/console') {
        const key = url.searchParams.get('key');
        if (key && safeEqual(key, config.hostKey)) {
          const target = `${basePath}/console`;
          res.writeHead(302, {
            Location: target,
            'Set-Cookie': hostCookieHeader(getCookieHost()),
            'Cache-Control': 'no-store'
          });
          return res.end();
        }
        return serveHtml(res, 'console.html');
      }

      // ---------- SSE ----------
      if (method === 'GET' && pathname === '/api/events') {
        const view = url.searchParams.get('view') || 'screen';
        let kind = 'public';
        let team = null;
        let sessionToken = null;
        let viewerName = '';

        if (view === 'host') {
          requireHost(req);
          kind = 'host';
        } else if (view === 'captain') {
          const auth = requireCaptain(req);
          kind = 'captain';
          team = auth.session.team;
          sessionToken = auth.token;
        } else if (view === 'operative') {
          const auth = requireOperative(req);
          kind = 'operative';
          team = auth.session.team;
          sessionToken = auth.token;
          viewerName = auth.session.displayName || '';
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        res.write('retry: 3000\n: connected\n\n');
        const id = service.addSseClient({ res, kind, team, sessionToken, viewerName, ip });
        if (!id) return;
        const onClose = () => service.removeSseClient(id);
        req.on('close', onClose);
        res.on('close', onClose);
        return;
      }

      // ---------- 公共接口 ----------
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          app: 'codenames-cn-lan',
          rev: service.game.rev,
          round: service.game.round,
          phase: service.game.phase,
          uptimeSec: Math.floor((Date.now() - service.startedAt) / 1000),
          serverTime: Date.now()
        });
      }

      if (method === 'GET' && pathname === '/api/public/links') {
        return sendJson(res, 200, { ok: true, ...buildLinks(req) });
      }

      // ---------- 队长接口 ----------
      if (pathname.startsWith('/api/captain/')) {
        if (method === 'POST' && pathname === '/api/captain/login') {
          const body = await readJsonBody(req);
          const session = service.loginCaptain(body.team, body.password, ip);
          return sendJson(
            res,
            200,
            { ok: true, team: session.team, state: service.serializeFor('captain', session.team) },
            { 'Set-Cookie': capCookieHeader(session.token) }
          );
        }

        if (method === 'POST' && pathname === '/api/captain/logout') {
          const { token } = getCaptainSession(req);
          service.logoutCaptain(token);
          return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookieHeader('cn_cap') });
        }

        if (method === 'GET' && pathname === '/api/captain/state') {
          const { session } = requireCaptain(req);
          return sendJson(res, 200, { ok: true, state: service.serializeFor('captain', session.team) });
        }

        if (method === 'POST' && pathname === '/api/captain/validateClue') {
          requireCaptain(req);
          const body = await readJsonBody(req);
          return sendJson(res, 200, { ok: true, check: service.validateClue(body) });
        }

        if (method === 'POST' && pathname.startsWith('/api/captain/')) {
          const typeMap = {
            '/api/captain/clue': 'clue',
            '/api/captain/reveal': 'reveal',
            '/api/captain/tag': 'tag',
            '/api/captain/endTurn': 'endTurn',
            '/api/captain/help': 'help'
          };
          const actionType = typeMap[pathname];
          if (actionType) {
            const { session } = requireCaptain(req);
            const body = await readJsonBody(req);
            const result = service.captainAction(session, actionType, body);
            return sendJson(res, 200, {
              ok: true,
              ...result,
              state: service.serializeFor('captain', session.team)
            });
          }
        }
      }

      // ---------- 普通队员接口（只读公开牌面 + 上报猜词） ----------
      if (pathname.startsWith('/api/operative/')) {
        if (method === 'POST' && pathname === '/api/operative/join') {
          const body = await readJsonBody(req);
          const session = service.joinOperative(body.team, body.displayName, ip);
          return sendJson(res, 200, {
            ok: true,
            team: session.team,
            state: service.serializeFor('operative', session.team, session.displayName)
          }, { 'Set-Cookie': opCookieHeader(session.token) });
        }
        if (method === 'POST' && pathname === '/api/operative/logout') {
          const { token } = getOperativeSession(req);
          service.logoutCaptain(token);
          return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookieHeader('cn_op') });
        }
        if (method === 'GET' && pathname === '/api/operative/state') {
          const { session } = requireOperative(req);
          return sendJson(res, 200, { ok: true, state: service.serializeFor('operative', session.team, session.displayName) });
        }
        if (method === 'POST' && pathname === '/api/operative/guess') {
          const { session } = requireOperative(req);
          const body = await readJsonBody(req);
          const result = service.operativeAction(session, 'guess', body);
          return sendJson(res, 200, {
            ok: true,
            ...result,
            state: service.serializeFor('operative', session.team, session.displayName)
          });
        }
      }

      // ---------- 控制台接口 ----------
      if (pathname.startsWith('/api/host/')) {
        if (method === 'POST' && pathname === '/api/host/login') {
          const body = await readJsonBody(req);
          const hostIpKey = `host:${ip}`;
          service.checkLoginRateLimit(hostIpKey);
          if (!safeEqual(body.password || '', config.hostPassword)) {
            service.recordLoginAttempt(hostIpKey);
            throw new GameError('控制台密码不正确（可在启动窗口或 config.json 中查看）', 401, 'BAD_PASSWORD');
          }
          service.clearLoginAttempts(hostIpKey);
          return sendJson(
            res,
            200,
            { ok: true, state: service.serializeFor('host'), passwords: { red: config.redPassword, blue: config.bluePassword, green: config.greenPassword } },
            { 'Set-Cookie': hostCookieHeader(getCookieHost()) }
          );
        }

        if (method === 'POST' && pathname === '/api/host/logout') {
          return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookieHeader('cn_host') });
        }

        requireHost(req);

        if (method === 'GET' && pathname === '/api/host/bootstrap') {
          return sendJson(res, 200, {
            ok: true,
            state: service.serializeFor('host'),
            packs: wordBank.listMeta(),
            packErrors: wordBank.errors,
            customWords: wordBank.getPackWords('custom'),
            passwords: {
              red: config.redPassword,
              blue: config.bluePassword,
              green: config.greenPassword,
              host: config.hostPassword
            },
            links: buildLinks(req),
            consoleKeyUrl: `http://127.0.0.1:${boundPort}${basePath}/console?key=${config.hostKey}`,
            configSummary: {
              port: boundPort,
              configuredPort: config.port,
              host: config.host,
              basePath,
              persistState: service.persistEnabled,
              nodeVersion: process.version
            }
          });
        }

        if (method === 'GET' && pathname === '/api/host/links') {
          return sendJson(res, 200, {
            ok: true,
            links: buildLinks(req),
            consoleKeyUrl: `http://127.0.0.1:${boundPort}${basePath}/console?key=${config.hostKey}`
          });
        }

        if (method === 'GET' && pathname === '/api/host/backup') {
          const backup = service.getExportBackup();
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          return sendJson(res, 200, backup, {
            'Content-Disposition': `attachment; filename="codenames-backup-${stamp}.json"`
          });
        }

        if (method === 'POST' && pathname === '/api/host/action') {
          const body = await readJsonBody(req, 2 * 1024 * 1024);
          if (body.type === 'restoreBackup' || typeof body.type !== 'string') {
            throw new GameError('请提供有效的 action type（恢复存档请走 /api/host/restore）');
          }
          const result = service.hostAction(body.type, body);
          const extra = {};
          if (result.newHostCookie) extra['Set-Cookie'] = hostCookieHeader(result.newHostCookie);
          const response = {
            ok: true,
            ...result,
            state: service.serializeFor('host')
          };
          if (body.type === 'reloadPacks' || body.type === 'saveCustomPack') {
            response.packs = wordBank.listMeta();
            response.customWords = wordBank.getPackWords('custom');
          }
          if (body.type === 'changePassword' || body.type === 'regenerateHostKey') {
            response.passwords = { red: config.redPassword, blue: config.bluePassword, green: config.greenPassword, host: config.hostPassword };
            response.links = buildLinks(req);
            response.consoleKeyUrl = `http://127.0.0.1:${boundPort}${basePath}/console?key=${config.hostKey}`;
          }
          return sendJson(res, 200, response, extra);
        }

        if (method === 'POST' && pathname === '/api/host/restore') {
          const body = await readJsonBody(req, 5 * 1024 * 1024);
          const backupObj = body.backup || body;
          const result = service.hostAction('restoreBackup', { backup: backupObj });
          return sendJson(res, 200, { ok: true, ...result, state: service.serializeFor('host') });
        }
      }

      // ---------- 静态资源 ----------
      if (method === 'GET' || method === 'HEAD') {
        if (pathname === '/favicon.ico') {
          res.writeHead(204);
          return res.end();
        }
        return serveStatic(req, res, pathname);
      }

      return sendJson(res, 404, { ok: false, error: `未找到接口 ${method} ${pathname}` });
    } catch (err) {
      if (err instanceof GameError) {
        return sendJson(res, err.status || 400, {
          ok: false,
          code: err.code || 'ERROR',
          error: err.message,
          details: err.details
        });
      }
      console.error('[服务器] 未处理异常：', err);
      return sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR', error: '服务器内部错误，请查看电脑端日志' });
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      console.error('[路由] Promise 异常：', err);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: '服务器内部错误' });
      else res.end();
    });
  });

  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  function start(preferredPort = Number(config.port) || 8080, host = config.host || '0.0.0.0') {
    return new Promise((resolve, reject) => {
      let attempt = 0;
      const strictPort = process.env.PORT !== undefined && options.strictPort !== false;

      const tryListen = p => {
        const onError = err => {
          server.off('listening', onListening);
          if (err.code === 'EADDRINUSE' && !strictPort && p > 0 && attempt < 20) {
            attempt += 1;
            console.warn(`[端口] ${p} 被占用，自动尝试 ${p + 1} ...`);
            tryListen(p + 1);
          } else {
            reject(err);
          }
        };
        const onListening = () => {
          server.off('error', onError);
          boundPort = server.address().port;
          resolve({ server, service, config, port: boundPort, basePath });
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(p, host);
      };

      tryListen(preferredPort);
    });
  }

  function stop() {
    return new Promise(resolve => {
      service.close();
      if (!server.listening) return resolve();
      server.close(() => resolve());
      for (const c of service.sseClients.values()) {
        try { c.res.destroy(); } catch { /* ignore */ }
      }
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      setTimeout(resolve, 800).unref();
    });
  }

  return { server, service, config, wordBank, start, stop, get port() { return boundPort; } };
}

function openInBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    }
  } catch (err) {
    console.warn(`自动打开浏览器失败，请手动访问：${url}（${err.message}）`);
  }
}

async function main() {
  const app = createApp();
  const { port } = await app.start();
  const cfg = app.config;
  const base = cfg.basePath || '';
  const lanList = getLanIPv4Addresses();
  const lanBase = lanList.length ? `http://${lanList[0].address}:${port}${base}` : `http://127.0.0.1:${port}${base}`;
  const consoleUrlWithKey = `http://127.0.0.1:${port}${base}/console?key=${cfg.hostKey}`;

  const line = '='.repeat(68);
  console.log(`\n${line}`);
  console.log('  行动代号 Codenames · 中文局域网版 已启动');
  console.log(line);
  console.log(`  【电脑控制台（一键免密打开）】\n    ${consoleUrlWithKey}`);
  console.log(`  【投影仪大屏地址（拖到扩展屏后 F11 全屏）】`);
  console.log(`    本机：http://127.0.0.1:${port}${base}/screen`);
  for (const u of lanList) console.log(`    局域网：http://${u.address}:${port}${base}/screen   (${u.name})`);
  console.log(`  【手机队长入口（4 位数字 PIN）】\n    ${lanBase}/captain`);
  console.log(`  【普通队员入口（选队伍 + 行动代号，无需 PIN）】\n    ${lanBase}/operative`);
  for (const u of lanList.slice(1)) console.log(`    备用网卡：http://${u.address}:${port}${base}/captain`);
  console.log('  ----------------------------------------------------------------');
  console.log(`  红队 PIN：${cfg.redPassword}   蓝队 PIN：${cfg.bluePassword}   绿队 PIN：${cfg.greenPassword}（三队模式）`);
  console.log(`  控制台密码：${cfg.hostPassword}   （也可在控制台内查看与修改）`);
  console.log(`  健康检查    ：${lanBase}/api/health`);
  console.log(`  提示：Windows 防火墙首次弹窗请勾选“专用网络”允许访问。`);
  console.log(`${line}\n`);

  if (cfg.openBrowser) {
    setTimeout(() => openInBrowser(consoleUrlWithKey), 400);
  }

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[退出] 正在保存对局与登录状态...');
    app.stop().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch(err => {
    console.error('启动失败：', err);
    process.exit(1);
  });
}

module.exports = { createApp };
