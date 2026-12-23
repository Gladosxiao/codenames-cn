'use strict';

// 跨 Node 版本的轻量测试运行器：
// Node 18.14 自带的 `node --test` 父进程 TAP 解析器在处理中文测试名时会触发 ERR_TAP_LEXER_ERROR，
// 因此这里直接以子进程方式运行每个 tests/*.test.js，收集 TAP 汇总统计并设置总退出码。
// 用法：node tools/run-tests.js [可选的测试文件路径...]

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const rootDir = path.join(__dirname, '..');
const args = process.argv.slice(2);
const files = args.length
  ? args.map(f => path.resolve(rootDir, f))
  : fs.readdirSync(path.join(rootDir, 'tests'))
    .filter(f => f.endsWith('.test.js'))
    .sort()
    .map(f => path.join(rootDir, 'tests', f));

let totalPass = 0;
let totalFail = 0;
let failedFiles = 0;
const startAll = Date.now();

for (const file of files) {
  const name = path.relative(rootDir, file);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [file], {
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const passMatch = out.match(/^# pass (\d+)$/m);
  const failMatch = out.match(/^# fail (\d+)$/m);
  const pass = passMatch ? Number(passMatch[1]) : 0;
  const fail = failMatch ? Number(failMatch[1]) : 1;
  totalPass += pass;
  totalFail += fail;

  const ok = r.status === 0 && !r.error && fail === 0;
  if (!ok) failedFiles += 1;
  const mark = ok ? '✔' : '✘';
  console.log(`${mark} ${name}  (${pass} 通过 / ${fail} 失败, ${((Date.now() - t0) / 1000).toFixed(2)}s)`);

  if (!ok) {
    const notOkLines = out.split('\n').filter(l => /^not ok /m.test(l));
    if (notOkLines.length) console.log('  失败用例:\n    ' + notOkLines.join('\n    '));
    console.log(out.slice(-12000));
  }
}

console.log('─'.repeat(56));
console.log(`总计：${totalPass} 通过，${totalFail} 失败，耗时 ${((Date.now() - startAll) / 1000).toFixed(2)}s`);
process.exit(failedFiles > 0 || totalFail > 0 ? 1 : 0);
