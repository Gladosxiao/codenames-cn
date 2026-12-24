(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const capBody = $('capBody');

  let state = null;
  let team = null;
  let loginTeam = getInitialTeam();
  let availableTeams = ['red', 'blue', ...(loginTeam === 'green' ? ['green'] : [])];
  let sse = null;
  let clockOffset = 0;
  let lastRev = -1;
  let lastSignalSeq = 0;
  let clueNumber = 2;
  let checkToken = 0;
  let checkTimer = null;
  let loginBusy = false;
  let actionBusy = false;
  let pendingRevealIndex = null;
  let lastProbeAt = 0;
  const numValues = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 'inf'];

  function getInitialTeam() {
    try {
      const q = new URLSearchParams(location.search).get('team');
      if (q === 'red' || q === 'blue' || q === 'green') return q;
      const saved = localStorage.getItem('cn_last_team');
      if (saved === 'red' || saved === 'blue' || saved === 'green') return saved;
    } catch { /* ignore */ }
    return 'red';
  }

  function vibrate(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* ignore */ }
  }

  function teamName(id) {
    return id === 'red' ? '红队' : id === 'blue' ? '蓝队' : '绿队';
  }

  function followingTeam(s) {
    const teams = s.teams || ['red', 'blue'];
    const eliminated = new Set(s.eliminatedTeams || []);
    for (let offset = 1; offset <= teams.length; offset += 1) {
      const id = teams[(teams.indexOf(s.turn) + offset) % teams.length];
      if (!eliminated.has(id)) return id;
    }
    return s.turn;
  }

  function teamBadgeClass(id) {
    return id === 'red' ? 'badge-red' : id === 'blue' ? 'badge-blue' : 'badge-green';
  }

  function updateLoginTeamUI() {
    if (!availableTeams.includes(loginTeam)) loginTeam = availableTeams[0];
    $('pickRed').classList.toggle('active', loginTeam === 'red');
    $('pickBlue').classList.toggle('active', loginTeam === 'blue');
    $('pickGreen').classList.toggle('active', loginTeam === 'green');
    $('pickGreen').classList.toggle('hidden', !availableTeams.includes('green'));
    document.querySelector('.team-pick').classList.toggle('has-three', availableTeams.length === 3);
  }

  function showLoginError(msg) {
    const box = $('loginError');
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
      return;
    }
    box.textContent = msg;
    box.classList.remove('hidden');
    const card = $('loginCard');
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
  }

  function closeSse() {
    if (sse) { sse.close(); sse = null; }
  }

  function showLogin(message) {
    closeSse();
    state = null;
    team = null;
    lastRev = -1;
    pendingRevealIndex = null;
    $('confirmBar').classList.add('hidden');
    // 防窥加固：退出/被踢/改密码失效时连 DOM 与内存中的底牌一起清掉，而非仅靠 CSS 隐藏
    $('capBoard').replaceChildren();
    $('clueWordInput').value = '';
    $('clueCheckBox').replaceChildren();
    $('clueCheckBox').classList.add('hidden');
    $('guessWordText').textContent = '—';
    $('loginView').classList.remove('hidden');
    $('mainView').classList.add('hidden');
    $('capBottomBar').classList.add('hidden');
    capBody.className = 'captain-page';
    showLoginError(message || '');
    updateLoginTeamUI();
    checkServerReachable();
  }

  async function checkServerReachable() {
    try {
      await CN.api('/api/health', { timeoutMs: 5000 });
      const links = await CN.api('/api/public/links', { timeoutMs: 5000 });
      availableTeams = links.teams || ['red', 'blue'];
      updateLoginTeamUI();
      $('loginConnDot').className = 'dot dot-green';
      $('loginConnText').textContent = '本地服务器连接正常';
    } catch {
      $('loginConnDot').className = 'dot dot-red';
      $('loginConnText').textContent = '连不上服务器，请检查 Wi-Fi';
    }
  }

  function connectSse() {
    closeSse();
    sse = CN.connectSSE('captain', {
      onState: s => {
        $('reconnBanner').classList.add('hidden');
        applyState(s);
      },
      onConnection: status => {
        if (status === 'connected') {
          $('capConnDot').className = 'dot dot-green';
          $('capConnText').textContent = '已连接';
          $('reconnBanner').classList.add('hidden');
        } else {
          $('capConnDot').className = 'dot dot-amber';
          $('capConnText').textContent = '重连中';
          $('reconnBanner').classList.remove('hidden');
          probeAuthOnDisconnect();
        }
      },
      onKicked: () => {
        showLogin('你的登录已被主持人强制下线，请重新输入 PIN。');
      }
    });
  }

  async function probeAuthOnDisconnect() {
    const now = Date.now();
    if (now - lastProbeAt < 5000) return;
    lastProbeAt = now;
    setTimeout(async () => {
      if (!team) return;
      try {
        const res = await CN.api('/api/captain/state', { timeoutMs: 6000 });
        applyState(res.state);
      } catch (err) {
        if (err.status === 401) {
          showLogin('登录已失效（主持人可能修改了密码），请重新输入队长密码。');
        }
      }
    }, 1800);
  }

  function enterMain(s) {
    team = s.viewerTeam;
    state = null;
    lastRev = -1;
    lastSignalSeq = s.lastSignal ? s.lastSignal.seq : 0;
    $('loginView').classList.add('hidden');
    $('mainView').classList.remove('hidden');
    $('capBottomBar').classList.remove('hidden');
    capBody.classList.remove('team-red', 'team-blue', 'team-green');
    capBody.classList.add(`team-${team}`);
    $('capTeamPill').className = `cap-team-pill ctp-${team}`;
    $('capTeamPill').textContent = `${teamName(team)}队长`;
    applyState(s);
    connectSse();
  }

  function applyState(s) {
    if (s.rev < lastRev) return;
    lastRev = s.rev;
    const prevTurn = state ? state.turn : null;
    const prevStage = state ? state.turnStage : null;
    clockOffset = (s.serverTime || Date.now()) - Date.now();
    state = s;
    team = s.viewerTeam || team;

    renderHeader(s);
    updateClueSections(s);
    renderCapBoard(s);
    renderBottomBar(s);
    updateTimerText();
    hideConfirmBarIfStale(s);

    const sig = s.lastSignal;
    if (sig && sig.seq > lastSignalSeq) {
      lastSignalSeq = sig.seq;
      const ownTurnAlert =
        (sig.kind === 'turn' && s.turn === team) ||
        (sig.kind === 'newGame' && s.turn === team);
      if (ownTurnAlert) {
        let soundOn = true;
        try { soundOn = localStorage.getItem('cn_cap_sound') !== '0'; } catch { /* ignore */ }
        if (soundOn) CN.SoundFX.play('clue');
        vibrate([120, 60, 120]);
      }
    } else if (sig) {
      lastSignalSeq = Math.max(lastSignalSeq, sig.seq);
    }
    void prevTurn;
    void prevStage;
  }

  function renderHeader(s) {
    const isMyTurn = s.turn === team && s.phase === 'playing';
    const chip = $('turnChip');
    chip.textContent = s.phase === 'over' ? '本局结束' : isMyTurn ? '我方回合' : `${teamName(s.turn)}回合`;
    chip.classList.toggle('mine', isMyTurn);
    $('capRedLeft').textContent = s.remaining.red;
    $('capBlueLeft').textContent = s.remaining.blue;
    $('capGreenWrap').classList.toggle('hidden', !(s.teams || []).includes('green'));
    if (s.remaining.green !== undefined) $('capGreenLeft').textContent = s.remaining.green;
    $('capScoreWins').textContent = `胜场 ${(s.teams || ['red', 'blue']).map(id => s.score[id]).join(':')} · 第${s.round}局`;
  }

  function updateClueSections(s) {
    const isMyTurn = s.turn === team && s.phase === 'playing';
    const sections = {
      ccOver: s.phase === 'over',
      ccPaused: s.phase === 'playing' && s.paused,
      ccForm: s.phase === 'playing' && !s.paused && isMyTurn && s.turnStage === 'clue',
      ccGuess: s.phase === 'playing' && !s.paused && s.turnStage === 'guess',
      ccWaiting: s.phase === 'playing' && !s.paused && !isMyTurn && s.turnStage === 'clue'
    };
    for (const [id, show] of Object.entries(sections)) {
      $(id).classList.toggle('hidden', !show);
    }

    if (s.phase === 'over') {
      $('capOverIcon').innerHTML = CN.icon('trophy');
      const won = s.winner === team;
      $('capOverTitle').textContent = `${teamName(s.winner)}获胜！`;
      $('capOverTitle').className = s.winner === 'red' ? 'text-red' : s.winner === 'blue' ? 'text-blue' : 'text-ok';
      $('capOverReason').textContent = `${won ? '恭喜你们队伍！' : '惜败一局，下局加油！'} ${
        s.winReason === 'assassin' ? '有人翻到了刺客。' : s.winReason === 'manual' ? '由裁判判定胜负。' : s.winReason === 'survival' ? '其他队伍均已退出。' : '己方特工已全部找出。'
      }`;
    }

    if (sections.ccForm) {
      $('formTeamBadge').textContent = `${teamName(team)}发线索`;
    }

    if (sections.ccGuess) {
      const c = s.clue || { word: '—', number: 0, unlimited: false };
      $('guessTurnBadge').textContent = isMyTurn ? '我方队员猜测中' : '对方队员猜测中';
      $('guessTurnBadge').className = `badge ${isMyTurn ? 'badge-green' : teamBadgeClass(s.turn)}`;
      $('guessWordText').textContent = `「${c.word}」`;
      $('guessNumText').textContent = c.unlimited ? '∞' : String(c.number);
      if (s.maxGuesses === null) {
        $('guessProgressText').innerHTML = `已猜中 <b>${s.guessesMade}</b> 个 · 无限模式，可一直猜直到主动结束或猜错`;
      } else {
        const left = Math.max(0, s.maxGuesses - s.guessesMade);
        $('guessProgressText').innerHTML = `已猜中 <b>${s.guessesMade}</b> / 上限 <b>${s.maxGuesses}</b> 次，还可猜 <b class="text-gold">${left}</b> 次（翻平民/对方词会立即结束回合）`;
      }
      const canMobileReveal = s.settings.allowCaptainReveal && isMyTurn;
      if (canMobileReveal) {
        $('guessModeHint').innerHTML = `<b>手机翻牌已开启：</b>点卡牌会弹出底部确认条（防误触），确认后才会翻开到投影。`;
      } else {
        $('guessModeHint').innerHTML = `<b>当前由电脑控制台翻牌：</b>队员讨论时，你点下方卡牌可给本队打「讨论标记」同步到投影（安全，不会翻牌）。`;
      }
    }

    if (sections.ccWaiting) {
      const t = teamName(s.turn);
      $('waitingTitle').textContent = `等待${t}队长发线索…`;
    }

    const captainKeyLabel = s.settings.captainSeesAllKey === false
      ? '（仅本队底牌+已翻牌）'
      : ((s.teams || []).includes('green') ? '（完整底牌 · 三队队长共用密钥）' : '（完整底牌 · 双方队长共用密钥）');
    $('keyModeLabel').textContent = captainKeyLabel;
    $('tagHintText').textContent = s.settings.allowCaptainTag
      ? '点卡牌 = 切换本队讨论标记，队员在投影上同步可见'
      : '主持人已关闭手机讨论标记功能';
  }

  function renderCapBoard(s) {
    const wrap = $('capBoard');
    const frag = document.createDocumentFragment();
    for (const c of s.cards) {
      const extra = [];
      if (c.index === pendingRevealIndex) extra.push('is-selected');
      const el = CN.buildCard(c, {
        view: 'captain',
        viewerTeam: team,
        phase: s.phase,
        colorblind: Boolean(s.settings.colorblind),
        extraClass: extra.join(' '),
        onClick: card => handleCardTap(card)
      });
      frag.appendChild(el);
    }
    wrap.replaceChildren(frag);
  }

  function renderBottomBar(s) {
    const canEnd = s.phase === 'playing' && !s.paused && s.turn === team && s.turnStage === 'guess';
    $('btnEndTurn').disabled = !canEnd || actionBusy;
    $('btnEndTurn').className = `btn ${s.turn === team && s.turnStage === 'guess' ? `btn-${team}` : 'btn-outline'}`;
    $('btnEndTurn').textContent = canEnd ? '结束本回合' : '结束回合（未在猜测）';
  }

  function updateTimerText() {
    if (!state) return;
    const t = CN.computeTimer(state, clockOffset);
    $('capTimer').textContent = t.text;
    $('capTimer').style.color = t.urgent ? '#fca5a5' : t.timedOut ? '#ef4444' : '#f3f6fb';
  }

  // ---------------- 发线索 ----------------

  function buildNumChips() {
    const box = $('numChips');
    box.innerHTML = '';
    for (const v of numValues) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'num-chip';
      b.dataset.val = String(v);
      b.textContent = v === 'inf' ? '∞' : String(v);
      b.addEventListener('click', () => {
        if (v === 'inf') {
          $('clueUnlimitedChk').checked = true;
          $('clueNumInput').disabled = true;
        } else {
          $('clueUnlimitedChk').checked = false;
          $('clueNumInput').disabled = false;
          clueNumber = v;
          $('clueNumInput').value = String(v);
        }
        syncNumChips();
        scheduleClueCheck();
      });
      box.appendChild(b);
    }
  }

  function syncNumChips() {
    const unlimited = $('clueUnlimitedChk').checked;
    const n = Number($('clueNumInput').value);
    if (!unlimited && Number.isInteger(n) && n >= 0 && n <= 20) clueNumber = n;
    $('clueNumInput').disabled = unlimited;
    for (const el of $('numChips').children) {
      const v = el.dataset.val;
      const active = unlimited ? v === 'inf' : Number(v) === clueNumber;
      el.classList.toggle('active', active);
    }
  }

  function scheduleClueCheck() {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(runClueCheck, 220);
  }

  async function runClueCheck() {
    const token = ++checkToken;
    const word = $('clueWordInput').value.trim();
    const box = $('clueCheckBox');
    if (!word || !team) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    try {
      const res = await CN.api('/api/captain/validateClue', {
        method: 'POST',
        body: { word, number: clueNumber, unlimited: $('clueUnlimitedChk').checked }
      });
      if (token !== checkToken) return;
      const c = res.check;
      if (c.errors.length) {
        box.className = 'notice-box notice-danger';
        box.innerHTML = c.errors.map(e => `<div>• ${CN.escapeHtml(e)}</div>`).join('');
      } else if (c.warnings.length) {
        box.className = 'notice-box notice-warn';
        box.innerHTML = c.warnings.map(w => `<div>提醒：${CN.escapeHtml(w)}</div>`).join('');
      } else {
        box.className = 'notice-box notice-ok tiny';
        box.textContent = `✓ 线索检查通过（关联数字：${c.unlimited ? '∞' : c.number}）`;
      }
    } catch (err) {
      if (err.status === 401) showLogin('登录已失效，请重新输入 PIN。');
    }
  }

  $('clueWordInput').addEventListener('input', scheduleClueCheck);
  $('clueNumInput').addEventListener('input', () => { syncNumChips(); scheduleClueCheck(); });
  $('clueUnlimitedChk').addEventListener('change', () => { syncNumChips(); scheduleClueCheck(); });

  $('ccForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (actionBusy) return;
    const word = $('clueWordInput').value.trim();
    if (!word) {
      CN.toast('请先输入线索词', 'warn');
      $('clueWordInput').focus();
      return;
    }
    syncNumChips();
    actionBusy = true;
    $('btnSubmitClue').disabled = true;
    $('btnSubmitClue').textContent = '正在同步到投影…';
    try {
      const res = await CN.api('/api/captain/clue', {
        method: 'POST',
        body: { word, number: clueNumber, unlimited: $('clueUnlimitedChk').checked }
      });
      $('clueWordInput').value = '';
      $('clueUnlimitedChk').checked = false;
      clueNumber = 2;
      $('clueNumInput').value = '2';
      $('clueNumInput').disabled = false;
      syncNumChips();
      $('clueCheckBox').classList.add('hidden');
      $('clueWordInput').blur();
      applyState(res.state);
      vibrate(80);
      CN.toast('线索已发布！全队可在投影仪上看到', 'ok');
      if (res.warnings && res.warnings.length) {
        CN.toast(res.warnings[0], 'warn', { duration: 4500 });
      }
    } catch (err) {
      if (err.status === 401) return showLogin('登录已失效，请重新输入 PIN。');
      const msg = err.details && Array.isArray(err.details.errors) && err.details.errors.length > 1
        ? err.details.errors.join('；')
        : err.message;
      CN.toast(msg, 'err', { duration: 4500 });
      vibrate([60, 40, 60]);
    } finally {
      actionBusy = false;
      $('btnSubmitClue').disabled = false;
      $('btnSubmitClue').textContent = '发布线索到投影仪';
      if (state) renderBottomBar(state);
    }
  });

  // ---------------- 卡牌点击 / 标签 / 翻牌 ----------------

  async function toggleTag(card) {
    if (!state) return;
    if (!state.settings.allowCaptainTag) {
      CN.toast('主持人已关闭讨论标签功能，请直接口头和队员讨论', 'warn');
      return;
    }
    // 乐观更新本机标签，接口返回后再以服务器状态校准
    const local = state.cards[card.index];
    const had = local.tags.includes(team);
    local.tags = had ? local.tags.filter(t => t !== team) : [...local.tags, team];
    renderCapBoard(state);

    try {
      const res = await CN.api('/api/captain/tag', { method: 'POST', body: { index: card.index } });
      applyState(res.state);
      vibrate(20);
    } catch (err) {
      if (err.status === 401) return showLogin('登录已失效，请重新输入 PIN。');
      CN.toast(err.message, 'err');
      try {
        const fresh = await CN.api('/api/captain/state');
        applyState(fresh.state);
      } catch { /* ignore */ }
    }
  }

  function handleCardTap(card) {
    CN.SoundFX.unlock();
    if (!state || actionBusy) return;
    if (state.paused) {
      CN.toast('游戏暂停中，请稍候', 'warn');
      return;
    }
    if (card.revealed) {
      CN.toast(`「${card.word}」已经翻开了`, 'info', { duration: 1500 });
      return;
    }
    const canRevealNow = Boolean(state.settings.allowCaptainReveal) &&
      state.phase === 'playing' && state.turn === team && state.turnStage === 'guess';

    if (canRevealNow) {
      pendingRevealIndex = card.index;
      showConfirmBar(card);
      renderCapBoard(state);
      return;
    }

    toggleTag(card);
  }

  function showConfirmBar(card) {
    const meta = CN.ROLE_META[card.color] || { short: '未知', color: '#999' };
    const isMine = card.color === team;
    $('cfWord').textContent = `「${card.word}」`;
    $('cfRole').textContent = card.color === 'assassin' ? '刺客！' : isMine ? `己方特工（${meta.short}）` : meta.short;
    $('cfRole').style.background = meta.color;
    $('cfRole').style.color = '#111827';
    $('btnConfirmReveal').textContent = card.color === 'assassin' ? '危险！确认翻开刺客' : `确认翻开「${card.word}」`;
    $('confirmBar').classList.remove('hidden');
  }

  function hideConfirmBar() {
    pendingRevealIndex = null;
    $('confirmBar').classList.add('hidden');
    if (state) renderCapBoard(state);
  }

  function hideConfirmBarIfStale(s) {
    if (pendingRevealIndex === null) return;
    const card = s.cards[pendingRevealIndex];
    if (!card || card.revealed || s.phase !== 'playing' || s.paused ||
        s.turn !== team || s.turnStage !== 'guess' || !s.settings.allowCaptainReveal) {
      hideConfirmBar();
    }
  }

  $('btnCancelReveal').addEventListener('click', hideConfirmBar);
  $('btnRevealTagInstead').addEventListener('click', () => {
    const idx = pendingRevealIndex;
    hideConfirmBar();
    if (state && idx !== null) toggleTag(state.cards[idx]);
  });
  $('btnConfirmReveal').addEventListener('click', async () => {
    if (pendingRevealIndex === null || actionBusy) return;
    const idx = pendingRevealIndex;
    actionBusy = true;
    $('btnConfirmReveal').disabled = true;
    try {
      const res = await CN.api('/api/captain/reveal', { method: 'POST', body: { index: idx } });
      hideConfirmBar();
      applyState(res.state);
      vibrate(60);
      CN.SoundFX.play('flip');
    } catch (err) {
      if (err.status === 401) return showLogin('登录已失效，请重新输入 PIN。');
      CN.toast(err.message, 'err');
      hideConfirmBar();
    } finally {
      actionBusy = false;
      $('btnConfirmReveal').disabled = false;
      if (state) renderBottomBar(state);
    }
  });

  // ---------------- 底部与顶部按钮 ----------------

  $('btnEndTurn').addEventListener('click', async () => {
    if (!state || actionBusy) return;
    const ok = await CN.confirmDialog({
      title: '结束本回合？',
      body: `确定让${teamName(followingTeam(state))}行动吗？未猜完的词留到之后。`,
      okText: '结束回合，换人'
    });
    if (!ok) return;
    actionBusy = true;
    try {
      const res = await CN.api('/api/captain/endTurn', { method: 'POST', body: {} });
      applyState(res.state);
    } catch (err) {
      if (err.status === 401) return showLogin('登录已失效，请重新输入 PIN。');
      CN.toast(err.message, 'err');
    } finally {
      actionBusy = false;
      if (state) renderBottomBar(state);
    }
  });

  $('btnHelpHost').addEventListener('click', async () => {
    try {
      await CN.api('/api/captain/help', { method: 'POST', body: {} });
      vibrate(60);
      CN.toast('已通知电脑控制台主持人！', 'ok');
    } catch (err) {
      if (err.status === 401) return showLogin('登录已失效，请重新输入 PIN。');
      CN.toast(err.message, 'err');
    }
  });

  $('btnHistory').addEventListener('click', () => {
    if (!state) return;
    const items = (state.history || []).slice(-25).reverse();
    const soundPref = (() => { try { return localStorage.getItem('cn_cap_sound') !== '0'; } catch { return true; } })();
    const isTriad = (state.teams || []).includes('green');
    const assassinRule = isTriad
      ? '• 三队同场：翻到刺客只淘汰当前队，其余两队继续；盖回刺客牌可恢复资格。<br>'
      : '• 刺客被翻开立即输；帮对方翻完对方的最后一张词，对方照样赢。<br>';
    const keyRule = isTriad
      ? '• 三位队长看到的是同一张完整密钥卡（三队自定义规则）。'
      : '• 两位队长看到的是同一张完整密钥卡（经典规则）。';

    const backdrop = document.createElement('div');
    backdrop.className = 'sheet-backdrop';
    backdrop.innerHTML = `
      <div class="sheet">
        <div class="modal-head"><span>本局战况与规则</span><button type="button" class="btn btn-ghost btn-sm" data-close>关闭 ✕</button></div>
        <div class="modal-body col" style="gap:10px">
          <div class="panel" style="box-shadow:none">
            <div class="panel-title">提示音设置</div>
            <label class="switch-row"><input type="checkbox" id="capSoundToggle" ${soundPref ? 'checked' : ''}><span class="switch-track"></span><span class="switch-text">轮到我方回合时手机轻响提醒</span></label>
          </div>
          <div class="panel" style="box-shadow:none">
            <div class="panel-title">规则要点</div>
            <div class="small muted" style="line-height:1.7">
              • 线索 = 一个词 + 一个数字，不能与场上未翻开的词完全相同。<br>
              • 队员默认有「数字 + 1」次猜测上限（后台可改），至少猜 1 个。<br>
              • 猜中己方词可继续猜；翻到平民或对方特工立即结束回合。<br>
              ${assassinRule}
              • 任意一队找出全部己方特工即获胜；对方误翻最后一张也算。<br>
              ${keyRule}
            </div>
          </div>
          <div class="panel" style="box-shadow:none">
            <div class="panel-title">最近记录</div>
            <div class="col" style="gap:6px">
              ${items.length ? items.map(i => `<div class="small"><span class="muted mono tiny">${CN.fmtTime(i.ts)}</span> ${CN.escapeHtml(i.text)}</div>`).join('') : '<div class="muted small">还没有记录</div>'}
            </div>
          </div>
        </div>
      </div>`;
    backdrop.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => backdrop.remove()));
    backdrop.addEventListener('click', e => { if (e.target === backdrop) backdrop.remove(); });
    const chk = backdrop.querySelector('#capSoundToggle');
    chk.addEventListener('change', () => {
      try { localStorage.setItem('cn_cap_sound', chk.checked ? '1' : '0'); } catch { /* ignore */ }
    });
    document.body.appendChild(backdrop);
    backdrop.querySelector('[data-close]').focus();
  });

  $('btnRefresh').addEventListener('click', async () => {
    try {
      const res = await CN.api('/api/captain/state');
      applyState(res.state);
      connectSse();
      CN.toast('已重新同步最新牌面', 'ok', { duration: 1600 });
    } catch (err) {
      if (err.status === 401) return showLogin('登录已失效，请重新登录。');
      CN.toast(err.message, 'err');
    }
  });

  $('btnCapFull').addEventListener('click', () => CN.toggleFullscreen());

  $('btnLogout').addEventListener('click', async () => {
    const ok = await CN.confirmDialog({
      title: '退出队长登录？',
      body: '退出后这台手机将不再显示底牌。本机若想临时遮住屏幕，也可以直接按电源键锁屏。',
      okText: '退出登录'
    });
    if (!ok) return;
    try { await CN.api('/api/captain/logout', { method: 'POST' }); } catch { /* ignore */ }
    showLogin('');
  });

  // ---------------- 登录 ----------------

  $('pickRed').addEventListener('click', () => { loginTeam = 'red'; updateLoginTeamUI(); $('capPassword').focus(); });
  $('pickBlue').addEventListener('click', () => { loginTeam = 'blue'; updateLoginTeamUI(); $('capPassword').focus(); });
  $('pickGreen').addEventListener('click', () => { loginTeam = 'green'; updateLoginTeamUI(); $('capPassword').focus(); });
  $('pwEye').addEventListener('click', () => {
    const inp = $('capPassword');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });

  $('capPassword').addEventListener('input', e => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
  });

  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (loginBusy) return;
    const password = $('capPassword').value;
    if (!/^\d{4}$/.test(password)) {
      showLoginError('请输入完整的 4 位数字 PIN');
      $('capPassword').focus();
      return;
    }
    loginBusy = true;
    const btn = $('btnLogin');
    btn.disabled = true;
    btn.textContent = '正在验证…';
    showLoginError('');
    CN.SoundFX.unlock();
    try {
      const res = await CN.api('/api/captain/login', {
        method: 'POST',
        body: { team: loginTeam, password }
      });
      $('capPassword').value = '';
      try { localStorage.setItem('cn_last_team', res.team); } catch { /* ignore */ }
      CN.SoundFX.play('clue');
      vibrate(60);
      enterMain(res.state);
    } catch (err) {
      showLoginError(err.message || '登录失败');
      vibrate([80, 40, 80]);
    } finally {
      loginBusy = false;
      btn.disabled = false;
      btn.textContent = '解锁队长权限';
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const sheets = document.querySelectorAll('.sheet-backdrop');
    if (sheets.length) sheets[sheets.length - 1].remove();
  });

  // 初始化：若本机已有有效队长 Cookie 直接进入
  buildNumChips();
  syncNumChips();
  updateLoginTeamUI();

  (async () => {
    try {
      const res = await CN.api('/api/captain/state');
      enterMain(res.state);
    } catch {
      showLogin('');
    }
  })();

  setInterval(updateTimerText, 200);
})();
