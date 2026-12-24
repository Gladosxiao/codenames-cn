(function () {
  'use strict';
  const B = CN.BASE;

  async function load() {
    try {
      const h = await CN.api('/api/health');
      document.getElementById('serverStatus').innerHTML = `<span class="dot dot-green"></span>本地服务运行正常 · 第 ${h.round} 局`;
    } catch {
      document.getElementById('serverStatus').innerHTML = `<span class="dot dot-red"></span>服务连接异常`;
    }
    try {
      const info = await CN.api('/api/public/links');
      const capUrl = info.captainCommonUrl;
      document.getElementById('lanUrlText').textContent = capUrl;
      document.getElementById('linkRedCap').href = `${B}/captain?team=red`;
      document.getElementById('linkBlueCap').href = `${B}/captain?team=blue`;
      document.getElementById('linkCap').href = `${B}/captain`;
      document.getElementById('linkGreenCap').href = `${B}/captain?team=green`;
      document.getElementById('linkGreenCap').classList.toggle('hidden', !(info.teams || []).includes('green'));
      document.getElementById('captainEntryButtons').classList.toggle('has-three', (info.teams || []).includes('green'));
      document.getElementById('captainRoleBadge').textContent = `${(info.teams || ['red', 'blue']).length} 队队长专用`;
      document.getElementById('linkOperative').href = `${B}/operative`;
      document.getElementById('linkScreen').href = `${B}/screen`;
      document.getElementById('linkConsole').href = `${B}/console`;

      const allBox = document.getElementById('allLanLinks');
      allBox.innerHTML = '';
      for (const l of info.lanUrls || []) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-outline btn-xs mono';
        b.textContent = `${l.ip} (${l.name})`;
        b.title = '点击复制该网卡地址';
        b.addEventListener('click', async () => {
          const interfaceCapUrl = `${l.url}/captain`;
          const ok = await CN.copyText(interfaceCapUrl);
          CN.toast(ok ? `已复制队长入口：${interfaceCapUrl}` : `请手动复制：${interfaceCapUrl}`, ok ? 'ok' : 'warn');
        });
        allBox.appendChild(b);
      }
    } catch (e) {
      document.getElementById('lanUrlHint').textContent = `获取地址失败：${e.message}`;
    }
  }

  document.getElementById('btnCopyScreen').addEventListener('click', async () => {
    const url = `${location.origin}${B}/screen`;
    const ok = await CN.copyText(url);
    CN.toast(ok ? `已复制投影大屏地址：${url}` : `请手动复制：${url}`, ok ? 'ok' : 'warn');
  });

  document.getElementById('btnRules').addEventListener('click', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="notice-box notice-info mb12">本项目复刻 <a href="https://codenames.game/" target="_blank" rel="noopener">codenames.game</a> 经典对抗规则（非官方产品，仅供本地聚会娱乐）。</div>
      <p><b>1. 目标（经典两队）：</b>红蓝两队对抗。先手队有 9 个己方特工词，后手队有 8 个；另有 7 个平民和 1 个刺客。</p>
      <p><b>三队同场（自定义规则）：</b>先手队有 8 个己方特工词，其余两队各 7 个；另有 2 个平民和 1 个刺客。三队按红 → 蓝 → 绿轮流行动；触发刺客的队伍退出本局，其余两队继续，盖回刺客牌可恢复该队资格。</p>
      <p><b>2. 密钥卡：</b>经典模式两位队长、三队模式三位队长都能通过各自队伍的 PIN 查看完整的 25 格身份分布。队员只看投影仪，看不到未翻牌的颜色。</p>
      <p><b>3. 给线索：</b>每回合轮到的一方队长在手机上输入「一个线索词 + 一个数字」（例如 <code>水果 2</code>），点击发布后会同步到投影仪。线索不能与场上<b>尚未翻开</b>的词完全相同。</p>
      <p><b>4. 队员猜词与翻牌：</b>队员大声讨论（队长手机可点卡牌给本队打讨论标记到投影）。由电脑控制台主持人、已开启手机翻牌的队长或本队普通队员翻牌：</p>
      <ul>
        <li>翻到<b>己方特工</b>：可以继续猜，默认最多可猜「数字 + 1」次（可在后台关闭 +1），也可主动结束回合。</li>
        <li>翻到<b>平民</b>或<b>对方特工</b>：立即结束回合换人（翻对方特工还会帮对方得分！）。</li>
        <li>翻到<b>刺客</b>：经典模式游戏立即结束，触发队判负、对方获胜；三队模式只淘汰触发队，其余两队继续。</li>
        <li>任意一队所有特工词都被翻开：该队立即获胜（哪怕是对方回合帮翻的最后一张）。</li>
      </ul>
      <p><b>5. 卡面角色：</b>色盲辅助符号：红 ●、蓝 ▲、绿 ◆、平民 ■、刺客 ✕（控制台可开关，投影与队长手机均生效）。</p>
      <div class="mt12 muted small">官方参考：<a href="https://codenames.game/faq" target="_blank" rel="noopener">codenames.game/faq</a></div>`;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `<div class="modal modal-lg" role="dialog" aria-modal="true"><div class="modal-head"><span>玩法规则速查</span><button class="btn btn-ghost btn-sm" data-close>关闭 ✕</button></div><div class="modal-body"></div><div class="modal-foot"><button class="btn btn-primary" data-close>明白了</button></div></div>`;
    backdrop.querySelector('.modal-body').appendChild(wrap);
    backdrop.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => backdrop.remove()));
    backdrop.addEventListener('click', e => { if (e.target === backdrop) backdrop.remove(); });
    document.body.appendChild(backdrop);
    backdrop.querySelector('[data-close]').focus();
  });

  document.getElementById('btnHelpSetup').addEventListener('click', () => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal modal-lg" role="dialog" aria-modal="true">
        <div class="modal-head"><span>电脑 + 投影仪 + 手机接入流程</span><button class="btn btn-ghost btn-sm" data-close>✕</button></div>
        <div class="modal-body">
          <ol style="padding-left:20px;margin:0;line-height:1.8;">
            <li><b>电脑与投影仪设扩展屏：</b>Windows 按 <kbd>Win</kbd>+<kbd>P</kbd> 选择「扩展」（不要选复制）。确认投影已识别为第二块屏。</li>
            <li><b>打开电脑控制台：</b>点击「打开电脑控制台」。这是主持人的主控屏，放在电脑显示器上。</li>
            <li><b>打开投影大屏：</b>点击「打开投影仪大屏」，会新开一个浏览器窗口。按住窗口顶部拖到投影仪屏幕上（或按 <kbd>Win</kbd>+<kbd>Shift</kbd>+<kbd>→</kbd> 直接把当前窗口移到另一块屏），再按 <kbd>F11</kbd> 全屏。</li>
            <li><b>各队队长手机连同一 Wi-Fi：</b>在手机浏览器输入控制台显示的队长入口地址，选择当前牌局的队伍（经典两队或三队同场），再输入各自的 4 位数字 PIN。普通队员无需 PIN，打开队员入口选择队伍并填写行动代号即可。PIN 在控制台与服务器启动窗口里都能看到。</li>
            <li><b>正式开始：</b>确认控制台右上角红、蓝队长的在线圆点都变绿。由先手的队长在手机上输入线索并发布，队员看投影讨论，主持人或已接入的队员上报猜词。</li>
            <li><b>外网/端口映射访问：</b>如果在路由器做了端口映射，把外部端口映射到电脑的内网端口（默认 8080），并在控制台「规则显示」中填写外部可访问地址（如 <code>http://域名:外部端口</code>）。队长入口与复制链接会自动使用该地址。</li>
          </ol>
        </div>
        <div class="modal-foot"><button class="btn btn-primary" data-close>知道了</button></div>
      </div>`;
    backdrop.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => backdrop.remove()));
    backdrop.addEventListener('click', e => { if (e.target === backdrop) backdrop.remove(); });
    document.body.appendChild(backdrop);
    backdrop.querySelector('[data-close]').focus();
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const overlays = document.querySelectorAll('.modal-backdrop');
    if (overlays.length) overlays[overlays.length - 1].remove();
  });

  load();
})();
