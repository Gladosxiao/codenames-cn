'use strict';

const fs = require('fs');
const path = require('path');
const { GameError, writeJsonAtomic, createRng } = require('./util');

const MIX_WEIGHTS = {
  off: 0,
  few: 0.5,
  some: 1,
  add: 2,
  many: 4
};

const MIX_LABELS = {
  off: '关闭',
  few: '点缀（少）',
  some: '少量',
  add: '标准混入',
  many: '大量（主词库）'
};

const CATEGORY_ORDER = ['core', 'life', 'pop', 'culture', 'custom', 'adult'];

function normalizePackWords(rawWords) {
  if (!Array.isArray(rawWords)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of rawWords) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const w = String(raw).trim().replace(/\s+/g, '').replace(/[\u0000-\u001F\u007F]/g, '');
    if (!w || w.length > 16) continue;
    const key = w.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(w);
  }
  return out;
}

class WordBank {
  constructor(dir) {
    this.dir = dir;
    this.packs = new Map();
    this.errors = [];
    this.reload();
  }

  reload() {
    const loaded = [];
    const errors = [];
    let files = [];
    try {
      files = fs.readdirSync(this.dir).filter(f => f.endsWith('.json')).sort();
    } catch (err) {
      throw new GameError(`无法读取词包目录 ${this.dir}: ${err.message}`, 500, 'PACK_DIR_ERROR');
    }

    for (const file of files) {
      const full = path.join(this.dir, file);
      try {
        const rawText = fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(rawText);
        let meta;
        if (Array.isArray(parsed)) {
          meta = { words: parsed };
        } else if (parsed && typeof parsed === 'object') {
          meta = parsed;
        } else {
          throw new Error('JSON 内容必须是对象或字符串数组');
        }
        const fallbackId = file.replace(/\.json$/i, '');
        const id = String(meta.id || fallbackId).trim();
        if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
          throw new Error(`词包 id 不合法：${id}（仅限字母、数字、-、_）`);
        }
        const words = normalizePackWords(meta.words);
        loaded.push({
          id,
          file,
          name: String(meta.name || id).trim() || id,
          badge: String(meta.badge || '词包').trim(),
          category: String(meta.category || 'custom').trim(),
          adult: Boolean(meta.adult),
          defaultMix: MIX_WEIGHTS[meta.defaultMix] !== undefined ? meta.defaultMix : 'off',
          description: String(meta.description || '').trim(),
          words
        });
      } catch (err) {
        errors.push({ file, message: err.message });
      }
    }

    loaded.sort((a, b) => {
      if (a.id === 'official-zh') return -1;
      if (b.id === 'official-zh') return 1;
      if (a.id === 'custom') return 1;
      if (b.id === 'custom') return -1;
      const ai = CATEGORY_ORDER.indexOf(a.category);
      const bi = CATEGORY_ORDER.indexOf(b.category);
      const an = ai < 0 ? 99 : ai;
      const bn = bi < 0 ? 99 : bi;
      if (an !== bn) return an - bn;
      return a.name.localeCompare(b.name, 'zh-CN');
    });

    const map = new Map();
    for (const p of loaded) {
      if (map.has(p.id)) {
        errors.push({ file: p.file, message: `词包 id 重复：${p.id}，后者被忽略` });
        continue;
      }
      map.set(p.id, p);
    }
    this.packs = map;
    this.errors = errors;
    return this.listMeta();
  }

  get(id) {
    return this.packs.get(id);
  }

  defaultPackMix() {
    const mix = {};
    for (const p of this.packs.values()) mix[p.id] = p.defaultMix || 'off';
    if (this.packs.has('official-zh')) {
      mix['official-zh'] = 'add';
    } else if (this.packs.has('classic-plus')) {
      // 未拉取官方词包时，默认使用原创「经典增补」词库即可直接开局
      mix['classic-plus'] = 'add';
    }
    return mix;
  }

  presetMix(name) {
    const all = {};
    for (const id of this.packs.keys()) all[id] = 'off';
    const nonAdult = [...this.packs.values()].filter(p => !p.adult && p.id !== 'custom').map(p => p.id);
    switch (name) {
      case 'official':
        if (this.packs.has('official-zh')) all['official-zh'] = 'add';
        else if (this.packs.has('classic-plus')) all['classic-plus'] = 'add';
        break;
      case 'mix':
        for (const id of nonAdult) all[id] = 'add';
        if (this.packs.has('official-zh')) all['official-zh'] = 'many';
        break;
      case 'life':
        for (const id of ['official-zh', 'classic-plus', 'food-life', 'internet-tech', 'sports']) {
          if (all[id] !== undefined) all[id] = id === 'official-zh' ? 'many' : 'add';
        }
        break;
      case 'culture':
        for (const id of ['official-zh', 'classic-plus', 'history-culture', 'world-geo', 'nature-science', 'music-art']) {
          if (all[id] !== undefined) all[id] = id === 'official-zh' ? 'many' : 'add';
        }
        break;
      case 'pop':
        for (const id of ['official-zh', 'pop-movie', 'gaming-anime', 'internet-tech', 'music-art']) {
          if (all[id] !== undefined) all[id] = id === 'official-zh' ? 'some' : 'add';
        }
        break;
      case 'adult':
        if (all['party-18'] !== undefined) all['party-18'] = 'many';
        if (all['official-zh'] !== undefined) all['official-zh'] = 'some';
        if (all['food-life'] !== undefined) all['food-life'] = 'few';
        if (all['internet-tech'] !== undefined) all['internet-tech'] = 'few';
        break;
      case 'custom':
        if (all['custom'] !== undefined) all['custom'] = 'add';
        break;
      default:
        return this.defaultPackMix();
    }
    return all;
  }

  listMeta() {
    return [...this.packs.values()].map(p => ({
      id: p.id,
      file: p.file,
      name: p.name,
      badge: p.badge,
      category: p.category,
      adult: p.adult,
      defaultMix: p.defaultMix,
      description: p.description,
      count: p.words.length
    }));
  }

  getPackWords(id) {
    const p = this.packs.get(id);
    return p ? p.words.slice() : [];
  }

  cleanPackMix(input) {
    const base = this.defaultPackMix();
    const out = {};
    for (const id of Object.keys(base)) out[id] = 'off';
    const src = input && typeof input === 'object' ? input : {};
    for (const [id, val] of Object.entries(src)) {
      if (!this.packs.has(id)) continue;
      out[id] = MIX_WEIGHTS[val] !== undefined ? val : 'off';
    }
    return out;
  }

  buildPools(packMix, bannedWords = []) {
    const banned = new Set(normalizePackWords(bannedWords).map(w => w.toLowerCase()));
    const cleanMix = this.cleanPackMix(packMix);
    const pools = [];
    for (const p of this.packs.values()) {
      const mix = cleanMix[p.id] || 'off';
      if (mix === 'off' || MIX_WEIGHTS[mix] <= 0) continue;
      const words = p.words.filter(w => !banned.has(w.toLowerCase()));
      if (words.length === 0) continue;
      pools.push({
        id: p.id,
        name: p.name,
        adult: p.adult,
        mix,
        weight: MIX_WEIGHTS[mix],
        words
      });
    }
    return pools;
  }

  previewPool(packMix, bannedWords = []) {
    const pools = this.buildPools(packMix, bannedWords);
    const all = new Set();
    const adultIncluded = pools.some(p => p.adult);
    for (const pool of pools) for (const w of pool.words) all.add(w.toLowerCase());
    return {
      uniqueCount: all.size,
      activePacks: pools.length,
      adultIncluded,
      enough: all.size >= 25,
      perPack: pools.map(p => ({ id: p.id, name: p.name, mix: p.mix, count: p.words.length }))
    };
  }

  selectWords(packMix, bannedWords = [], seed = undefined, count = 25) {
    const pools = this.buildPools(packMix, bannedWords);
    const preview = this.previewPool(packMix, bannedWords);
    if (pools.length === 0 || preview.uniqueCount < count) {
      throw new GameError(
        `当前可用不重复词只有 ${preview.uniqueCount} 个，不足 ${count} 个。请勾选更多词包、减少禁用词，或添加自定义词。`,
        400,
        'INSUFFICIENT_WORDS',
        { preview }
      );
    }

    const rng = createRng(seed || require('./util').randomHex(6));
    const totalWeight = pools.reduce((s, p) => s + p.weight, 0);
    const quotas = pools.map(p => {
      const exact = (count * p.weight) / totalWeight;
      return { pool: p, exact, floor: Math.floor(exact), frac: exact - Math.floor(exact), quota: 0 };
    });
    let assigned = quotas.reduce((s, q) => s + q.floor, 0);
    for (const q of quotas) q.quota = q.floor;
    const byRemainder = quotas.slice().sort((a, b) => b.frac - a.frac || b.pool.weight - a.pool.weight);
    let i = 0;
    while (assigned < count && byRemainder.length > 0) {
      byRemainder[i % byRemainder.length].quota += 1;
      assigned += 1;
      i += 1;
    }

    const picked = [];
    const pickedKeys = new Set();
    const leftovers = [];

    for (const q of quotas) {
      const shuffled = rng.shuffle(q.pool.words);
      let taken = 0;
      for (const w of shuffled) {
        const key = w.toLowerCase();
        if (taken < q.quota && !pickedKeys.has(key)) {
          pickedKeys.add(key);
          picked.push(w);
          taken += 1;
        } else {
          leftovers.push(w);
        }
      }
      q.picked = taken;
    }

    const extraPool = rng.shuffle(leftovers);
    for (const w of extraPool) {
      if (picked.length >= count) break;
      const key = w.toLowerCase();
      if (pickedKeys.has(key)) continue;
      pickedKeys.add(key);
      picked.push(w);
    }

    if (picked.length < count) {
      const remainingAll = [];
      for (const p of pools) for (const w of p.words) remainingAll.push(w);
      for (const w of rng.shuffle(remainingAll)) {
        if (picked.length >= count) break;
        const key = w.toLowerCase();
        if (pickedKeys.has(key)) continue;
        pickedKeys.add(key);
        picked.push(w);
      }
    }

    if (picked.length < count) {
      throw new GameError('词池去重后不足 25 词，请调整词包选择。', 400, 'INSUFFICIENT_WORDS');
    }

    return {
      words: rng.shuffle(picked.slice(0, count)),
      seed: rng.seed,
      packStats: quotas.map(q => ({
        id: q.pool.id,
        name: q.pool.name,
        mix: q.pool.mix,
        target: q.quota,
        picked: q.picked || 0
      }))
    };
  }

  saveCustomWords(words) {
    if (!Array.isArray(words)) throw new GameError('自定义词必须是数组');
    const cleaned = normalizePackWords(words);
    const existing = this.get('custom') || {
      id: 'custom',
      name: '自定义词包',
      badge: '自定义',
      category: 'custom',
      adult: false,
      defaultMix: 'off',
      description: '在电脑控制台「词包与开局」中编辑并保存，支持公司黑话、朋友外号、内部梗。',
      words: []
    };
    const file = path.join(this.dir, 'custom.json');
    writeJsonAtomic(file, {
      id: 'custom',
      name: existing.name || '自定义词包',
      badge: '自定义',
      category: 'custom',
      adult: Boolean(existing.adult),
      defaultMix: existing.defaultMix || 'off',
      description: existing.description || '',
      words: cleaned
    });
    this.reload();
    return { count: cleaned.length, words: cleaned };
  }
}

module.exports = { WordBank, MIX_WEIGHTS, MIX_LABELS, normalizePackWords };
