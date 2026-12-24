(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  let state = null;
  let team = null;
  let joinTeam = new URLSearchParams(location.search).get('team') || 'red';
  let viewerName = '';
  let activeTeams = ['red', 'blue'];
  let sse = null;
  let lastRev = -1;
  let clockOffset = 0;
  let pendingIndex = null;
  let busy = false;
  let lastProbeAt = 0;
  let resultMarker = null;

  const teamName = id => id === 'red' ? '红队' : id === 'blue' ? '蓝队' : '绿队';

  function updateTeamPicker() {
    if (!activeTeams.includes(joinTeam)) joinTeam = activeTeams[0];
    document.querySelectorAll('[data-op-team]').forEach(button => {
      const id = button.dataset.opTeam;
      button.classList.toggle('hidden', !activeTeams.includes(id));
      button.classList.toggle('active', id === joinTeam);
    });
    $('opTeamPick').classList.toggle('has-three', activeTeams.length === 3);
  }

  function showJoin(message = '') {
    if (sse) { sse.close(); sse = null; }
    state = null;
    team = null;
    viewerName = '';
    lastRev = -1;
    pendingIndex = null;
    hideResult();
    $('opBoard').replaceChildren();
    $('opMainView').classList.add('hidden');
    $('opJoinView').classList.remove('hidden');
    $('opConfirmBar').classList.add('hidden');
    $('opJoinError').textContent = message;
    $('opJoinError').classList.toggle('hidden', !message);
    updateTeamPicker();
  }

  function enterMain(s) {
    team = s.viewerTeam;
    joinTeam = team;
    viewerName = s.viewerName || viewerName;
    lastRev = -1;
    hideResult();
    $('opJoinView').classList.add('hidden');
    $('opMainView').classList.remove('hidden');
    applyState(s);
    connect();
  }

  function connect() {
    if (sse) sse.close();
    sse = CN.connectSSE('operative', {
      onState: applyState,
      onKicked: () => showJoin('主持人已断开这台设备，请重新接入。'),
      onConnection: status => {
        const connected = status === 'connected';
        $('opConnDot').className = `dot ${connected ? 'dot-green' : 'dot-amber'}`;
        $('opConnText').textContent = connected ? '已连接' : '重连中';
        $('opReconnBanner').classList.toggle('hidden', connected);
        if (!connected) probeAuth();
      }
    });
  }

  function probeAuth() {
    const now = Date.now();
    if (now - lastProbeAt < 5000) return;
    lastProbeAt = now;
    setTimeout(async () => {
      if (!team) return;
      try {
        const res = await CN.api('/api/operative/state', { timeoutMs: 6000 });
        applyState(res.state);
      } catch (err) {
        if (err.status === 401) showJoin('接入已失效，请重新登记行动代号。');
      }
    }, 1600);
  }

  function canGuess(s = state) {
    return Boolean(s && s.phase === 'playing' && !s.paused && s.turn === team &&
      s.turnStage === 'guess' && s.settings.allowOperativeReveal !== false);
  }

  function applyState(s) {
    if (!s || s.rev < lastRev) return;
    lastRev = s.rev;
    clockOffset = (s.serverTime || Date.now()) - Date.now();
    state = s;
    team = s.viewerTeam || team;
    viewerName = s.viewerName || viewerName;
    if (resultMarker && (s.round !== resultMarker.round ||
        !s.cards[resultMarker.index] || !s.cards[resultMarker.index].revealed)) {
      hideResult();
    }
    renderHeader();
    renderClue();
    renderScores();
    renderBoard();
    updateTimer();
    if (pendingIndex !== null) {
      const card = s.cards[pendingIndex];
      if (!card || card.revealed || !canGuess(s)) hideConfirm();
    }
  }

  function renderHeader() {
    const mine = state.turn === team && state.phase === 'playing';
    $('opTeamPill').textContent = `${teamName(team)}队员`;
    $('opTeamPill').className = `cap-team-pill ctp-${team}`;
    $('opTurnChip').textContent = state.phase === 'over' ? '本局结束' : state.paused ? '行动冻结' : mine ? '本队行动中' : `${teamName(state.turn)}行动中`;
    $('opTurnChip').classList.toggle('mine', mine && !state.paused);
    $('opNameLabel').textContent = viewerName || '未登记';
  }

  function renderScores() {
    const teams = state.teams || Object.keys(state.initialCounts || { red: 0, blue: 0 });
    $('opScoreStrip').innerHTML = teams.map(id => `
      <div class="op-score op-score-${id} ${state.turn === id ? 'is-turn' : ''}">
        <span>${teamName(id)}</span><strong>${state.remaining[id]}</strong><small>剩余</small>
      </div>`).join('');
  }

  function renderClue() {
    const clue = state.clue;
    $('opClueWord').textContent = state.phase === 'over'
      ? `${teamName(state.winner)}完成任务`
      : state.paused
        ? '行动暂停'
        : clue && state.turnStage === 'guess'
          ? `「${clue.word}」`
          : `等待${teamName(state.turn)}队长发布线索`;
    $('opClueNum').textContent = clue && state.turnStage === 'guess' ? (clue.unlimited ? '∞' : clue.number) : '—';
    $('opStatusKicker').textContent = state.phase === 'over' ? 'MISSION COMPLETE' : state.paused ? 'LINK SUSPENDED' : canGuess() ? 'REPORT CHANNEL OPEN' : 'CHANNEL STANDBY';
    $('opStatusText').textContent = state.phase === 'over'
      ? '底牌已在投影公开，等待主持人开启下一局。'
      : state.paused
        ? '主持人暂停了牌局，当前不能上报。'
        : state.turn !== team
          ? `当前由${teamName(state.turn)}行动，请观察公开牌面。`
          : state.turnStage !== 'guess'
            ? '本队队长正在准备线索。'
            : state.settings.allowOperativeReveal === false
              ? '主持人已暂停队员上报，请口头告知主持人。'
              : '选择一张未翻卡牌，与队友确认后上报。';
    $('opGuessProgress').textContent = state.turnStage === 'guess'
      ? state.maxGuesses === null
        ? `已命中 ${state.guessesMade} 个 · 不限猜测次数`
        : `已命中 ${state.guessesMade} / 最多 ${state.maxGuesses} 次`
      : '';
    $('opBoardHint').textContent = canGuess() ? '上报通道已开启' : '当前不可上报';
    $('opBoard').classList.toggle('is-armed', canGuess());
  }

  function renderBoard() {
    CN.renderBoard($('opBoard'), state.cards, {
      view: 'screen',
      phase: state.phase,
      colorblind: Boolean(state.settings.colorblind),
      extraClass: pendingIndex === null ? '' : '',
      onClick: handleCard
    });
    if (pendingIndex !== null) {
      const el = $('opBoard').querySelector(`[data-index="${pendingIndex}"]`);
      if (el) el.classList.add('is-selected');
    }
  }

  function handleCard(card) {
    CN.SoundFX.unlock();
    if (busy) return;
    if (!canGuess()) {
      CN.toast($('opStatusText').textContent, 'warn');
      return;
    }
    if (card.revealed) {
      CN.toast(`「${card.word}」已经揭晓`, 'info');
      return;
    }
    pendingIndex = card.index;
    $('opConfirmWord').textContent = `「${card.word}」`;
    $('opConfirmBar').classList.remove('hidden');
    renderBoard();
    $('btnOpCancel').focus();
  }

  function hideConfirm() {
    pendingIndex = null;
    $('opConfirmBar').classList.add('hidden');
    if (state) renderBoard();
  }

  function hideResult() {
    resultMarker = null;
    const box = $('opResult');
    box.classList.add('hidden');
    box.textContent = '';
  }

  function showResult(res) {
    const card = res.card;
    resultMarker = { round: state.round, index: card.index };
    const box = $('opResult');
    const own = card.color === team || card.role === team;
    const color = card.color || card.role;
    const title = res.outcome === 'assassin' ? '刺客暴露' : res.outcome === 'win' ? '任务完成' : own ? '己方特工确认' : color === 'neutral' ? '平民接触' : `${teamName(color)}特工暴露`;
    box.className = `operative-result result-${res.outcome === 'assassin' ? 'assassin' : own ? 'own' : color === 'neutral' ? 'neutral' : 'opponent'}`;
    box.innerHTML = `<strong>${title}</strong><span>「${CN.escapeHtml(card.word)}」· ${CN.escapeHtml(CN.ROLE_META[color].label)}</span>`;
    box.classList.remove('hidden');
    CN.SoundFX.play('flip');
    if (res.outcome === 'assassin') CN.SoundFX.play('assassin');
    else if (res.outcome === 'win') CN.SoundFX.play('win');
    else if (own) CN.SoundFX.play('correct');
    else if (color === 'neutral') CN.SoundFX.play('neutral');
    else CN.SoundFX.play('wrong');
  }

  $('btnOpConfirm').addEventListener('click', async () => {
    if (pendingIndex === null || busy) return;
    const index = pendingIndex;
    busy = true;
    $('btnOpConfirm').disabled = true;
    $('btnOpConfirm').textContent = '上报中…';
    try {
      const res = await CN.api('/api/operative/guess', { method: 'POST', body: { index } });
      pendingIndex = null;
      $('opConfirmBar').classList.add('hidden');
      applyState(res.state);
      showResult(res);
      if (navigator.vibrate) navigator.vibrate(res.outcome === 'assassin' ? [160, 70, 220] : 60);
    } catch (err) {
      if (err.status === 401) return showJoin('接入已失效，请重新登记。');
      CN.toast(err.message, 'err', { duration: 4200 });
      hideConfirm();
    } finally {
      busy = false;
      $('btnOpConfirm').disabled = false;
      $('btnOpConfirm').textContent = '确认上报';
    }
  });

  $('btnOpCancel').addEventListener('click', hideConfirm);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && pendingIndex !== null) hideConfirm(); });

  document.querySelectorAll('[data-op-team]').forEach(button => button.addEventListener('click', () => {
    joinTeam = button.dataset.opTeam;
    updateTeamPicker();
    $('opNameInput').focus();
  }));

  $('opNameInput').addEventListener('input', e => { e.target.value = e.target.value.replace(/[\u0000-\u001f]/g, '').slice(0, 12); });

  $('opJoinForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    const displayName = $('opNameInput').value.trim();
    if (!displayName) {
      $('opJoinError').textContent = '请输入行动代号';
      $('opJoinError').classList.remove('hidden');
      return;
    }
    busy = true;
    $('btnOpJoin').disabled = true;
    $('btnOpJoin').textContent = '建立链路…';
    $('opJoinError').classList.add('hidden');
    CN.SoundFX.unlock();
    try {
      const res = await CN.api('/api/operative/join', { method: 'POST', body: { team: joinTeam, displayName } });
      viewerName = displayName;
      enterMain(res.state);
      CN.SoundFX.play('clue');
    } catch (err) {
      $('opJoinError').textContent = err.message;
      $('opJoinError').classList.remove('hidden');
    } finally {
      busy = false;
      $('btnOpJoin').disabled = false;
      $('btnOpJoin').textContent = '接入行动频道';
    }
  });

  $('btnOpRefresh').addEventListener('click', async () => {
    try {
      const res = await CN.api('/api/operative/state');
      applyState(res.state);
      connect();
      CN.toast('公开牌面已同步', 'ok');
    } catch (err) {
      if (err.status === 401) return showJoin('接入已失效，请重新登记。');
      CN.toast(err.message, 'err');
    }
  });

  $('btnOpLogout').addEventListener('click', async () => {
    const ok = await CN.confirmDialog({ title: '退出行动频道？', body: '退出后本机不再接收队伍行动状态，牌局会继续。', okText: '退出频道' });
    if (!ok) return;
    try { await CN.api('/api/operative/logout', { method: 'POST', body: {} }); } catch { /* ignore */ }
    showJoin();
  });

  function updateTimer() {
    if (state) $('opTimer').textContent = CN.computeTimer(state, clockOffset).text;
  }

  async function init() {
    try {
      const info = await CN.api('/api/public/links');
      activeTeams = info.teams || ['red', 'blue'];
      $('opJoinConnText').textContent = '本地链路正常';
      updateTeamPicker();
    } catch {
      $('opJoinConnDot').className = 'dot dot-red';
      $('opJoinConnText').textContent = '链路异常，请检查 Wi-Fi';
    }
    try {
      const res = await CN.api('/api/operative/state');
      enterMain(res.state);
    } catch {
      showJoin();
    }
  }

  init();
  setInterval(updateTimer, 200);
})();
