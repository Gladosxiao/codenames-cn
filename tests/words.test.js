'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WordBank, normalizePackWords } = require('../src/words');

function makeBank(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-words-'));
  fs.cpSync(path.join(__dirname, '..', 'data', 'words'), dir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, bank: new WordBank(dir) };
}

test('内置词包全部加载成功；若存在官方词包则恰好 400 词', t => {
  const { bank } = makeBank(t);
  const meta = bank.listMeta();
  assert.ok(meta.length >= 12, `期望至少 12 个内置词包，实际 ${meta.length}`);
  assert.equal(bank.errors.length, 0);
  if (bank.get('official-zh')) assert.equal(bank.get('official-zh').words.length, 400);
  assert.ok(bank.previewPool(bank.defaultPackMix(), []).enough, '默认词库配比词量足够');
  for (const p of meta) {
    const words = bank.get(p.id).words;
    assert.equal(new Set(words).size, words.length, `${p.id} 内部无重复词`);
    for (const w of words) assert.ok(w.length >= 1 && w.length <= 16);
  }
});

test('所有预设方案都能抽出至少 25 个不重复词', t => {
  const { bank } = makeBank(t);
  for (const name of ['official', 'mix', 'life', 'culture', 'pop', 'adult', 'default']) {
    const mix = bank.presetMix(name);
    const preview = bank.previewPool(mix, []);
    assert.ok(preview.enough, `预设 ${name} 词池不足：${preview.uniqueCount}`);
    const sel = bank.selectWords(mix, [], 'preset-seed-' + name);
    assert.equal(sel.words.length, 25);
    assert.equal(new Set(sel.words.map(w => w.toLowerCase())).size, 25);
  }
  assert.equal(bank.previewPool(bank.presetMix('official'), []).adultIncluded, false);
  assert.equal(bank.previewPool(bank.presetMix('adult'), []).adultIncluded, true);
});

test('跨词包高度重叠时依然抽出不重复 25 词；禁用词与不足词池处理', t => {
  const { dir, bank } = makeBank(t);
  const baseWords = (bank.get('official-zh') || bank.get('classic-plus')).words;
  // 手动放一个与基础词包高度重叠的自定义 JSON 文件模拟外部扩展包
  fs.writeFileSync(path.join(dir, 'overlap-test.json'), JSON.stringify({
    name: '高度重叠测试',
    words: [...baseWords.slice(0, 100), '独有甲', '独有乙']
  }));
  bank.reload();
  const mix = bank.defaultPackMix();
  mix['overlap-test'] = 'many';
  const sel = bank.selectWords(mix, [], 'overlap-seed');
  assert.equal(new Set(sel.words).size, 25);

  const banned = sel.words.slice(0, 10);
  const sel2 = bank.selectWords(mix, banned, 'overlap-seed-2');
  for (const w of banned) assert.ok(!sel2.words.includes(w), `禁用词 ${w} 不应出现`);

  // 只开一个 5 词小词包 → 抛 INSUFFICIENT_WORDS
  fs.writeFileSync(path.join(dir, 'tiny.json'), JSON.stringify({ id: 'tiny', name: '小词包', words: ['一', '二', '三', '四', '五'] }));
  bank.reload();
  const tinyMix = {};
  tinyMix.tiny = 'add';
  assert.throws(() => bank.selectWords(tinyMix, [], 'x'), err => err.code === 'INSUFFICIENT_WORDS');
  assert.equal(bank.previewPool(tinyMix, []).enough, false);
});

test('保存自定义词包持久化到 custom.json 并在重载后保留；兼容数组型 JSON 与 BOM', t => {
  const { dir, bank } = makeBank(t);
  bank.saveCustomWords(['甲方爸爸', ' 上线  ', '甲方爸爸', '临时抱佛脚']);
  const bank2 = new WordBank(dir);
  assert.deepEqual(bank2.get('custom').words, ['甲方爸爸', '上线', '临时抱佛脚']);

  fs.writeFileSync(path.join(dir, 'raw-arr.json'), '﻿["太阳花","月亮船","星星灯"]', 'utf8');
  fs.writeFileSync(path.join(dir, 'broken.json'), '{not valid json', 'utf8');
  bank2.reload();
  assert.deepEqual(bank2.get('raw-arr').words, ['太阳花', '月亮船', '星星灯']);
  assert.equal(bank2.errors.length, 1);
  assert.equal(bank2.errors[0].file, 'broken.json');

  assert.deepEqual(normalizePackWords([' A ', 'a', '', null, 123, '好\n词']), ['A', '123', '好词']);
});

test('官方词包拉取工具的正则定位器不误命中 id 映射项', () => {
  const { findZhChunkRelPath, parseWordsFromChunk } = require('../tools/fetch-official-pack');
  const syntheticLoader = `12345,e=>{e.i(26618)}, "./words/zh.json":{id:()=>69203,module:()=>e.A(69203)}, 999,e=>{e.v(s=>Promise.all(["static/chunks/999.js"]))}, 69203,e=>{e.v(s=>Promise.all(["static/chunks/real-zh.js"]))}`;
  assert.equal(findZhChunkRelPath(syntheticLoader), 'static/chunks/real-zh.js');
  const manyWords = Array.from({ length: 105 }, (_, i) => `词${i}`);
  const syntheticZh = `(globalThis.TURBOPACK||[]).push([null,32152,(o,t,e)=>{t.exports={行动代号:${JSON.stringify(manyWords)}}}]);`;
  assert.deepEqual(parseWordsFromChunk(syntheticZh), manyWords);
  // 词数不足 100 视为下载截断/异常，抛错
  const shortZh = `t.exports={行动代号:["百慕大","柏林","薄荷"]}`;
  assert.throws(() => parseWordsFromChunk(shortZh), /词数异常/);
});

test('相同种子抽出完全相同的词序，不同种子结果不同', t => {
  const { bank } = makeBank(t);
  const mix = bank.presetMix('mix');
  const a = bank.selectWords(mix, [], 'hello-seed');
  const b = bank.selectWords(mix, [], 'hello-seed');
  const c = bank.selectWords(mix, [], 'other-seed');
  assert.deepEqual(a.words, b.words);
  assert.notDeepEqual(a.words, c.words);
  assert.ok(a.packStats.every(s => s.picked <= s.target || s.target === 0));
});
