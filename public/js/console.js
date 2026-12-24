(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const B = CN.BASE;
  const teamName = id => id === 'red' ? '红队' : id === 'blue' ? '蓝队' : '绿队';
  const badgeFor = id => `badge-${id === 'green' ? 'green' : id}`;
  const nextTeamName = s => {
    const teams = s.teams || ['red', 'blue'];
    const eliminated = new Set(s.eliminatedTeams || []);
    for (let offset = 1; offset <= teams.length; offset += 1) {
      const id = teams[(teams.indexOf(s.turn) + offset) % teams.length];
      if (!eliminated.has(id)) return teamName(id);
    }
    return teamName(s.turn);
  };

  let state = null;
  let lastRev = -1;
  let clockOffset = 0;
  let lastSignalSeq = 0;
  let prevRevealed = new Set();
  let firstState = true;
  let packs = [];
  let packMixDraft = {};
  let customWords = [];
  let passwords = { red: '', blue: '', green: '', host: '' };
  let links = null;
  let consoleKeyUrl = '';
  let sse = null;
  let activeTab = 'packs';
  let bmode = 'reveal';
  let tagTeam = 'red';
  let showPwRed = false;
  let showPwBlue = false;
  let showPwGreen = false;
  let showPwHost = false;
  let lastProbeAt = 0;
  let lastLinksPublicUrl = null;

  const dirty = { banned: false, custom: false, notice: false, publicUrl: false };

  const SWITCH_SCHEMA = {
    ruleSwitchList: [
      { key: 'allowExtraGuess', label: '允许「数字 + 1」额外猜测', sub: '例：线索数字为 2 时最多可猜 3 个（经典规则）' },
      { key: 'allowZeroClue', label: '允许发布 0 线索', sub: '例如「冰箱 0」表示 0 个词相关但仍可猜 1 个' },
      { key: 'captainSeesAllKey', label: '队长可见完整 25 格密钥', sub: '经典规则：两位队长看同一张密钥卡；关闭则只看他本队底牌' },
      { key: 'allowCaptainReveal', label: '允许队长手机端翻牌', sub: '默认关闭由电脑控制台翻牌；开启后队长手机点牌需二次确认' },
      { key: 'allowOperativeReveal', label: '允许普通队员上报并自动翻牌', sub: '队员只见公开牌面；在本队猜测阶段确认上报后，服务端自动揭晓并同步投影' },
      { key: 'allowCaptainTag', label: '允许队长手机打讨论标记', sub: '开启后队长点卡牌会给本队打红/蓝标签，同步到投影，不翻牌' },
      { key: 'autoAwardScore', label: '分出胜负自动累加胜场', sub: '多局比赛自动记分（可在调试页手动加分或清零）' }
    ],
    timerSwitchList: [
      { key: 'autoStartTimerOnClue', label: '发布线索后自动开始倒计时', sub: '队长一发线索，投影倒计时自动开始' },
      { key: 'autoStartTimerOnTurn', label: '切换回合时立即开始倒计时', sub: '开启后队长「想线索」阶段也计时（此时自动计时与线索后计时二选一更清爽）' },
      { key: 'timerAutoEndTurn', label: '倒计时归零自动结束回合', sub: '关闭则归零只响铃提醒，由裁判手动结束回合' }
    ],
    displaySwitchList: [
      { key: 'colorblind', label: '色盲辅助符号（红● 蓝▲ 平民■ 刺客✕）', sub: '在未公开颜色前不会显示任何符号' },
      { key: 'soundEnabled', label: '开启投影仪音效', sub: '翻牌、线索、刺客、胜利、超时都有专属音效' },
      { key: 'showKeyOnScreen', label: '【演示专用】在投影仪公开全部底牌', sub: '仅开局讲规则演示用！正式游戏开启等于泄底，大屏会有红色警告' }
    ]
  };

  const MIX_OPTIONS = [
    ['off', '关闭'],
    ['few', '点缀（少）'],
    ['some', '少量'],
    ['add', '标准混入'],
    ['many', '大量（主词库）']
  ];

  // ---------------- 初始化辅助 ----------------

  function buildSwitchLists() {
    for (const [containerId, items] of Object.entries(SWITCH_SCHEMA)) {
      const box = $(containerId);
      if (!box) continue;
      box.innerHTML = '';
      for (const item of items) {
        const label = document.createElement('label');
        label.className = 'switch-row';
        label.innerHTML = `
          <input type="checkbox" data-setting="${item.key}">
          <span class="switch-track"></span>
          <span class="switch-text">${CN.escapeHtml(item.label)}<span class="switch-sub">${CN.escapeHtml(item.sub)}</span></span>`;
        box.appendChild(label);
      }
    }
  }

  function buildPackList() {
    const box = $('packList');
    box.innerHTML = '';
    if (!packs.length) {
      box.innerHTML = '<div class="muted small">未找到词包文件</div>';
      return;
    }
    for (const p of packs) {
      const wrap = document.createElement('div');
      wrap.className = 'pack-item';
      wrap.dataset.packCard = p.id;
      const badgeCls = p.adult ? 'badge-danger' : p.id === 'official-zh' ? 'badge-blue' : p.id === 'custom' ? 'badge-green' : 'badge-gold';
      wrap.innerHTML = `
        <div class="pack-item-head">
          <div class="row" style="gap:6px;flex-wrap:wrap;min-width:0">
            <span class="pack-name">${CN.escapeHtml(p.name)}</span>
            <span class="badge ${badgeCls}">${CN.escapeHtml(p.badge)}</span>
            <span class="tiny muted mono">${p.count} 词</span>
          </div>
          <select class="select" style="width:126px;padding:4px 6px;font-size:12px" data-pack-id="${CN.escapeHtml(p.id)}">
            ${MIX_OPTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}
          </select>
        </div>
        <div class="pack-desc">${CN.escapeHtml(p.description || '')}</div>`;
      box.appendChild(wrap);
    }
  }

  function selectTab(tab) {
    activeTab = tab;
    document.querySelectorAll('.stab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('[data-pane]').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== tab));
    try { sessionStorage.setItem('cn_console_tab', tab); } catch { /* ignore */ }
    if (tab === 'debug' && state) renderAudit(state);
  }

  function setBoardMode(mode) {
    bmode = mode;
    document.querySelectorAll('[data-bmode]').forEach(b => b.classList.toggle('active', b.dataset.bmode === mode));
    $('tagTeamSeg').style.display = mode === 'tag' ? '' : 'none';
    const hints = {
      reveal: '单击未翻卡直接翻开；误翻点左上角「撤销」',
      tag: '单击卡牌切换所选队伍的讨论标记（不翻牌）',
      editRole: '调试模式：点卡牌底部的身份按钮直接改底牌（三队模式包含绿队）',
      unreveal: '调试模式：单击已翻开的卡牌将其盖回（误判结算可自动恢复进行态）'
    };
    $('boardModeHint').textContent = hints[mode] || '';
    if (state) renderBoard();
  }

  // ---------------- 登录 ----------------

  function showHostLogin(msg) {
    if (sse) { sse.close(); sse = null; }
    // 退出或会话失效时清空内存与 DOM 中的密钥数据
    state = null;
    $('hostBoard').replaceChildren();
    $('hostClueInfo').textContent = '';
    $('hostLoginView').classList.remove('hidden');
    $('hostApp').classList.add('hidden');
    const errBox = $('hostLoginError');
    if (msg) {
      errBox.textContent = msg;
      errBox.classList.remove('hidden');
      const card = $('hostLoginCard');
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
    } else {
      errBox.classList.add('hidden');
    }
    setTimeout(() => $('hostPasswordInput').focus(), 60);
  }

  async function bootstrap() {
    const res = await CN.api('/api/host/bootstrap');
    packs = res.packs || [];
    customWords = res.customWords || [];
    passwords = res.passwords || { red: '', blue: '', green: '', host: '' };
    links = res.links;
    consoleKeyUrl = res.consoleKeyUrl || '';
    lastLinksPublicUrl = res.state.settings.publicUrl || '';

    $('hostLoginView').classList.add('hidden');
    $('hostApp').classList.remove('hidden');

    buildPackList();
    renderStaticLinkPanels();
    syncPasswordBoxes();
    syncTextInputsFromState(res.state, true);

    state = res.state;
    lastRev = res.state.rev;
    lastSignalSeq = res.state.lastSignal ? res.state.lastSignal.seq : 0;
    prevRevealed = new Set(res.state.cards.filter(c => c.revealed).map(c => c.index));
    firstState = false;
    clockOffset = (res.state.serverTime || Date.now()) - Date.now();

    renderAll(state);
    connectHostSse();
  }

  function renderAll(s, justSet) {
    renderHeader(s);
    renderClueStrip(s);
    renderBoard(justSet);
    renderFeed(s);
    renderLiveSettings(s);
    renderPoolAndDiag(s);
    renderPresence(s);
    renderAudit(s);
    syncSettingsControls();
    syncPackSelects();
    syncTextInputsFromState(s, false);
    updateToolbarTimer();
  }

  function connectHostSse() {
    if (sse) sse.close();
    sse = CN.connectSSE('host', {
      onState: s => applyState(s),
      onConnection: status => {
        const b = $('hostConnBadge');
        if (status === 'connected') {
          b.textContent = '实时同步正常';
          b.className = 'badge badge-green';
        } else {
          b.textContent = '重连中…';
          b.className = 'badge badge-gold';
          probeHostAuth();
        }
      }
    });
  }

  function probeHostAuth() {
    const now = Date.now();
    if (now - lastProbeAt < 5000) return;
    lastProbeAt = now;
    setTimeout(async () => {
      try {
        await CN.api('/api/host/links', { timeoutMs: 5000 });
      } catch (err) {
        if (err.status === 401) showHostLogin('控制台登录已失效，请重新输入密码。');
      }
    }, 1800);
  }

  function showHostLoginError(msg) {
    const box = $('hostLoginError');
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  $('hostPwEye').addEventListener('click', () => {
    const i = $('hostPasswordInput');
    i.type = i.type === 'password' ? 'text' : 'password';
  });

  $('hostLoginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('btnHostLogin');
    btn.disabled = true;
    btn.textContent = '验证中…';
    try {
      CN.SoundFX.unlock();
      await CN.api('/api/host/login', { method: 'POST', body: { password: $('hostPasswordInput').value } });
      $('hostPasswordInput').value = '';
      await bootstrap();
    } catch (err) {
      showHostLoginError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '进入控制台';
    }
  });

  // ---------------- 动作请求封装 ----------------

  async function doAction(type, params = {}, opts = {}) {
    try {
      const res = await CN.api('/api/host/action', { method: 'POST', body: { type, ...params } });
      if (res.passwords) {
        passwords = res.passwords;
        syncPasswordBoxes();
      }
      if (res.links) {
        links = res.links;
        renderCapAccess();
      }
      if (res.consoleKeyUrl) {
        consoleKeyUrl = res.consoleKeyUrl;
        $('consoleKeyUrlInput').value = consoleKeyUrl;
      }
      if (res.packs) {
        packs = res.packs;
        buildPackList();
        syncPackSelects();
      }
      if (res.customWords) {
        customWords = res.customWords;
        if (!dirty.custom) $('customWordsInput').value = customWords.join('\n');
      }
      if (res.state) applyState(res.state);
      if (res.warnings && res.warnings.length && !opts.silent) {
        CN.toast(res.warnings[0], 'warn', { duration: 4500 });
      }
      return res;
    } catch (err) {
      if (err.status === 401) {
        showHostLogin('控制台登录已失效，请重新登录。');
        return null;
      }
      if (!opts.silent) CN.toast(err.message, 'err', { duration: 4200 });
      throw err;
    }
  }

  async function doActionQuiet(type, params = {}) {
    try { return await doAction(type, params, { silent: true }); } catch { return null; }
  }

  // ---------------- 状态渲染 ----------------

  function applyState(s) {
    if (!s || s.rev < lastRev) return;
    lastRev = s.rev;
    clockOffset = (s.serverTime || Date.now()) - Date.now();

    const nowRev = new Set(s.cards.filter(c => c.revealed).map(c => c.index));
    const justSet = new Set();
    for (const i of nowRev) if (!prevRevealed.has(i)) justSet.add(i);

    state = s;
    renderAll(s, justSet);

    if (links && (s.settings.publicUrl || '') !== (lastLinksPublicUrl || '')) {
      lastLinksPublicUrl = s.settings.publicUrl || '';
      refreshLinks();
    }

    if (firstState) {
      lastSignalSeq = s.lastSignal ? s.lastSignal.seq : 0;
      firstState = false;
    } else if (s.lastSignal && s.lastSignal.seq > lastSignalSeq) {
      lastSignalSeq = s.lastSignal.seq;
      if (s.lastSignal.kind === 'captainHelp') {
        CN.SoundFX.play('help');
        CN.toast('有队长请求主持人协助（见审计日志）', 'warn', { duration: 5000 });
      }
    }
    prevRevealed = nowRev;
  }

  function renderHeader(s) {
    const teams = s.teams || ['red', 'blue'];
    $('hdrRound').textContent = `第 ${s.round} 局 · 胜 ${teams.map(id => s.score[id] || 0).join(':')}`;
    const ht = $('hdrTurn');
    ht.textContent = s.phase === 'over' ? `${teamName(s.winner)}已获胜` : `${teamName(s.turn)}回合`;
    ht.className = `badge ${badgeFor(s.turn)}`;
    $('hdrStage').textContent = s.phase === 'over' ? '已结算' : s.paused ? '暂停中' : s.turnStage === 'clue' ? '等待线索' : '队员猜测中';

    const p = (s.meta && s.meta.captainPresence) || null;
    for (const id of teams) {
      const presence = p ? p[id] : null;
      const online = presence ? presence.online : Boolean(s.captainOnline[id]);
      const devices = presence ? presence.devices : 0;
      const capId = `hdr${id[0].toUpperCase()}${id.slice(1)}Cap`;
      $(capId).classList.remove('hidden');
      $(capId).innerHTML = `<span class="dot ${online ? 'dot-green' : 'dot-gray'}"></span>${teamName(id)}队长${online ? (devices ? `在线(${devices}台)` : '在线') : '离线'}`;
    }
    $('hdrGreenCap').classList.toggle('hidden', !teams.includes('green'));
    document.querySelectorAll('.triad-only').forEach(el => el.classList.toggle('hidden', !teams.includes('green')));
    $('greenPinPanel').classList.toggle('hidden', !teams.includes('green'));
    document.querySelector('[data-tt="green"]').classList.toggle('hidden', !teams.includes('green'));
    if (!teams.includes(tagTeam)) tagTeam = teams[0];

    $('btnTogglePause').textContent = s.paused ? '▶ 继续游戏' : '⏸ 暂停游戏';
    $('btnUndo').disabled = !s.undoCount;
    $('undoBadge').textContent = String(s.undoCount || 0);
    $('btnRedo').disabled = !(s.redoCount > 0);
    $('btnRedo').textContent = `↷ 重做(${s.redoCount || 0})`;

    // 工具栏快捷开关状态
    const qr = $('btnQuickCapReveal');
    qr.textContent = `手机翻牌：${s.settings.allowCaptainReveal ? '开' : '关'}`;
    qr.className = `btn btn-sm ${s.settings.allowCaptainReveal ? 'btn-gold' : 'btn-outline'}`;

    const op = $('btnQuickOpReveal');
    op.textContent = `队员上报：${s.settings.allowOperativeReveal !== false ? '开' : '关'}`;
    op.className = `btn btn-sm ${s.settings.allowOperativeReveal !== false ? 'btn-primary' : 'btn-outline'}`;

    const tg = $('btnQuickTags');
    tg.textContent = `讨论标签：${s.settings.allowCaptainTag ? '开' : '关'}`;
    tg.className = `btn btn-sm ${s.settings.allowCaptainTag ? 'btn-primary' : 'btn-outline'}`;

    const cb = $('btnQuickCb');
    cb.textContent = `色盲符号：${s.settings.colorblind ? '开' : '关'}`;
    cb.className = `btn btn-sm ${s.settings.colorblind ? 'btn-primary' : 'btn-outline'}`;

    const dm = $('btnQuickDemo');
    dm.textContent = `演示亮底牌：${s.settings.showKeyOnScreen ? '开(泄底中!)' : '关'}`;
    dm.className = `btn btn-sm ${s.settings.showKeyOnScreen ? 'btn-red' : 'btn-danger'}`;
  }

  function renderClueStrip(s) {
    const info = $('hostClueInfo');
    const strip = $('hostClueStrip');
    strip.classList.toggle('is-guess', s.phase === 'playing' && s.turnStage === 'guess' && !s.paused);
    if (s.phase === 'over') {
      info.innerHTML = `<div class="bold" style="font-size:16px;color:#fbbf24">◆ ${teamName(s.winner)}获胜 · ${s.winReason === 'assassin' ? '对手误触刺客' : s.winReason === 'manual' ? '裁判判定' : s.winReason === 'survival' ? '最后存续队伍' : '找齐全部特工'}</div><div class="tiny muted">所有底牌已在投影亮出；点击「开新一局」开始下一局。</div>`;
    } else if (s.paused) {
      info.innerHTML = `<div class="bold text-warn">⏸ 游戏暂停中（倒计时已冻结，队员手机操作已锁定）</div>`;
    } else if (s.turnStage === 'guess' && s.clue) {
      const num = s.clue.unlimited ? '∞' : s.clue.number;
      const left = s.maxGuesses === null ? '不限' : Math.max(0, s.maxGuesses - s.guessesMade);
      info.innerHTML = `<div class="row wrap"><span class="badge ${badgeFor(s.turn)}">${teamName(s.turn)}线索</span><span style="font-size:22px;font-weight:900">${CN.escapeHtml(s.clue.word)}</span><span class="badge badge-gold mono" style="font-size:20px;padding:2px 12px">${num}</span><span class="small">可再猜 <b class="text-gold">${left}</b> 次（已猜 ${s.guessesMade}）</span></div>`;
    } else {
      info.innerHTML = `<div class="bold">${teamName(s.turn)}正在想线索…</div><div class="tiny muted">等队长手机发布线索，或用右侧输入框代录到投影。</div>`;
    }
  }

  function renderBoard(justSet) {
    if (!state) return;
    const box = $('hostBoard');
    box.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const c of state.cards) {
      const extra = [];
      if (bmode === 'unreveal' && c.revealed) extra.push('is-selected');
      const el = CN.buildCard(c, {
        view: 'host',
        teamMode: state.teamMode,
        colorblind: Boolean(state.settings.colorblind),
        shortRoleBadge: bmode === 'editRole',
        extraClass: extra.join(' '),
        showPalette: bmode === 'editRole',
        onSetRole: (idx, role) => {
          doActionQuiet('setCardRole', { index: idx, role }).then(() => {
            CN.SoundFX.play('click');
          });
        },
        onClick: card => handleBoardClick(card)
      });
      if (justSet && justSet.has(c.index) && c.revealed) el.classList.add('just-revealed');
      frag.appendChild(el);
    }
    box.appendChild(frag);
  }

  async function handleBoardClick(card) {
    CN.SoundFX.unlock();
    if (!state) return;
    if (bmode === 'tag') {
      const res = await doActionQuiet('tag', { team: tagTeam, index: card.index });
      if (res) CN.SoundFX.play('click');
      return;
    }
    if (bmode === 'editRole') return; // 由底部 4 色按钮处理
    if (bmode === 'unreveal') {
      if (!card.revealed) {
        CN.toast('这张牌本来就是盖着的', 'info', { duration: 1500 });
        return;
      }
      doAction('unreveal', { index: card.index });
      return;
    }

    // 正常翻牌模式
    if (card.revealed) {
      CN.toast(`「${card.word}」已经翻开了（如需盖回请点「盖回牌(调试)」）`, 'info', { duration: 1800 });
      return;
    }
    try {
      const res = await doAction('reveal', { index: card.index, force: false });
      if (res) {
        playLocalRevealSound(res);
        CN.toast(`已翻开「${card.word}」`, 'ok', {
          duration: 4500,
          actionText: '撤销',
          onAction: () => doActionQuiet('undo')
        });
      }
    } catch (err) {
      if (err.code === 'BEFORE_CLUE') {
        const ok = await CN.confirmDialog({
          title: '尚未发布线索',
          body: `「${card.word}」当前处于未发线索阶段，确定要由裁判提前翻开吗？`,
          okText: '确认提前翻开'
        });
        if (ok) {
          const r2 = await doAction('reveal', { index: card.index, force: true });
          if (r2) playLocalRevealSound(r2);
        }
      }
    }
  }

  function playLocalRevealSound(res) {
    CN.SoundFX.play('flip');
    const signal = res.state && res.state.lastSignal;
    if (signal && signal.kind === 'reveal') {
      if (signal.color === 'neutral') CN.SoundFX.play('neutral');
      else if (signal.color === signal.team) CN.SoundFX.play('correct');
      else CN.SoundFX.play('wrong');
    } else if ((signal && signal.kind === 'assassin') ||
               res.outcome === 'assassin' || res.outcome === 'assassin-eliminated') {
      CN.SoundFX.play('assassin');
    } else if (res.outcome === 'win') {
      CN.SoundFX.play('win');
    }
  }

  function renderFeed(s) {
    const box = $('feedList');
    box.innerHTML = (s.history || []).slice().reverse().map(h => {
      const cls = h.type === 'win' ? 'type-win' : (h.actor === 'red' || h.actor === 'blue' ? `actor-${h.actor}` : '');
      return `<div class="feed-item ${cls}"><span class="feed-time">${CN.fmtTime(h.ts)}</span><span>${CN.escapeHtml(h.text)}</span></div>`;
    }).join('') || '<div class="muted small center">暂无记录</div>';
    $('undoPreviewText').textContent = s.undoPreview && s.undoPreview.length ? `可撤销：${s.undoPreview.slice(0, 3).join(' ← ')}` : '';
  }

  function renderLiveSettings(s) {
    $('hostClueStrip').style.opacity = s.phase === 'over' ? '0.92' : '1';
  }

  function renderPoolAndDiag(s) {
    const d = s.diagnostics;
    const box = $('poolPreviewBox');
    if (d && d.poolPreview) {
      const p = d.poolPreview;
      box.className = `notice-box mt12 ${p.enough ? 'notice-ok' : 'notice-danger'}`;
      box.innerHTML = `可用不重复词：<b style="font-size:17px">${p.uniqueCount}</b> 个（已开启 ${p.activePacks} 个词包）
        ${p.adultIncluded ? '<span class="badge badge-danger">含 18+ 成人词</span>' : ''}
        ${p.enough ? '<div class="tiny mt4">词量充足，下一局「全新抽词」会从该词池抽取 25 词。</div>' : '<div class="tiny mt4">词量不足 25 个！请多开词包、减少禁用词，或改用「同词换密钥」开局。</div>'}`;
    }
    if (d && d.packErrors && d.packErrors.length) {
      $('packErrorsBox').innerHTML = `<div class="notice-box notice-danger">词包加载错误：<br>${d.packErrors.map(e => `${CN.escapeHtml(e.file)}：${CN.escapeHtml(e.message)}`).join('<br>')}</div>`;
    } else {
      $('packErrorsBox').innerHTML = '';
    }

    if (d) {
      const totals = d.roleTotals || {};
      const unrev = d.roleUnrevealed || {};
      const ps = (s.packStats || []).filter(p => p.target > 0 || p.picked > 0);
      $('diagBox').innerHTML = `
        <div>棋盘健康：<b class="${d.boardHealthy ? 'text-ok' : 'text-danger'}">${d.boardHealthy ? '正常（25 张卡且词不重复）' : '异常'}</b></div>
        <div>初始底牌：${(s.teams || ['red', 'blue']).map(id => `${teamName(id)} ${s.initialCounts[id]}`).join(' / ')} ｜ 当前实际未翻：${(s.teams || ['red', 'blue']).map(id => `${teamName(id)} ${unrev[id] ?? '-'}`).join(' / ')} / 民 ${unrev.neutral ?? '-'} / 刺 ${unrev.assassin ?? '-'}</div>
        ${d.countMismatch ? '<div class="text-warn">⚠ 你修改过未翻底牌的总数配比，投影「剩余特工」仍按开局初始数减已翻扣减显示（不影响胜负逻辑）。</div>' : ''}
        <div class="tiny muted">本局随机种子 Seed：<code class="mono" style="color:#5eead4;user-select:all">${CN.escapeHtml(s.keySeed || '')}</code></div>
        ${ps.length ? `<details class="tiny muted mt4"><summary style="cursor:pointer">查看本局各词包抽词分布</summary>${ps.map(p => `<div>${CN.escapeHtml(p.name)}：计划 ${p.target} / 抽中 ${p.picked}</div>`).join('')}</details>` : ''}`;
    }
  }

  function renderPresence(s) {
    const p = (s.meta && s.meta.captainPresence) || null;
    if (!p) return;
    const box = $('presenceBoxes');
    box.innerHTML = (s.teams || ['red', 'blue']).map(t => {
      const r = p[t];
      const cls = t === 'red' ? 'text-red' : t === 'blue' ? 'text-blue' : 'text-ok';
      const onlineBadge = r.online ? '<span class="badge badge-green">在线</span>' : '<span class="badge badge-dark">未连接</span>';
      return `<div class="pack-item" style="margin-bottom:0">
        <div class="row between"><span class="bold ${cls}">${teamName(t)}队长 ${onlineBadge}</span><span class="tiny muted">队长 ${r.devices} 台 / 队员 ${r.operatives || 0} 台 / 会话 ${r.sessions} 个</span></div>
        <div class="tiny muted mt4">来源 IP：${r.ips && r.ips.length ? r.ips.map(CN.escapeHtml).join(', ') : '（暂无活跃页面）'}</div>
        <div class="tiny muted">最近活跃：${r.lastSeenAgoSec !== null ? `${r.lastSeenAgoSec} 秒前` : '从未登录'}</div>
      </div>`;
    }).join('');

    // 网段一致性诊断（仅在未配置公网穿透地址时判断）
    const diag = $('networkDiagBox');
    if (s.settings.publicUrl) {
      diag.innerHTML = '<div class="notice-box notice-info">已配置公网/映射地址，队长手机可通过外网访问，不做同网段限制。</div>';
      return;
    }
    const serverIps = (links && links.lanUrls ? links.lanUrls.map(x => x.ip) : []);
    const warnings = [];
    for (const t of s.teams || ['red', 'blue']) {
      const label = teamName(t);
      for (const ip of (p[t].ips || [])) {
        if (!/^(192\.168\.|10\.|172\.)/.test(ip)) continue;
        const same = serverIps.some(sip => sameSubnet(ip, sip));
        if (!same) warnings.push(`${label}手机 IP <code>${CN.escapeHtml(ip)}</code> 与电脑局域网 IP 不在同一网段`);
      }
    }
    if (warnings.length) {
      diag.innerHTML = `<div class="notice-box notice-warn">${warnings.join('<br>')}<br>请确认手机连的是和电脑同一个 Wi-Fi（不是手机热点/邻居 Wi-Fi/访客网络），且路由器未开启 AP 隔离。</div>`;
    } else if ((s.teams || ['red', 'blue']).some(t => p[t].devices > 0)) {
      diag.innerHTML = `<div class="notice-box notice-ok">已检测到队长手机实时连接，局域网通道正常。</div>`;
    } else {
      diag.innerHTML = '';
    }
  }

  function sameSubnet(ip1, ip2) {
    const a = ip1.split('.').map(Number);
    const b = ip2.split('.').map(Number);
    if (a[0] !== b[0]) return false;
    if (a[0] === 10) return a[1] === b[1];
    return a[1] === b[1] && a[2] === b[2];
  }

  function renderAudit(s) {
    if (activeTab !== 'debug') return;
    const filter = ($('auditFilter').value || '').trim().toLowerCase();
    const list = (s.auditLog || []).filter(x => !filter || String(x.text).toLowerCase().includes(filter) || String(x.actor).toLowerCase().includes(filter));
    $('auditList').innerHTML = list.map(x => `<div class="audit-item actor-${CN.escapeHtml(x.actor || '')}"><span class="at">${CN.fmtTime(x.ts)}</span>${CN.escapeHtml(x.text)}</div>`).join('') || '<div class="muted small center">无匹配日志</div>';
  }

  function syncSettingsControls() {
    if (!state) return;
    document.querySelectorAll('[data-setting]').forEach(el => {
      const key = el.dataset.setting;
      const val = state.settings[key];
      if (el.type === 'checkbox') {
        el.checked = Boolean(val);
      } else if (document.activeElement !== el) {
        el.value = String(val);
      }
    });
    document.querySelectorAll('#teamModeSeg [data-team-mode]').forEach(b => b.classList.toggle('active', b.dataset.teamMode === (state.settings.teamMode || 'classic')));
    document.querySelector('#startTeamSeg [data-st="green"]').classList.toggle('hidden', state.settings.teamMode !== 'triad');
    document.querySelectorAll('#startTeamSeg [data-st]').forEach(b => b.classList.toggle('active', b.dataset.st === state.settings.startTeamMode));
    document.querySelectorAll('#themeSeg [data-theme]').forEach(b => b.classList.toggle('active', b.dataset.theme === state.settings.screenTheme));
    document.querySelectorAll('#fontSeg [data-fs]').forEach(b => b.classList.toggle('active', Number(b.dataset.fs) === Number(state.settings.fontScale)));
  }

  function syncPackSelects() {
    if (!state) return;
    packMixDraft = { ...(state.packMix || {}) };
    document.querySelectorAll('select[data-pack-id]').forEach(sel => {
      const id = sel.dataset.packId;
      const mix = packMixDraft[id] || 'off';
      if (document.activeElement !== sel) sel.value = mix;
      const card = document.querySelector(`[data-pack-card="${id}"]`);
      if (card) card.classList.toggle('mix-on', mix !== 'off');
    });
  }

  function syncTextInputsFromState(s, force) {
    if (force || (!dirty.banned && document.activeElement !== $('bannedWordsInput'))) {
      $('bannedWordsInput').value = (s.bannedWords || []).join('\n');
    }
    if (force || (!dirty.notice && document.activeElement !== $('noticeInput'))) {
      $('noticeInput').value = s.notice || '';
    }
    if (force || (!dirty.publicUrl && document.activeElement !== $('setPublicUrl'))) {
      $('setPublicUrl').value = s.settings.publicUrl || '';
    }
  }

  function syncPasswordBoxes() {
    $('pwTextRed').textContent = showPwRed ? passwords.red : '••••';
    $('pwTextBlue').textContent = showPwBlue ? passwords.blue : '••••';
    $('pwTextGreen').textContent = showPwGreen ? passwords.green : '••••';
    $('pwTextHost').textContent = showPwHost ? (passwords.host || '••••••') : '••••••';
    $('consoleKeyUrlInput').value = consoleKeyUrl;
  }

  function renderCapAccess() {
    if (!links) return;
    $('capAccessUrl').textContent = links.captainCommonUrl;
  }

  function renderLanList() {
    if (!links) return;
    const box = $('lanListBox');
    box.innerHTML = '';
    for (const item of links.lanUrls || []) {
      const row = document.createElement('div');
      row.className = 'row between';
      row.style.cssText = 'background:rgba(255,255,255,0.03);padding:6px 8px;border-radius:8px';
      row.innerHTML = `<div><div class="mono small bold">${CN.escapeHtml(item.ip)}</div><div class="tiny muted">${CN.escapeHtml(item.name)}</div></div>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-xs btn-outline';
      btn.textContent = '复制入口';
      btn.addEventListener('click', async () => {
        const u = `http://${item.ip}:${links.port}${links.basePath}/captain`;
        await CN.copyText(u);
        CN.toast(`已复制 ${u}`, 'ok');
      });
      row.appendChild(btn);
      box.appendChild(row);
    }
    if (!links.lanUrls || !links.lanUrls.length) {
      box.innerHTML = '<div class="muted small">未检测到局域网网卡 IP（请检查电脑是否已连接 Wi-Fi 或网线）。</div>';
    }
  }

  function renderStaticLinkPanels() {
    renderCapAccess();
    renderLanList();
  }

  function updateToolbarTimer() {
    if (!state) return;
    const t = CN.computeTimer(state, clockOffset);
    const el = $('toolbarTimer');
    el.textContent = t.text;
    el.style.color = t.urgent ? '#f87171' : t.timedOut ? '#ef4444' : t.running ? '#6ee7a8' : '#e2e8f0';
  }

  async function refreshLinks() {
    try {
      const res = await CN.api('/api/host/links');
      links = res.links;
      if (res.consoleKeyUrl) consoleKeyUrl = res.consoleKeyUrl;
      renderStaticLinkPanels();
      $('consoleKeyUrlInput').value = consoleKeyUrl;
    } catch { /* ignore */ }
  }

  // ---------------- 事件绑定 ----------------

  function updateSetting(key, value) {
    doActionQuiet('updateSettings', { settings: { [key]: value } });
  }

  document.addEventListener('change', e => {
    const el = e.target;
    if (el && el.matches('[data-setting]')) {
      const key = el.dataset.setting;
      let val;
      if (el.type === 'checkbox') val = el.checked;
      else if (el.type === 'number') val = Number(el.value);
      else val = el.value;
      updateSetting(key, val);
    }
    if (el && el.matches('select[data-pack-id]')) {
      const id = el.dataset.packId;
      packMixDraft[id] = el.value;
      const card = document.querySelector(`[data-pack-card="${id}"]`);
      if (card) card.classList.toggle('mix-on', el.value !== 'off');
      doActionQuiet('updateSettings', { packMix: { ...packMixDraft } });
    }
  });

  // 标签页
  document.querySelectorAll('.stab').forEach(b => b.addEventListener('click', () => selectTab(b.dataset.tab)));

  // 模式切换
  document.querySelectorAll('[data-bmode]').forEach(b => b.addEventListener('click', () => setBoardMode(b.dataset.bmode)));
  document.querySelectorAll('[data-set-bmode]').forEach(b => b.addEventListener('click', () => setBoardMode(b.dataset.setBmode)));
  $('btnBackNormalMode').addEventListener('click', () => setBoardMode('reveal'));
  document.querySelectorAll('[data-tt]').forEach(b => b.addEventListener('click', () => {
    tagTeam = b.dataset.tt;
    document.querySelectorAll('[data-tt]').forEach(x => {
      const active = x.dataset.tt === tagTeam;
      x.className = `seg-btn ${active ? 'active ' + (tagTeam === 'red' ? 'seg-red' : 'seg-blue') : ''}`;
    });
  }));

  $('btnClearTags').addEventListener('click', () => doActionQuiet('clearTags'));
  $('btnDebugClearTags').addEventListener('click', () => doActionQuiet('clearTags'));

  // 顶部和工具栏
  $('btnOpenScreen').addEventListener('click', () => window.open(`${B}/screen`, '_blank'));
  $('btnOpenScreen2').addEventListener('click', () => window.open(`${B}/screen`, '_blank'));
  $('btnHostFull').addEventListener('click', () => CN.toggleFullscreen());
  $('btnHostLogout').addEventListener('click', async () => {
    const ok = await CN.confirmDialog({ title: '退出控制台？', body: '牌局会继续保留并自动保存，重新登录后可接着操作。', okText: '退出' });
    if (!ok) return;
    await fetch(`${B}/api/host/logout`, { method: 'POST' }).catch(() => {});
    showHostLogin('');
  });

  $('btnUndo').addEventListener('click', () => doActionQuiet('undo'));
  $('btnDebugUndo').addEventListener('click', () => doActionQuiet('undo'));
  $('btnRedo').addEventListener('click', () => doActionQuiet('redo'));
  $('btnDebugRedo').addEventListener('click', () => doActionQuiet('redo'));

  $('btnEndTurn').addEventListener('click', async () => {
    if (!state || state.phase !== 'playing') {
      CN.toast('当前不在进行中，无需结束回合', 'warn');
      return;
    }
    if (state.turnStage === 'clue' && state.phase === 'playing') {
      const ok = await CN.confirmDialog({
        title: '还没发线索就结束回合？',
        body: `当前尚未发布线索，确定直接跳过，让${nextTeamName(state)}开始吗？（适合卡壳跳过）`,
        okText: '直接换人'
      });
      if (!ok) return;
    }
    doAction('endTurn');
  });

  $('btnTogglePause').addEventListener('click', () => {
    if (state) doAction('setPaused', { paused: !state.paused });
  });

  $('btnTimerStart').addEventListener('click', () => doAction('timer', { action: 'start' }));
  $('btnTimerPause').addEventListener('click', () => doAction('timer', { action: 'pause' }));
  $('btnTimerReset').addEventListener('click', () => doAction('timer', { action: 'reset' }));
  $('btnTimerAdd30').addEventListener('click', () => doAction('timer', { action: 'add', seconds: 30 }));
  $('btnTimerSub30').addEventListener('click', () => doAction('timer', { action: 'subtract', seconds: 30 }));
  $('btnCustomTimerStart').addEventListener('click', () => {
    const sec = Number($('customTimerSec').value) || 60;
    doAction('timer', { action: 'start', seconds: sec });
  });

  // 开局相关
  async function requestNewGame(mode, seed) {
    if (!state) return;
    const hasProgress = state.phase === 'playing' && (state.clue || state.cards.some(c => c.revealed));
    if (hasProgress && mode !== 'fresh') {
      const ok = await CN.confirmDialog({
        title: '重开本局？',
        body: '当前牌局已经开始，重开会换掉当前牌面（可随时点「撤销」找回旧牌局）。',
        okText: '确定重开'
      });
      if (!ok) return;
    }
    $('newGameMenu').classList.add('hidden');
    const res = await doAction('newGame', { mode, seed });
    if (res) {
      CN.SoundFX.play('newGame');
      CN.toast(`新一局已开始：${teamName(res.turn)}先手`, 'ok', {
        duration: 5000,
        actionText: '撤销',
        onAction: () => doActionQuiet('undo')
      });
    }
  }

  $('btnQuickNew').addEventListener('click', () => requestNewGame('fresh'));
  $('btnNewMore').addEventListener('click', e => {
    e.stopPropagation();
    $('newGameMenu').classList.toggle('hidden');
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.dropdown')) $('newGameMenu').classList.add('hidden');
  });
  document.querySelectorAll('[data-ng]').forEach(b => b.addEventListener('click', () => requestNewGame(b.dataset.ng)));

  document.querySelectorAll('#teamModeSeg [data-team-mode]').forEach(b => b.addEventListener('click', () => {
    updateSetting('teamMode', b.dataset.teamMode);
    CN.toast(`${b.dataset.teamMode === 'triad' ? '三队对抗' : '两队经典'}将在下一次开新局时生效`, 'info');
  }));
  document.querySelectorAll('#startTeamSeg [data-st]').forEach(b => b.addEventListener('click', () => {
    updateSetting('startTeamMode', b.dataset.st);
  }));
  document.querySelectorAll('#themeSeg [data-theme]').forEach(b => b.addEventListener('click', () => updateSetting('screenTheme', b.dataset.theme)));
  document.querySelectorAll('#fontSeg [data-fs]').forEach(b => b.addEventListener('click', () => updateSetting('fontScale', Number(b.dataset.fs))));

  $('btnQuickCapReveal').addEventListener('click', () => state && updateSetting('allowCaptainReveal', !state.settings.allowCaptainReveal));
  $('btnQuickOpReveal').addEventListener('click', () => state && updateSetting('allowOperativeReveal', state.settings.allowOperativeReveal === false));
  $('btnQuickTags').addEventListener('click', () => state && updateSetting('allowCaptainTag', !state.settings.allowCaptainTag));
  $('btnQuickCb').addEventListener('click', () => state && updateSetting('colorblind', !state.settings.colorblind));
  $('btnQuickDemo').addEventListener('click', async () => {
    if (!state) return;
    const next = !state.settings.showKeyOnScreen;
    if (next) {
      const ok = await CN.confirmDialog({
        title: '确定开启「演示亮底牌」？',
        body: '开启后投影仪上会公开全部 25 张牌的颜色！只能在开局讲规则时使用，正式猜词时千万别开着。',
        okText: '我知道，仅演示用',
        danger: true
      });
      if (!ok) return;
    }
    updateSetting('showKeyOnScreen', next);
  });

  // 代发线索
  $('hostClueInf').addEventListener('change', () => { $('hostClueNum').disabled = $('hostClueInf').checked; });
  $('hostClueForm').addEventListener('submit', async e => {
    e.preventDefault();
    const word = $('hostClueWord').value.trim();
    if (!word) {
      CN.toast('请填写要代发的线索词', 'warn');
      return;
    }
    try {
      const res = await doAction('giveClue', {
        word,
        number: Number($('hostClueNum').value || 0),
        unlimited: $('hostClueInf').checked,
        team: $('hostClueTeam').value || undefined,
        force: $('hostClueForce').checked,
        replace: true
      });
      if (res) {
        $('hostClueWord').value = '';
        CN.SoundFX.play('clue');
        CN.toast('线索已发布到投影仪', 'ok');
      }
    } catch { /* 已弹 toast */ }
  });

  // 词包操作
  document.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', async () => {
    const preset = b.dataset.preset;
    if (preset === 'adult') {
      const ok = await CN.confirmDialog({
        title: '开启 18+ 成人词包？',
        body: '「深水区」词包含暧昧与酒桌成人内容，只建议在全员成年人的聚会开启。确定切换为 18+ 配比吗？',
        okText: '确认开启 18+',
        danger: true
      });
      if (!ok) return;
    }
    const res = await doAction('updateSettings', { presetMix: preset });
    if (res) CN.toast('词包方案已切换（下一局「开新一局」时生效）', 'ok');
  }));

  $('btnReloadPacks').addEventListener('click', async () => {
    const res = await doAction('reloadPacks');
    if (res) CN.toast(`已重新加载 ${res.packs.length} 个词包`, 'ok');
  });

  $('bannedWordsInput').addEventListener('input', () => { dirty.banned = true; });
  $('btnSaveBanned').addEventListener('click', async () => {
    const arr = $('bannedWordsInput').value.split(/[\n,，、;；]+/).map(s => s.trim()).filter(Boolean);
    const res = await doAction('updateSettings', { bannedWords: arr });
    if (res) {
      dirty.banned = false;
      $('bannedWordsInput').value = (res.state.bannedWords || []).join('\n');
      CN.toast(`已保存 ${arr.length} 个禁用词（下一局生效）`, 'ok');
    }
  });

  $('customWordsInput').addEventListener('input', () => { dirty.custom = true; });
  $('btnSaveCustom').addEventListener('click', async () => {
    const raw = $('customWordsInput').value;
    const arr = raw.split(/[\n,，、;；]+/).map(s => s.trim()).filter(Boolean);
    const res = await doAction('saveCustomPack', { words: arr });
    if (!res) return;
    dirty.custom = false;
    $('customWordsInput').value = (res.customWords || []).join('\n');
    if ($('customEnableAfterSave').checked && res.state.packMix.custom === 'off') {
      await doAction('updateSettings', { packMix: { ...res.state.packMix, custom: 'add' } });
    }
    CN.toast(`自定义词包已保存（去重后 ${res.count} 个词）`, 'ok');
  });
  $('btnClearCustom').addEventListener('click', async () => {
    const ok = await CN.confirmDialog({ title: '清空自定义词包？', body: '这会清空 custom.json 里的所有词（不会影响官方与扩展词包）。', okText: '清空', danger: true });
    if (!ok) return;
    $('customWordsInput').value = '';
    dirty.custom = false;
    doAction('saveCustomPack', { words: [] });
  });

  // 规则与显示面板
  $('btnTestSoundOnConsole').addEventListener('click', () => {
    CN.SoundFX.unlock();
    CN.SoundFX.play('clue');
    CN.toast('已在控制台扬声器播放测试音。投影上的声音由投影浏览器自己发出。', 'info', { duration: 3500 });
  });
  document.querySelectorAll('[data-sfx]').forEach(b => b.addEventListener('click', () => {
    CN.SoundFX.unlock();
    CN.SoundFX.play(b.dataset.sfx);
  }));

  $('setPublicUrl').addEventListener('input', () => { dirty.publicUrl = true; });
  $('btnSavePublicUrl').addEventListener('click', async () => {
    const res = await doAction('updateSettings', { settings: { publicUrl: $('setPublicUrl').value.trim() } });
    if (res) {
      dirty.publicUrl = false;
      $('setPublicUrl').value = res.state.settings.publicUrl || '';
      lastLinksPublicUrl = $('setPublicUrl').value;
      await refreshLinks();
      CN.toast('公网/映射地址已保存，分享地址已更新', 'ok');
    }
  });

  // 密码与联机
  $('btnEyeRed').addEventListener('click', () => { showPwRed = !showPwRed; syncPasswordBoxes(); });
  $('btnEyeBlue').addEventListener('click', () => { showPwBlue = !showPwBlue; syncPasswordBoxes(); });
  $('btnEyeGreen').addEventListener('click', () => { showPwGreen = !showPwGreen; syncPasswordBoxes(); });
  for (const target of ['red', 'blue', 'green']) {
    const id = target[0].toUpperCase() + target.slice(1);
    $(`btnCopyPw${id}`).addEventListener('click', async () => {
      const ok = await CN.copyText(passwords[target]);
      CN.toast(ok ? `${teamName(target)} PIN 已复制` : `${teamName(target)} PIN：${passwords[target]}`, ok ? 'ok' : 'info');
    });
  }

  async function changeTeamPassword(target) {
    const inputId = `newPw${target[0].toUpperCase()}${target.slice(1)}`;
    const password = $(inputId).value.trim();
    if (!/^\d{4}$/.test(password)) {
      CN.toast('队长 PIN 必须恰好是 4 位数字', 'warn');
      return;
    }
    const res = await doAction('changePassword', { target, password, revoke: $('pwRevokeChk').checked });
    if (res) {
      $(inputId).value = '';
      showPwRed = target === 'red';
      showPwBlue = target === 'blue';
      showPwGreen = target === 'green';
      syncPasswordBoxes();
      CN.toast(`${teamName(target)} PIN 已修改` + (res.revoked ? `，${res.revoked} 个旧会话已下线` : ''), 'ok');
    }
  }
  for (const target of ['red', 'blue', 'green']) {
    const id = target[0].toUpperCase() + target.slice(1);
    $(`btnChangePw${id}`).addEventListener('click', () => changeTeamPassword(target));
  }

  $('btnKickAllCaps').addEventListener('click', async () => {
    const ok = await CN.confirmDialog({ title: '强制所有队长下线？', body: '两台手机都会退回密码输入页，需要重新输入密码才能看底牌。当前牌局不受影响。', okText: '全部下线', danger: true });
    if (!ok) return;
    const res = await doAction('revokeSessions', { team: 'all' });
    if (res) CN.toast(`已下线 ${res.revoked} 个队长会话`, 'ok');
  });

  $('btnCopyCapUrl').addEventListener('click', async () => {
    if (!links) return;
    await CN.copyText(links.captainCommonUrl);
    CN.toast('队长通用入口链接已复制', 'ok');
  });
  $('btnRefreshLinks').addEventListener('click', async () => {
    await refreshLinks();
    CN.toast('访问地址已刷新', 'ok');
  });

  // 队长 PIN 接入手卡
  $('btnInviteModal').addEventListener('click', () => {
    if (!links) return;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal modal-lg access-modal">
        <div class="modal-head"><span>队长 PIN 接入简报</span><button type="button" class="btn btn-ghost btn-sm" data-close aria-label="关闭">✕</button></div>
        <div class="modal-body">
          <div class="notice-box notice-info">手机与电脑连接同一 Wi-Fi，在浏览器输入以下地址。无需扫码。</div>
          <div class="access-url mono bold mt12">${CN.escapeHtml(links.captainCommonUrl)}</div>
          <div class="form-grid-2 mt12 ${(state.teams || []).includes('green') ? 'has-three' : ''}">
            <div class="center panel"><div class="bold text-red">红队队长 PIN</div><div class="pw-big mt8" data-pin="red">••••</div></div>
            <div class="center panel"><div class="bold text-blue">蓝队队长 PIN</div><div class="pw-big mt8" data-pin="blue">••••</div></div>
            ${(state.teams || []).includes('green') ? '<div class="center panel"><div class="bold text-ok">绿队队长 PIN</div><div class="pw-big mt8" data-pin="green">••••</div></div>' : ''}
          </div>
          <label class="switch-row mt8"><input type="checkbox" id="invShowPwChk"><span class="switch-track"></span><span class="switch-text">显示两队 PIN（投屏分享前请保持隐藏）</span></label>
        </div>
        <div class="modal-foot"><button type="button" class="btn btn-outline" id="btnCopyInvUrl">复制入口地址</button><button type="button" class="btn btn-primary" data-close>完成</button></div>
      </div>`;
    const syncPw = show => {
      backdrop.querySelector('[data-pin="red"]').textContent = show ? passwords.red : '••••';
      backdrop.querySelector('[data-pin="blue"]').textContent = show ? passwords.blue : '••••';
      const green = backdrop.querySelector('[data-pin="green"]');
      if (green) green.textContent = show ? passwords.green : '••••';
    };
    const close = () => { document.removeEventListener('keydown', onKey); backdrop.remove(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    backdrop.querySelector('#invShowPwChk').addEventListener('change', e => syncPw(e.target.checked));
    backdrop.querySelector('#btnCopyInvUrl').addEventListener('click', () => CN.copyText(links.captainCommonUrl));
    backdrop.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    backdrop.querySelector('[data-close]').focus();
  });

  // 调试动作
  document.querySelectorAll('[data-fturn]').forEach(b => b.addEventListener('click', () => {
    doAction('forceTurn', { team: b.dataset.fturn });
  }));
  $('btnForceRedWin').addEventListener('click', async () => {
    if (await CN.confirmDialog({ title: '判定红队获胜？', body: '投影将立即亮出全部底牌并宣布红队胜利，红队胜场 +1。', okText: '判红队胜' })) doAction('forceOutcome', { winner: 'red' });
  });
  $('btnForceBlueWin').addEventListener('click', async () => {
    if (await CN.confirmDialog({ title: '判定蓝队获胜？', body: '投影将立即亮出全部底牌并宣布蓝队胜利，蓝队胜场 +1。', okText: '判蓝队胜' })) doAction('forceOutcome', { winner: 'blue' });
  });
  $('btnForceGreenWin').addEventListener('click', async () => {
    if (await CN.confirmDialog({ title: '判定绿队获胜？', body: '投影将立即亮出全部底牌并宣布绿队胜利，绿队胜场 +1。', okText: '判绿队胜' })) doAction('forceOutcome', { winner: 'green' });
  });
  $('btnCancelOutcome').addEventListener('click', () => doAction('forceOutcome', { winner: null }));

  $('btnAddScoreRed').addEventListener('click', () => doAction('addScore', { team: 'red' }));
  $('btnAddScoreBlue').addEventListener('click', () => doAction('addScore', { team: 'blue' }));
  $('btnAddScoreGreen').addEventListener('click', () => doAction('addScore', { team: 'green' }));
  $('btnResetScore').addEventListener('click', async () => {
    if (await CN.confirmDialog({ title: '清零胜场比分？', body: '两队的历史胜场都会归零。', okText: '清零' })) doAction('resetScore');
  });

  $('btnSeedNewGame').addEventListener('click', async () => {
    const seed = $('customSeedInput').value.trim();
    if (!seed) {
      CN.toast('请输入一个种子字符串（可先复制当前 Seed 再输入）', 'warn');
      return;
    }
    const res = await doAction('newGame', { mode: 'fresh', seed });
    if (res) CN.toast(`已按种子「${seed}」重新开局`, 'ok');
  });

  $('btnSendNotice').addEventListener('click', async () => {
    const res = await doAction('setNotice', { text: $('noticeInput').value });
    if (res) {
      dirty.notice = false;
      CN.toast($('noticeInput').value.trim() ? '公告已推送到投影大屏' : '公告已清除', 'ok');
    }
  });
  $('btnClearNotice').addEventListener('click', async () => {
    $('noticeInput').value = '';
    dirty.notice = false;
    await doAction('setNotice', { text: '' });
  });
  $('noticeInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnSendNotice').click(); });
  $('noticeInput').addEventListener('input', () => { dirty.notice = true; });

  // 备份恢复
  $('btnDownloadBackup').setAttribute('href', `${B}/api/host/backup`);
  $('restoreFileInput').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || !parsed.game || !Array.isArray(parsed.game.cards)) {
        throw new Error('文件不是有效的本系统备份 JSON');
      }
      const ok = await CN.confirmDialog({
        title: '从备份恢复对局？',
        body: `备份导出于 ${parsed.exportedAt ? new Date(parsed.exportedAt).toLocaleString() : '未知时间'}，包含第 ${parsed.game.round} 局。恢复后当前牌面会被覆盖（可点撤销回退），密码不变。`,
        okText: '恢复备份'
      });
      if (!ok) return;
      const res = await CN.api('/api/host/restore', { method: 'POST', body: { backup: parsed } });
      applyState(res.state);
      CN.toast('备份已成功恢复', 'ok');
    } catch (err) {
      CN.toast(`恢复失败：${err.message}`, 'err', { duration: 4500 });
    } finally {
      e.target.value = '';
    }
  });

  // 控制台安全
  $('pwTextHost').addEventListener('click', () => { showPwHost = !showPwHost; syncPasswordBoxes(); });
  $('pwTextHost').style.cursor = 'pointer';
  $('pwTextHost').title = '点击显示/隐藏控制台密码';
  $('btnChangePwHost').addEventListener('click', async () => {
    const pw = $('newPwHost').value.trim();
    const res = await doAction('changePassword', { target: 'host', password: pw });
    if (res) {
      $('newPwHost').value = '';
      CN.toast('控制台密码已更新，本机已自动换用新会话', 'ok');
    }
  });
  $('btnCopyKeyUrl').addEventListener('click', async () => {
    await CN.copyText(consoleKeyUrl);
    CN.toast('控制台免密链接已复制（请只保存在本机，别发给队员）', 'ok');
  });
  $('btnRegenKey').addEventListener('click', async () => {
    const ok = await CN.confirmDialog({
      title: '重新生成免密链接密钥？',
      body: '旧的带 ?key= 链接将立刻失效。其他已登录控制台密码未改则不受影响（本机 Cookie 会自动更新）。',
      okText: '重新生成'
    });
    if (!ok) return;
    const res = await doAction('regenerateHostKey');
    if (res) CN.toast('新免密链接已生成，可复制上方地址保存', 'ok');
  });

  $('auditFilter').addEventListener('input', () => { if (state) renderAudit(state); });
  $('btnExportLogs').addEventListener('click', () => {
    if (!state) return;
    const text = (state.auditLog || []).slice().reverse().map(x => `[${CN.fmtTime(x.ts)}] (${x.actor}) ${x.text}`).join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `codenames-audit-${Date.now()}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  });

  // 键盘快捷键（输入框聚焦时不劫持 Ctrl+Z）
  document.addEventListener('keydown', e => {
    const tag = document.activeElement && document.activeElement.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if ((e.ctrlKey || e.metaKey) && !typing && $('hostApp').offsetParent !== null) {
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        doActionQuiet('undo');
      } else if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') {
        e.preventDefault();
        doActionQuiet('redo');
      }
    }
    if (e.key === 'Escape') setBoardMode('reveal');
  });

  // 清理地址栏残留的 ?key=
  if (location.search) {
    try { history.replaceState({}, '', location.pathname); } catch { /* ignore */ }
  }

  buildSwitchLists();
  try {
    const savedTab = sessionStorage.getItem('cn_console_tab');
    if (['packs', 'rules', 'links', 'debug'].includes(savedTab)) activeTab = savedTab;
  } catch { /* ignore */ }
  selectTab(activeTab);

  (async () => {
    try {
      await bootstrap();
    } catch (err) {
      if (err.status === 401) showHostLogin('');
      else showHostLogin(`连接服务器失败：${err.message}`);
    }
  })();

  setInterval(updateToolbarTimer, 200);
})();
