'use strict';

/**
 * 多设备真实浏览器端到端测试（使用系统 Chrome / Edge，不下载 Playwright 浏览器）。
 *
 * 准备：npm install 后会安装 devDependency playwright-core（纯驱动库）。
 * 运行：npm run test:e2e
 *
 * 会启动 4 个完全隔离 Cookie/存储的浏览器上下文模拟：电脑控制台、投影仪大屏、红队手机、蓝队手机。
 * 测试结束后自动清理临时目录，不影响本机 config.json 和正式存档。
 * 截图输出到 docs/screenshots/（密码均保持掩码，可安全用于 README 展示）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { createApp } = require('../server');

function findBrowserExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error('未找到系统 Chrome / Edge，请设置环境变量 CHROME_PATH 指定浏览器路径');
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codenames-e2e-'));
  fs.cpSync(path.join(__dirname, '..', 'data', 'words'), path.join(tmpRoot, 'data', 'words'), { recursive: true });
  fs.cpSync(path.join(__dirname, '..', 'public'), path.join(tmpRoot, 'public'), { recursive: true });

  const app = createApp({
    rootDir: tmpRoot,
    persistState: false,
    configOverride: {
      port: 0,
      host: '127.0.0.1',
      openBrowser: false,
      persistState: false,
      redPassword: '1357',
      bluePassword: '2468',
      hostPassword: '998877'
    }
  });
  await app.start(0);
  const base = `http://127.0.0.1:${app.port}`;

  const shotDir = path.join(__dirname, '..', 'docs', 'screenshots');
  fs.mkdirSync(shotDir, { recursive: true });

  const execPath = findBrowserExecutable();
  const browser = await chromium.launch({
    executablePath: execPath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });

  const pageErrors = [];
  const badResponses = [];
  const contexts = [];
  function watchPage(page, label) {
    page.on('pageerror', err => pageErrors.push(`[${label}] pageerror: ${err.message}`));
    page.on('console', msg => {
      // 预期的 401 鉴权拒绝会被 Chromium 自动打印为 "Failed to load resource"，不计入应用错误
      if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) {
        pageErrors.push(`[${label}] console.error: ${msg.text()}`);
      }
    });
    page.on('response', res => {
      if (res.status() >= 500 || res.status() === 404) {
        badResponses.push(`[${label}] HTTP ${res.status()} ${res.url()}`);
      }
    });
  }

  async function makeCtx(opts, label) {
    const ctx = await browser.newContext(opts);
    contexts.push(ctx);
    return ctx;
  }

  function step(msg) {
    console.log(`▶ ${msg}`);
  }

  try {
    const hostCtx = await makeCtx({ viewport: { width: 1600, height: 1000 } }, 'host');
    const screenCtx = await makeCtx({ viewport: { width: 1920, height: 1080 } }, 'screen');
    const redCtx = await makeCtx({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'red');
    const blueCtx = await makeCtx({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'blue');

    const portalPage = await hostCtx.newPage();
    watchPage(portalPage, 'portal');
    const hostPage = await hostCtx.newPage();
    watchPage(hostPage, 'host');
    const screenPage = await screenCtx.newPage();
    watchPage(screenPage, 'screen');
    const redPage = await redCtx.newPage();
    watchPage(redPage, 'red');
    const bluePage = await blueCtx.newPage();
    watchPage(bluePage, 'blue');

    // 1. 入口导航页
    step('1. 入口导航页加载与二维码渲染');
    await portalPage.goto(base + '/');
    await portalPage.waitForFunction(() => document.getElementById('serverStatus').textContent.includes('本地服务运行正常'));
    assert.equal(await portalPage.locator('#commonQr svg').count(), 1);
    await portalPage.close();

    // 2. 控制台 ?key= 自动登录
    step('2. 控制台 ?key= 免密登录，密码默认掩码');
    await hostPage.goto(`${base}/console?key=${app.config.hostKey}`);
    await hostPage.locator('#hostApp').waitFor({ state: 'visible' });
    await hostPage.waitForFunction(() => document.querySelectorAll('#packList .pack-item').length >= 12);
    assert.equal((await hostPage.locator('#pwTextRed').textContent()).trim(), '••••');
    assert.equal((await hostPage.locator('#pwTextHost').textContent()).trim(), '••••••');
    assert.equal(await hostPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, '控制台 1600 宽无横向溢出');
    await hostPage.screenshot({ path: path.join(shotDir, '01-console-packs.png') });

    // 3. 投影大屏防泄密
    step('3. 投影仪初始渲染：25 张牌全部无身份颜色类名');
    await screenPage.goto(base + '/screen');
    await screenPage.waitForSelector('#board .cn-card');
    assert.equal(await screenPage.locator('#board .cn-card').count(), 25);
    assert.equal(await screenPage.locator('#board .cn-card.c-red, #board .cn-card.c-blue, #board .cn-card.c-neutral, #board .cn-card.c-assassin').count(), 0);
    assert.equal(await screenPage.locator('#board .card-role-badge.rb-red, #board .card-role-badge.rb-blue, #board .card-role-badge.rb-assassin').count(), 0);

    // 4. 两台手机密码登录
    step('4. 红蓝两台手机分别登录：错密码拒绝 → 对密码解锁完整密钥卡');
    await redPage.goto(`${base}/captain?team=red`);
    await redPage.locator('#loginView').waitFor({ state: 'visible' });
    assert.equal(await redPage.locator('#pickRed.active').count(), 1);
    await redPage.fill('#capPassword', '0000');
    await redPage.click('#btnLogin');
    await redPage.locator('#loginError').waitFor({ state: 'visible' });
    await redPage.screenshot({ path: path.join(shotDir, '05-captain-login.png') });
    await redPage.fill('#capPassword', '1357');
    await redPage.click('#btnLogin');
    await redPage.locator('#mainView').waitFor({ state: 'visible' });
    assert.equal(await redPage.locator('#capBoard .cn-card').count(), 25);
    const badgeTexts = await redPage.locator('#capBoard .card-role-badge').allTextContents();
    assert.ok(badgeTexts.includes('我方') && badgeTexts.includes('刺客'));

    await bluePage.goto(`${base}/captain?team=blue`);
    await bluePage.locator('#loginView').waitFor({ state: 'visible' });
    await bluePage.fill('#capPassword', '2468');
    await bluePage.click('#btnLogin');
    await bluePage.locator('#mainView').waitFor({ state: 'visible' });

    // 控制台顶部应看到两位队长在线
    await hostPage.waitForFunction(() => {
      const r = document.getElementById('hdrRedCap').textContent;
      const b = document.getElementById('hdrBlueCap').textContent;
      return r.includes('在线') && b.includes('在线');
    }, null, { timeout: 6000 });
    step('   ✓ 控制台检测到红、蓝两队手机均已上线');

    const startTeam = app.service.game.turn;
    const activePage = startTeam === 'red' ? redPage : bluePage;
    const passivePage = startTeam === 'red' ? bluePage : redPage;
    const otherTeam = startTeam === 'red' ? 'blue' : 'red';
    await activePage.waitForTimeout(250);
    await activePage.screenshot({ path: path.join(shotDir, '06-captain-key.png') });

    // 5. 先手队长发线索 → 投影仪同步显示 → 非当前回合手机不能操作
    step(`5. ${startTeam} 队队长手机发布线索并实时同步到投影`);
    await passivePage.waitForFunction(() => document.getElementById('btnEndTurn').disabled === true);
    const boardWords = app.service.game.cards.map(c => c.word);
    const clueCandidates = ['星际穿越', '量子纠缠', '热带雨林', '文艺复兴'];
    const clueWord = clueCandidates.find(w => !boardWords.some(bw => bw.includes(w) || w.includes(bw))) || '星际穿越';

    await activePage.fill('#clueWordInput', clueWord);
    await activePage.click('#numChips .num-chip[data-val="2"]');
    await activePage.click('#btnSubmitClue');
    await screenPage.waitForFunction(w => document.getElementById('clueMain').textContent.includes(w), clueWord, { timeout: 5000 });
    await activePage.locator('#ccGuess').waitFor({ state: 'visible' });
    assert.equal(await activePage.inputValue('#clueWordInput'), '', '发布成功后输入框已清空');
    assert.equal(await screenPage.locator('#timerBox.is-running').count(), 1, '发布线索后倒计时自动启动');

    // 6. 手机打讨论标签 → 投影显示标签但牌不翻开
    step('6. 队长手机点牌打讨论标记：投影显示标签且不翻牌');
    const unrevealedTagCard = app.service.game.cards.find(c => !c.revealed);
    await activePage.click(`#capBoard .cn-card[data-index="${unrevealedTagCard.index}"]`);
    await screenPage.waitForSelector(`#board .cn-card[data-index="${unrevealedTagCard.index}"] .tag-pill`, { timeout: 5000 });
    assert.equal(await screenPage.locator(`#board .cn-card[data-index="${unrevealedTagCard.index}"].is-revealed`).count(), 0, '打标签不会翻开牌');

    // 7. 电脑控制台翻牌与 Toast 撤销
    step('7. 电脑控制台翻牌 → 投影翻开对应颜色 → Toast 一键撤销 → 再翻开');
    const ownCard = app.service.game.cards.find(c => !c.revealed && c.role === startTeam && c.index !== unrevealedTagCard.index);
    await hostPage.click(`#hostBoard .cn-card[data-index="${ownCard.index}"]`);
    await screenPage.waitForSelector(`#board .cn-card[data-index="${ownCard.index}"].is-revealed.c-${startTeam}`, { timeout: 5000 });
    // 其余未翻牌仍然无颜色类
    const leakedCount = await screenPage.evaluate(() =>
      [...document.querySelectorAll('#board .cn-card:not(.is-revealed)')].filter(el =>
        el.classList.contains('c-red') || el.classList.contains('c-blue') || el.classList.contains('c-assassin')
      ).length
    );
    assert.equal(leakedCount, 0, '有牌翻开后，其余未翻牌仍未泄露颜色');

    await hostPage.screenshot({ path: path.join(shotDir, '02-console-board.png') });
    await screenPage.waitForTimeout(600);
    await screenPage.screenshot({ path: path.join(shotDir, '03-screen-playing.png') });

    // 点击翻牌 Toast 上的撤销按钮
    await hostPage.waitForSelector('#toastRoot .toast button');
    await hostPage.click('#toastRoot .toast button');
    await screenPage.waitForSelector(`#board .cn-card[data-index="${ownCard.index}"]:not(.is-revealed)`, { timeout: 5000 });
    assert.equal(await screenPage.locator(`#board .cn-card[data-index="${ownCard.index}"].c-${startTeam}`).count(), 0);

    // 重新翻开，再测手机翻牌二次确认
    await hostPage.click(`#hostBoard .cn-card[data-index="${ownCard.index}"]`);
    await screenPage.waitForSelector(`#board .cn-card[data-index="${ownCard.index}"].is-revealed`, { timeout: 5000 });

    step('8. 后台开启手机翻牌：队长手机点牌先弹确认条，确认后投影才翻');
    await hostPage.click('#btnQuickCapReveal');
    await activePage.waitForFunction(() => document.getElementById('guessModeHint').textContent.includes('手机翻牌已开启'), null, { timeout: 5000 });
    const mobileRevTarget = app.service.game.cards.find(c => !c.revealed);
    await activePage.click(`#capBoard .cn-card[data-index="${mobileRevTarget.index}"]`);
    await activePage.locator('#confirmBar').waitFor({ state: 'visible' });
    // 确认条弹出但未确认前，投影绝对不能翻！
    await screenPage.waitForTimeout(300);
    assert.equal(await screenPage.locator(`#board .cn-card[data-index="${mobileRevTarget.index}"].is-revealed`).count(), 0, '未点确认前手机翻牌不得生效');
    await activePage.click('#btnConfirmReveal');
    await screenPage.waitForSelector(`#board .cn-card[data-index="${mobileRevTarget.index}"].is-revealed`, { timeout: 5000 });
    await hostPage.click('#btnQuickCapReveal');

    // 9. 调试改底牌不泄露到投影 + 撤销恢复
    step('9. 后台调试改底牌：投影未翻牌依然不泄露，撤销可恢复');
    await hostPage.click('[data-bmode="editRole"]');
    await hostPage.waitForSelector('#hostBoard .mp-btn');
    const editIdx = app.service.game.cards.find(c => !c.revealed).index;
    await hostPage.click(`.cn-card[data-index="${editIdx}"] .mp-assassin`);
    await hostPage.waitForTimeout(300);
    assert.equal(await screenPage.locator(`#board .cn-card[data-index="${editIdx}"].c-assassin`).count(), 0);
    await hostPage.click('#btnUndo');
    await hostPage.click('[data-bmode="reveal"]');

    // 10. 密码与联机页截图（确认密码掩码） + 修改蓝队密码踢下线
    step('10. 修改蓝队密码 → 蓝队手机被自动踢回登录页，红队不受影响');
    await hostPage.click('.stab[data-tab="links"]');
    assert.equal((await hostPage.locator('#pwTextRed').textContent()).trim(), '••••');
    assert.equal((await hostPage.locator('#pwTextBlue').textContent()).trim(), '••••');
    await hostPage.waitForTimeout(200);
    await hostPage.screenshot({ path: path.join(shotDir, '04-console-links.png') });

    await hostPage.fill('#newPwBlue', 'BlueNew999');
    await hostPage.click('#btnChangePwBlue');
    await bluePage.locator('#loginView').waitFor({ state: 'visible', timeout: 6000 });
    assert.equal(await bluePage.locator('#capBoard .cn-card').count(), 0, '被踢下线后手机 DOM 中不得残留任何密钥卡牌');
    await bluePage.waitForFunction(() => document.getElementById('loginError').textContent.includes('下线'), null, { timeout: 3000 });
    assert.equal(await redPage.locator('#mainView').isVisible(), true, '蓝队改密码不影响红队在线');
    // 蓝队用新密码重新登录恢复在线
    await bluePage.fill('#capPassword', 'BlueNew999');
    await bluePage.click('#btnLogin');
    await bluePage.locator('#mainView').waitFor({ state: 'visible', timeout: 5000 });

    // 11. 刺客结算与亮底复盘
    step('11. 误触刺客 → 对方获胜、投影亮出全部 25 张底牌并出现胜利横幅');
    await hostPage.fill('#hostClueWord', '终局线索');
    await hostPage.fill('#hostClueNum', '2');
    await hostPage.click('#btnHostClueSubmit');
    await screenPage.waitForFunction(() => document.getElementById('clueMain').textContent.includes('终局线索'), null, { timeout: 5000 });
    const assassinIdx = app.service.game.cards.find(c => c.role === 'assassin').index;
    await hostPage.click(`#hostBoard .cn-card[data-index="${assassinIdx}"]`);
    await screenPage.waitForSelector('.clue-banner.is-over', { timeout: 5000 });
    const coloredOnEnd = await screenPage.locator('#board .cn-card.c-red, #board .cn-card.c-blue, #board .cn-card.c-neutral, #board .cn-card.c-assassin').count();
    assert.equal(coloredOnEnd, 25, '结算后投影 25 张牌全部亮出身份');
    const winner = app.service.game.winner;
    const winnerName = winner === 'red' ? '红队获胜' : '蓝队获胜';
    assert.ok((await screenPage.locator('#clueMain').textContent()).includes(winnerName));
    await screenPage.waitForTimeout(1100);
    await screenPage.screenshot({ path: path.join(shotDir, '07-screen-gameover.png') });
    await activePage.waitForFunction(() => !document.getElementById('ccOver').classList.contains('hidden'), null, { timeout: 5000 });
    await activePage.screenshot({ path: path.join(shotDir, '08-captain-gameover.png') });

    // 12. 开新一局 → 投影恢复全隐藏，不留上一局颜色
    step('12. 开新一局：投影 25 张牌立即恢复全部未翻隐藏状态');
    await hostPage.click('#btnQuickNew');
    await screenPage.waitForFunction(() => !document.querySelector('.clue-banner').classList.contains('is-over'), null, { timeout: 5000 });
    assert.equal(await screenPage.locator('#board .cn-card.c-red, #board .cn-card.c-blue, #board .cn-card.c-neutral, #board .cn-card.c-assassin').count(), 0);

    // 13. 备份接口鉴权与内容
    step('13. 备份下载接口鉴权有效且不包含密码与控制台密钥');
    const unauthBackup = await screenCtx.request.get(`${base}/api/host/backup`);
    assert.equal(unauthBackup.status(), 401);
    const authBackup = await hostCtx.request.get(`${base}/api/host/backup`);
    assert.equal(authBackup.status(), 200);
    const bText = await authBackup.text();
    assert.ok(!bText.includes(app.config.hostKey));
    const bJson = JSON.parse(bText);
    assert.equal(bJson.game.cards.length, 25);
    assert.equal('passwords' in bJson.game.settings, false);
    void otherTeam;

    // 14. 检查四个上下文是否出现任何 JS 运行错误或 console.error
    step('14. 校验四个隔离浏览器上下文无 JS 异常、console.error、404 或 500');
    assert.deepEqual(pageErrors, [], `存在浏览器错误：\n${pageErrors.join('\n')}`);
    assert.deepEqual(badResponses, [], `存在 404/500 响应：\n${badResponses.join('\n')}`);

    console.log('\n✅ 浏览器端到端测试全部通过！');
    console.log(`   截图已保存到：${shotDir}`);
  } finally {
    for (const c of contexts) { try { await c.close(); } catch { /* ignore */ } }
    await browser.close();
    await app.stop();
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch(err => {
  console.error('E2E 失败：', err);
  process.exit(1);
});
