(function () {
  'use strict';

  let state = null;
  let clockOffset = 0;
  let lastRev = -1;
  let lastSignalSeq = 0;
  let firstState = true;
  let prevRevealed = new Set();
  let idleTimer = null;

  const $ = id => document.getElementById(id);
  const body = $('screenBody');

  function presenceDot(present) {
    return present
      ? `<span class="dot dot-green" title="队长手机在线"></span><span>队长已就位</span>`
      : `<span class="dot dot-gray" title="等待队长手机连接"></span><span style="opacity:.7">队长未连接</span>`;
  }

  function renderTeams(s) {
    const playing = s.phase === 'playing' && !s.paused;
    $('redBoard').classList.toggle('is-turn', playing && s.turn === 'red');
    $('blueBoard').classList.toggle('is-turn', playing && s.turn === 'blue');
    $('redCount').textContent = s.remaining.red;
    $('blueCount').textContent = s.remaining.blue;
    $('redScore').textContent = `胜场 ${s.score.red}`;
    $('blueScore').textContent = `胜场 ${s.score.blue}`;

    const redOnline = Boolean(s.captainOnline && s.captainOnline.red);
    const blueOnline = Boolean(s.captainOnline && s.captainOnline.blue);

    const redTurnPill = s.phase === 'playing' && s.turn === 'red' ? `<span class="badge badge-red">${s.paused ? '已暂停' : '行动中'}</span>` : '';
    const blueTurnPill = s.phase === 'playing' && s.turn === 'blue' ? `<span class="badge badge-blue">${s.paused ? '已暂停' : '行动中'}</span>` : '';
    $('redTitle').innerHTML = `红队 ${redTurnPill}`;
    $('blueTitle').innerHTML = `蓝队 ${blueTurnPill}`;

    $('redMeta').innerHTML = presenceDot(redOnline) + `<span class="badge badge-dark">共 ${s.initialCounts.red} 词</span>`;
    $('blueMeta').innerHTML = presenceDot(blueOnline) + `<span class="badge badge-dark">共 ${s.initialCounts.blue} 词</span>`;
  }

  function renderClueBanner(s) {
    const banner = $('clueBanner');
    const main = $('clueMain');
    const side = $('clueSide');
    banner.className = `clue-banner cb-${s.turn}`;

    if (s.phase === 'over') {
      banner.classList.add('is-over');
      const winText = s.winner === 'red' ? '红队获胜！' : s.winner === 'blue' ? '蓝队获胜！' : '本局结束';
      let reason = '';
      if (s.winReason === 'assassin') reason = `${s.winner === 'red' ? '蓝队' : '红队'}误触刺客，对方反败为胜`;
      else if (s.winReason === 'manual') reason = '由裁判判定胜负';
      else reason = '找齐了全部己方特工';
      main.innerHTML = `${CN.icon('trophy')}<span class="cb-clue-word">${winText}</span><span class="cb-guesses" style="color:#ffd180">${CN.escapeHtml(reason)}</span>`;
      side.innerHTML = `<span>本局比分胜场：红 ${s.score.red} : ${s.score.blue} 蓝</span><span>底牌已全部亮出供复盘 · 等待裁判开下一局</span>`;
      return;
    }

    if (s.paused) {
      main.innerHTML = `${CN.icon('pause')}<span class="cb-clue-word">游戏暂停 · 稍作休息</span>`;
      side.innerHTML = `<span>当前倒计时已冻结</span>`;
      return;
    }

    if (s.clue && s.turnStage === 'guess') {
      const c = s.clue;
      const numText = c.unlimited ? '∞' : String(c.number);
      let guessInfo = '';
      if (s.maxGuesses === null) {
        guessInfo = `已猜中 <b>${s.guessesMade}</b> 个 · 可继续猜`;
      } else {
        const left = Math.max(0, s.maxGuesses - s.guessesMade);
        guessInfo = `已猜中 <b>${s.guessesMade}</b> / 最多 <b>${s.maxGuesses}</b>（还可猜 <b style="color:#ffd180;font-size:1.2em">${left}</b> 次）`;
      }
      main.innerHTML = `
        <span class="badge ${s.turn === 'red' ? 'badge-red' : 'badge-blue'}" style="font-size:14px;padding:5px 12px">${s.turn === 'red' ? '红队线索' : '蓝队线索'}</span>
        <span class="cb-clue-word">${CN.escapeHtml(c.word)}</span>
        <span class="cb-clue-num">${numText}</span>
        <span class="cb-guesses">${guessInfo}</span>`;
    } else {
      const teamText = s.turn === 'red' ? '红队' : '蓝队';
      main.innerHTML = `
        <span class="badge ${s.turn === 'red' ? 'badge-red' : 'badge-blue'}" style="font-size:14px;padding:5px 12px">${teamText}回合</span>
        <span class="cb-clue-word" style="font-size:clamp(20px,3.4vh,36px)">等待${teamText}队长发布线索…</span>`;
    }

    const clues = (s.history || []).filter(h => h.type === 'clue').slice(-3);
    if (clues.length) {
      const recentClueTexts = clues.map(h => {
        const clean = String(h.text || '').replace(/^.*?：/, '').replace(/（.*$/, '');
        return CN.escapeHtml(clean);
      });
      side.innerHTML = `<span style="font-weight:700;color:#dbe7f5">最近线索</span><span>${recentClueTexts.join('  ·  ')}</span>`;
    } else {
      side.innerHTML = `<span>先由${s.startingTeam === 'red' ? '红' : '蓝'}队（先手）发线索</span><span>队员讨论后由裁判翻牌</span>`;
    }
  }

  function renderFooter(s) {
    $('cbLegend').classList.toggle('hidden', !s.settings.colorblind);
    $('roundInfo').textContent = `第 ${s.round} 局`;
    const items = (s.history || []).slice(-2).reverse();
    $('recentTicker').textContent = items.length
      ? items.map(i => i.text).join('   |   ')
      : '欢迎来到行动代号';
  }

  function updateTimerDom() {
    if (!state) return;
    const t = CN.computeTimer(state, clockOffset);
    $('timerText').textContent = t.text;
    $('timerIcon').innerHTML = CN.icon(t.running ? 'clock' : 'pause');
    const box = $('timerBox');
    box.classList.toggle('is-running', t.running && state.phase === 'playing' && !state.paused);
    box.classList.toggle('is-urgent', t.urgent && state.phase === 'playing');
    box.classList.toggle('is-timeout', t.timedOut && state.phase === 'playing');
    box.classList.toggle('is-paused', state.paused || (!t.running && !t.timedOut));
    $('timerBarFill').style.width = `${Math.round(t.ratio * 100)}%`;
    $('timerBarFill').style.background = t.urgent || t.timedOut ? '#ef4444' : 'linear-gradient(90deg,#3dd1ee,#34d399)';
  }

  function applyState(s) {
    if (s.rev < lastRev) return;
    lastRev = s.rev;
    clockOffset = (s.serverTime || Date.now()) - Date.now();
    state = s;

    const nowRevealed = new Set(s.cards.filter(c => c.revealed).map(c => c.index));
    const justRevealedSet = new Set();
    if (!firstState) {
      for (const idx of nowRevealed) if (!prevRevealed.has(idx)) justRevealedSet.add(idx);
    }

    body.dataset.theme = s.settings.screenTheme || 'dark';
    body.style.setProperty('--stage-font', s.settings.fontScale || 1);

    $('keyDemoAlert').classList.toggle('hidden', !s.settings.showKeyOnScreen || s.phase === 'over');
    const noticeBar = $('noticeBar');
    noticeBar.classList.toggle('hidden', !s.notice);
    if (s.notice) noticeBar.innerHTML = `${CN.icon('megaphone')}<span>${CN.escapeHtml(s.notice)}</span>`;

    renderTeams(s);
    renderClueBanner(s);
    renderFooter(s);

    CN.renderBoard($('board'), s.cards, {
      view: 'screen',
      phase: s.phase,
      colorblind: Boolean(s.settings.colorblind),
      justRevealedSet
    });
    prevRevealed = nowRevealed;
    updateTimerDom();

    if (firstState) {
      lastSignalSeq = s.lastSignal ? s.lastSignal.seq : 0;
      firstState = false;
    } else if (s.lastSignal && s.lastSignal.seq > lastSignalSeq) {
      lastSignalSeq = s.lastSignal.seq;
      const sig = s.lastSignal;
      if (s.settings.soundEnabled !== false) CN.SoundFX.playSignal(sig);

      if (sig.kind === 'assassin') {
        body.classList.remove('is-assassin-flash');
        void body.offsetWidth;
        body.classList.add('is-assassin-flash');
        setTimeout(() => body.classList.remove('is-assassin-flash'), 1700);
        if (s.winner) {
          setTimeout(() => {
            CN.Confetti.burst(s.winner === 'red' ? ['#f8543a', '#ff9159', '#ffd180', '#fff'] : ['#00a3d8', '#3dd1ee', '#ffd180', '#fff']);
          }, 950);
        }
      } else if (sig.kind === 'win') {
        CN.Confetti.burst(s.winner === 'red' ? ['#f8543a', '#ff9159', '#ffd180', '#fff'] : ['#00a3d8', '#3dd1ee', '#ffd180', '#fff']);
      }
    }
  }

  function setConn(status) {
    const badge = $('connBadge');
    if (status === 'connected') {
      badge.textContent = '实时同步正常';
      badge.style.color = '#86efac';
    } else {
      badge.textContent = '连接断开 · 自动重连中…';
      badge.style.color = '#fbbf24';
      badge.style.opacity = '1';
    }
  }

  function resetIdle() {
    body.classList.remove('cursor-idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => body.classList.add('cursor-idle'), 2500);
  }

  function updateSoundPill() {
    const show = state && state.settings.soundEnabled !== false && !CN.SoundFX.isUnlocked();
    $('soundPill').classList.toggle('hidden', !show);
  }

  $('soundPill').addEventListener('click', e => {
    e.stopPropagation();
    CN.SoundFX.unlock();
    CN.SoundFX.play('clue');
    updateSoundPill();
  });
  document.addEventListener('pointerdown', () => {
    if (!CN.SoundFX.isUnlocked()) {
      CN.SoundFX.unlock();
      updateSoundPill();
    }
  });
  CN.SoundFX.onUnlockChange(updateSoundPill);

  document.addEventListener('mousemove', resetIdle);
  document.addEventListener('keydown', e => {
    if (e.key === 'f' || e.key === 'F') {
      CN.toggleFullscreen();
    }
    if (!CN.SoundFX.isUnlocked()) {
      CN.SoundFX.unlock();
      updateSoundPill();
    }
  });
  document.addEventListener('dblclick', e => {
    if (e.target.closest('.cn-card') || e.target.closest('button')) return;
    CN.toggleFullscreen();
  });

  CN.connectSSE('screen', {
    onState: applyState,
    onConnection: setConn
  });

  setInterval(updateTimerDom, 150);
  setInterval(updateSoundPill, 1000);
  resetIdle();
})();
