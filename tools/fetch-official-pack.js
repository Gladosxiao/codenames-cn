'use strict';

/**
 * 从 codenames.game 公开的网页资源中定位并提取官方中文词包「行动代号」（400 词）。
 *
 * 版权与使用说明：
 * - 该词包版权归 Czech Games Edition (CGE) 所有，本项目不随开源仓库分发这份数据。
 * - 本脚本仅供用户在本地个人游玩时按需获取，生成的 data/words/official-zh.json 已被 .gitignore 忽略。
 * - 不写死构建哈希：从首页 script 出发，对懒加载 static/chunks/*.js 做有界 BFS（每个 URL 只抓一次，
 *   并发上限 6 避免 CDN 限流，失败自动重试一次），自动找到 `./words/zh.json` 对应的 JSON chunk。
 *
 * 用法：
 *   node tools/fetch-official-pack.js                     写入 data/words/official-zh.json
 *   node tools/fetch-official-pack.js --out /tmp/a.json   写到指定路径（测试用）
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

async function curlGet(url, timeoutSec = 45) {
  const { stdout } = await execFileAsync(
    'curl',
    ['-sL', '--fail', '--retry', '1', '--retry-delay', '1', '--connect-timeout', '15', '--max-time', String(timeoutSec), url],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true }
  );
  return stdout;
}

function extractAbsoluteScripts(html) {
  const set = new Set();
  const re = /https:\/\/cdn2\.codenames\.game\/[^\s"'<>]+\.js/g;
  let m;
  while ((m = re.exec(html))) set.add(m[0]);
  return [...set];
}

function extractRelativeChunkRefs(jsText) {
  const set = new Set();
  const re = /["'](static\/chunks\/[^"']+\.js)["']/g;
  let m;
  while ((m = re.exec(jsText))) set.add(m[1]);
  return [...set];
}

function findZhChunkRelPath(jsText) {
  if (!jsText || !jsText.includes('./words/zh.json')) return null;
  const idMatch = jsText.match(/["']?\.\/words\/zh\.json["']?:\{id:\(\)=>(\d+)/);
  if (!idMatch) return null;
  const moduleId = idMatch[1];
  // 匹配形如 `69203,e=>{e.v(s=>Promise.all(["static/chunks/xxx.js"]` 的模块加载器定义，
  // 避免误命中前面的 `id:()=>69203,module:` 映射项。
  const re = new RegExp('(?:^|[,{])\\s*' + moduleId + ',[A-Za-z_$][\\w$]*=>\\{[^}]{0,300}?(static/chunks/[^"\'\\s]+\\.js)');
  const m = jsText.match(re);
  return m ? m[1] : null;
}

function parseWordsFromChunk(jsText) {
  const m = String(jsText || '').match(/行动代号\s*:\s*(\[[^\]]*\])/);
  if (!m) throw new Error('在中文词包 chunk 中未找到「行动代号」数组');
  const words = JSON.parse(m[1]);
  if (!Array.isArray(words) || words.length < 100) {
    throw new Error(`提取到的词数异常：${words ? words.length : 'null'}`);
  }
  return [...new Set(words.map(w => String(w).trim()).filter(Boolean))];
}

async function findZhChunk() {
  console.log('[1/3] 获取 codenames.game 首页并定位懒加载中文词包 chunk…');
  const html = await curlGet('https://codenames.game/', 45);
  const scripts = extractAbsoluteScripts(html);
  if (!scripts.length) throw new Error('首页未找到 cdn2.codenames.game 脚本地址');

  const scriptUrl = scripts.find(u => u.includes('/_next/')) || scripts[0];
  const nextBase = scriptUrl.slice(0, scriptUrl.indexOf('/_next/') + '/_next/'.length);
  console.log(`      静态资源根：${nextBase}`);

  const cache = new Map();
  let failedCount = 0;
  async function fetchCached(url) {
    if (cache.has(url)) return cache.get(url);
    try {
      const t = await curlGet(url, 45);
      cache.set(url, t);
      return t;
    } catch (err) {
      failedCount += 1;
      return null;
    }
  }

  async function pool(urls, limit = 6) {
    const results = new Array(urls.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(limit, urls.length) }, async () => {
      while (i < urls.length) {
        const idx = i++;
        results[idx] = await fetchCached(urls[idx]);
      }
    }));
    return results;
  }

  let frontier = scripts.slice();
  const seen = new Set(frontier);
  let rounds = 0;

  while (frontier.length && rounds < 5 && cache.size < 200) {
    rounds += 1;
    const batch = frontier.slice(0, Math.max(0, 200 - cache.size + failedCount));
    const texts = await pool(batch, 6);
    const next = new Set();
    let found = null;

    for (const t of texts) {
      if (!t) continue;
      if (t.includes('./words/zh.json')) {
        const rel = findZhChunkRelPath(t);
        if (rel) { found = rel; break; }
      }
      for (const ref of extractRelativeChunkRefs(t)) {
        const u = nextBase + ref;
        if (!seen.has(u)) { seen.add(u); next.add(u); }
      }
    }

    if (found) {
      console.log(`      已定位中文词包 JSON chunk：${found}（累计检查 ${cache.size} 个脚本）`);
      return { nextBase, rel: found };
    }
    frontier = [...next];
  }

  throw new Error(`未能在有界深度内定位 ./words/zh.json（共尝试 ${cache.size + failedCount} 个资源、${failedCount} 个超时/失败；原站 CDN 可能较慢，请稍后重试）`);
}

async function main() {
  const outIdx = process.argv.indexOf('--out');
  const outFile = outIdx >= 0 && process.argv[outIdx + 1]
    ? path.resolve(process.argv[outIdx + 1])
    : path.join(__dirname, '..', 'data', 'words', 'official-zh.json');

  const { nextBase, rel } = await findZhChunk();
  const zhUrl = `${nextBase}${rel}`;
  console.log(`[2/3] 下载并解析词库：${zhUrl}`);
  const zhJs = await curlGet(zhUrl, 60);
  const words = parseWordsFromChunk(zhJs);
  console.log(`      成功解析 ${words.length} 个不重复中文词`);

  const doc = {
    id: 'official-zh',
    name: '官方中文·行动代号',
    badge: '官方词库',
    category: 'core',
    adult: false,
    defaultMix: 'add',
    description: '来自 codenames.game 官方中文词包（行动代号），共 400 词。版权归 CGE 所有，仅本地个人游玩使用。',
    words
  };
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log(`[3/3] 已写入：${outFile}`);
  console.log('      如果服务器正在运行，请在控制台「词包与开局」点击「重载词包目录」即可加载。');
}

if (require.main === module) {
  main().catch(err => {
    console.error('拉取官方词包失败：', err.message);
    process.exit(1);
  });
}

module.exports = { findZhChunkRelPath, parseWordsFromChunk, extractRelativeChunkRefs };
