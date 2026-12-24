'use strict';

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
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  throw new Error('未找到系统 Chrome / Edge，请设置 CHROME_PATH');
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
      greenPassword: '7903',
      hostPassword: '998877'
    }
  });
  await app.start(0);
  const base = `http://127.0.0.1:${app.port}`;
  const shotDir = path.join(__dirname, '..', 'docs', 'screenshots');
  fs.mkdirSync(shotDir, { recursive: true });
  const browser = await chromium.launch({
    executablePath: findBrowserExecutable(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });

  const pageErrors = [];
  const badResponses = [];
  const contexts = [];
  const requestCounts = {};
  const shot = (page, name) => page.screenshot({ path: path.join(shotDir, name), fullPage: false });
  const step = message => console.log(`▶ ${message}`);
  const teamName = id => id === 'red' ? '红队' : id === 'blue' ? '蓝队' : '绿队';

  function watchPage(page, label) {
    requestCounts[label] = 0;
    page.on('request', () => { requestCounts[label] += 1; });
    page.on('pageerror', error => pageErrors.push(`[${label}] pageerror: ${error.message}`));
    page.on('console', message => {
      if (message.type() === 'error' && !message.text().includes('Failed to load resource')) {
        pageErrors.push(`[${label}] console.error: ${message.text()}`);
      }
    });
    page.on('response', response => {
      if (response.status() >= 500 || response.status() === 404) badResponses.push(`[${label}] HTTP ${response.status()} ${response.url()}`);
    });
  }

  async function makeContext(options, label) {
    const context = await browser.newContext(options);
    contexts.push(context);
    const page = await context.newPage();
    watchPage(page, label);
    return { context, page };
  }

  async function hostAction(type, params = {}) {
    const response = await host.context.request.post(`${base}/api/host/action`, { data: { type, ...params } });
    assert.equal(response.status(), 200, `${type}: ${await response.text()}`);
    return response.json();
  }

  async function joinOperative(page, id, name) {
    await page.goto(`${base}/operative?team=${id}`);
    await page.locator('#opJoinView').waitFor({ state: 'visible' });
    await page.click(`[data-op-team="${id}"]`);
    await page.fill('#opNameInput', name);
    await page.click('#btnOpJoin');
    await page.locator('#opMainView').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#opBoard .cn-card').count(), 25);
    assert.equal(await page.locator('#opBoard .cn-card.c-red, #opBoard .cn-card.c-blue, #opBoard .cn-card.c-green, #opBoard .cn-card.c-assassin').count(), 0);
  }

  async function operativeGuess(page, index) {
    await page.locator('#opBoard.is-armed').waitFor({ state: 'visible' });
    await page.click(`#opBoard .cn-card[data-index="${index}"]`);
    await page.locator('#opConfirmBar').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#opConfirmBar .card-role-badge').count(), 0, '确认前不得显示身份');
    await page.click('#btnOpConfirm');
    await page.locator('#opConfirmBar').waitFor({ state: 'hidden' });
  }

  const host = await makeContext({ viewport: { width: 1600, height: 1000 } }, 'console');
  const screen = await makeContext({ viewport: { width: 1920, height: 1080 } }, 'screen');
  const red = await makeContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'captain-red');
  const blue = await makeContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'captain-blue');
  const operative = await makeContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'operative');
  const green = await makeContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'captain-green');
  const greenOp = await makeContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'operative-green');

  try {
    step('1. 导航页、PIN 入口、弹窗键盘操作与 375/768/1024/1440 响应式');
    const portal = await host.context.newPage();
    watchPage(portal, 'portal');
    await portal.goto(base + '/');
    await portal.waitForFunction(() => document.getElementById('serverStatus').textContent.includes('本地服务运行正常'));
    assert.equal(await portal.locator('.qr-box, #commonQr').count(), 0);
    assert.equal(await portal.locator('#linkOperative').isVisible(), true);
    await portal.click('#btnRules');
    await portal.locator('.modal-backdrop').waitFor({ state: 'visible' });
    await portal.keyboard.press('Escape');
    await portal.locator('.modal-backdrop').waitFor({ state: 'hidden' });
    await portal.click('#btnHelpSetup');
    await portal.locator('.modal-backdrop').waitFor({ state: 'visible' });
    await portal.keyboard.press('Escape');
    for (const width of [375, 768, 1024, 1440]) {
      await portal.setViewportSize({ width, height: 900 });
      assert.equal(await portal.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `导航页 ${width}px 横向溢出`);
      if (width === 375) await shot(portal, '00-portal-mobile.png');
      if (width === 1440) await shot(portal, '00-portal-desktop.png');
    }
    await portal.close();

    step('2. 控制台自动登录、词包、像素界面与桌面溢出检查');
    await host.page.goto(`${base}/console?key=${app.config.hostKey}`);
    await host.page.locator('#hostApp').waitFor({ state: 'visible' });
    await host.page.waitForFunction(() => document.querySelectorAll('#packList .pack-item').length >= 12);
    assert.equal((await host.page.locator('#pwTextRed').textContent()).trim(), '••••');
    assert.equal(await host.page.locator('#greenPinPanel').isVisible(), false);
    assert.equal(await host.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await shot(host.page, '01-console-packs.png');
    await host.page.click('.stab[data-tab="debug"]');
    await host.page.locator('#auditList .audit-item').first().waitFor({ state: 'visible' });
    assert.ok(await host.page.locator('#auditList .audit-item').count() > 0, '首次进入调试页签即应显示审计日志');
    await host.page.click('.stab[data-tab="packs"]');

    step('3. 经典投影只渲染公开信息');
    await screen.page.goto(base + '/screen');
    await screen.page.waitForSelector('#board .cn-card');
    assert.equal(await screen.page.locator('#board .cn-card').count(), 25);
    assert.equal(await screen.page.locator('#board .cn-card.c-red, #board .cn-card.c-blue, #board .cn-card.c-green, #board .cn-card.c-assassin').count(), 0);
    assert.equal(await screen.page.locator('#greenBoard').isVisible(), false);

    step('4. 红蓝队长错误 PIN 拒绝、正确 PIN 解锁，普通队员无 PIN 接入');
    await red.page.goto(`${base}/captain?team=red`);
    await red.page.locator('#loginView').waitFor({ state: 'visible' });
    await red.page.fill('#capPassword', '0000');
    await red.page.click('#btnLogin');
    await red.page.locator('#loginError').waitFor({ state: 'visible' });
    await shot(red.page, '05-captain-login.png');
    await red.page.fill('#capPassword', '1357');
    await red.page.click('#btnLogin');
    await red.page.locator('#mainView').waitFor({ state: 'visible' });
    assert.equal(await red.page.locator('#capBoard .cn-card').count(), 25);
    await blue.page.goto(`${base}/captain?team=blue`);
    await blue.page.fill('#capPassword', '2468');
    await blue.page.click('#btnLogin');
    await blue.page.locator('#mainView').waitFor({ state: 'visible' });

    const startTeam = app.service.game.turn;
    const activeCaptain = startTeam === 'red' ? red.page : blue.page;
    const ownKeyCard = app.service.game.cards.find(card => card.role === startTeam);
    const ownKeyLabel = await activeCaptain.locator(`#capBoard .cn-card[data-index="${ownKeyCard.index}"]`).getAttribute('aria-label');
    assert.ok(ownKeyLabel.includes(ownKeyCard.word) && ownKeyLabel.includes('我方特工'), '队长卡牌的可访问名称应包含阵营');
    await host.page.click('#btnQuickCb');
    await activeCaptain.waitForFunction(() => document.querySelectorAll('#capBoard .card-cb').length === 25);
    await host.page.click('#btnQuickCb');
    await activeCaptain.waitForFunction(() => document.querySelectorAll('#capBoard .card-cb').length === 0);
    await joinOperative(operative.page, startTeam, '夜莺');
    await host.page.waitForFunction(() => document.getElementById('hdrRedCap').textContent.includes('在线') && document.getElementById('hdrBlueCap').textContent.includes('在线'));
    await host.page.click('#btnQuickOpReveal');
    await host.page.waitForFunction(() => document.getElementById('btnQuickOpReveal').textContent.includes('关'));
    await host.page.click('#btnQuickOpReveal');
    await host.page.waitForFunction(() => document.getElementById('btnQuickOpReveal').textContent.includes('开'));
    await activeCaptain.waitForTimeout(200);
    await shot(activeCaptain, '06-captain-key.png');

    step('5. 队长发线索，队员上报后自动翻牌、像素命中特效与分类音效');
    const boardWords = app.service.game.cards.map(card => card.word);
    const clueWord = ['星际穿越', '量子纠缠', '热带雨林'].find(word => !boardWords.some(card => card.includes(word) || word.includes(card))) || '深海信号';
    await activeCaptain.fill('#clueWordInput', clueWord);
    await activeCaptain.click('#numChips .num-chip[data-val="2"]');
    await activeCaptain.click('#btnSubmitClue');
    await screen.page.waitForFunction(word => document.getElementById('clueMain').textContent.includes(word), clueWord);
    await screen.page.evaluate(() => {
      window.__playedSounds = [];
      CN.SoundFX.onPlay(name => window.__playedSounds.push(name));
    });
    const ownCard = app.service.game.cards.find(card => !card.revealed && card.role === startTeam);
    await operativeGuess(operative.page, ownCard.index);
    await screen.page.waitForSelector(`#board .cn-card[data-index="${ownCard.index}"].is-revealed.c-${startTeam}`);
    await screen.page.locator('#outcomeFx.fx-hit.is-active').waitFor({ state: 'visible' });
    assert.ok(await screen.page.evaluate(() => window.__playedSounds.includes('correct')));
    await shot(screen.page, '09-screen-operative-hit.png');
    await shot(operative.page, '10-operative-result.png');
    await operative.page.locator('#opResult').waitFor({ state: 'visible' });
    assert.equal(await operative.page.locator('#opBoard .cn-card:not(.is-revealed).c-red, #opBoard .cn-card:not(.is-revealed).c-blue, #opBoard .cn-card:not(.is-revealed).c-green, #opBoard .cn-card:not(.is-revealed).c-assassin').count(), 0);

    step('6. 撤销、讨论标签、控制台翻牌与 Toast 撤销');
    await host.page.click('#btnUndo');
    await screen.page.waitForSelector(`#board .cn-card[data-index="${ownCard.index}"]:not(.is-revealed)`);
    await operative.page.locator('#opResult').waitFor({ state: 'hidden' });
    assert.equal((await operative.page.locator('#opResult').textContent()).trim(), '', '撤销后队员结果条应清空');
    const tagCard = app.service.game.cards.find(card => !card.revealed && card.index !== ownCard.index);
    await activeCaptain.click(`#capBoard .cn-card[data-index="${tagCard.index}"]`);
    await screen.page.waitForSelector(`#board .cn-card[data-index="${tagCard.index}"] .tag-pill`);
    assert.equal(await screen.page.locator(`#board .cn-card[data-index="${tagCard.index}"].is-revealed`).count(), 0);
    await host.page.click(`#hostBoard .cn-card[data-index="${ownCard.index}"]`);
    await screen.page.waitForSelector(`#board .cn-card[data-index="${ownCard.index}"].is-revealed`);
    await host.page.waitForTimeout(1200);
    await shot(host.page, '02-console-board.png');
    await shot(screen.page, '03-screen-playing.png');
    await host.page.waitForSelector('#toastRoot .toast button');
    await host.page.click('#toastRoot .toast button');
    await screen.page.waitForSelector(`#board .cn-card[data-index="${ownCard.index}"]:not(.is-revealed)`);
    await host.page.click(`#hostBoard .cn-card[data-index="${ownCard.index}"]`);
    await screen.page.waitForSelector(`#board .cn-card[data-index="${ownCard.index}"].is-revealed`);

    step('7. 队长手机翻牌二次确认和改底牌防泄密');
    await host.page.click('#btnQuickCapReveal');
    await activeCaptain.waitForFunction(() => document.getElementById('guessModeHint').textContent.includes('手机翻牌已开启'));
    const mobileTarget = app.service.game.cards.find(card => !card.revealed && card.role === startTeam);
    await activeCaptain.click(`#capBoard .cn-card[data-index="${mobileTarget.index}"]`);
    await activeCaptain.locator('#confirmBar').waitFor({ state: 'visible' });
    assert.equal(await screen.page.locator(`#board .cn-card[data-index="${mobileTarget.index}"].is-revealed`).count(), 0);
    await host.page.click('#btnTogglePause');
    await activeCaptain.locator('#confirmBar').waitFor({ state: 'hidden', timeout: 6000 });
    await host.page.click('#btnTogglePause');
    await activeCaptain.locator('#ccGuess').waitFor({ state: 'visible' });
    await activeCaptain.click(`#capBoard .cn-card[data-index="${mobileTarget.index}"]`);
    await activeCaptain.locator('#confirmBar').waitFor({ state: 'visible' });
    await activeCaptain.click('#btnConfirmReveal');
    await screen.page.waitForSelector(`#board .cn-card[data-index="${mobileTarget.index}"].is-revealed`);
    await host.page.click('#btnQuickCapReveal');
    await host.page.click('[data-bmode="editRole"]');
    assert.equal(await host.page.locator('#hostBoard .mp-green').count(), 0, '经典模式改色不提供绿队身份');
    const editCard = app.service.game.cards.find(card => !card.revealed);
    await host.page.click(`.cn-card[data-index="${editCard.index}"] .mp-assassin`);
    await host.page.waitForTimeout(250);
    assert.equal(await screen.page.locator(`#board .cn-card[data-index="${editCard.index}"].c-assassin`).count(), 0);
    await host.page.click('#btnUndo');
    await host.page.click('[data-bmode="reveal"]');

    step('8. 修改蓝队 PIN 踢下线，红队与队员会话不受影响');
    await host.page.click('.stab[data-tab="links"]');
    await host.page.click('#btnInviteModal');
    await host.page.locator('.access-modal').waitFor({ state: 'visible' });
    assert.equal(await host.page.locator('.access-modal .qr-box').count(), 0);
    assert.equal((await host.page.locator('.access-modal [data-pin="red"]').textContent()).trim(), '••••');
    await host.page.keyboard.press('Escape');
    await host.page.locator('.access-modal').waitFor({ state: 'hidden' });
    await shot(host.page, '04-console-links.png');
    await host.page.fill('#newPwBlue', '9753');
    await host.page.click('#btnChangePwBlue');
    await blue.page.locator('#loginView').waitFor({ state: 'visible', timeout: 6000 });
    assert.equal(await blue.page.locator('#capBoard .cn-card').count(), 0);
    assert.equal(await red.page.locator('#mainView').isVisible(), true);
    assert.equal(await operative.page.locator('#opMainView').isVisible(), true);
    await blue.page.fill('#capPassword', '9753');
    await blue.page.click('#btnLogin');
    await blue.page.locator('#mainView').waitFor({ state: 'visible' });

    step('9. 平民、对方特工、刺客与胜利使用不同视觉和音效');
    await host.page.fill('#hostClueWord', '平民测试');
    await host.page.fill('#hostClueNum', '2');
    await host.page.click('#btnHostClueSubmit');
    const neutral = app.service.game.cards.find(card => !card.revealed && card.role === 'neutral');
    await host.page.evaluate(() => {
      window.__hostSounds = [];
      CN.SoundFX.onPlay(name => window.__hostSounds.push(name));
    });
    await host.page.click(`#hostBoard .cn-card[data-index="${neutral.index}"]`);
    await screen.page.locator('#outcomeFx.fx-neutral.is-active').waitFor({ state: 'visible' });
    assert.ok(await screen.page.evaluate(() => window.__playedSounds.includes('neutral')));
    await host.page.waitForFunction(() => window.__hostSounds.includes('neutral'));
    await screen.page.waitForTimeout(1100);
    const turnAfterNeutral = app.service.game.turn;
    await host.page.fill('#hostClueWord', '对方测试');
    await host.page.click('#btnHostClueSubmit');
    const opponent = app.service.game.cards.find(card => !card.revealed && ['red', 'blue'].includes(card.role) && card.role !== turnAfterNeutral);
    await host.page.evaluate(() => { window.__hostSounds = []; });
    await host.page.click(`#hostBoard .cn-card[data-index="${opponent.index}"]`);
    await screen.page.locator('#outcomeFx.fx-enemy.is-active').waitFor({ state: 'visible' });
    assert.ok(await screen.page.evaluate(() => window.__playedSounds.includes('wrong')));
    await host.page.waitForFunction(() => window.__hostSounds.includes('wrong'));
    assert.equal(await host.page.evaluate(() => window.__hostSounds.includes('correct')), false, '控制台翻对方牌不应播放己方命中音');
    await screen.page.waitForTimeout(1100);
    await host.page.fill('#hostClueWord', '终局线索');
    await host.page.click('#btnHostClueSubmit');
    const assassin = app.service.game.cards.find(card => card.role === 'assassin');
    const assassinActor = app.service.game.turn;
    await host.page.evaluate(() => { window.__hostSounds = []; });
    await host.page.click(`#hostBoard .cn-card[data-index="${assassin.index}"]`);
    await screen.page.waitForSelector('.clue-banner.is-over');
    await screen.page.locator('#outcomeFx.fx-assassin.is-active').waitFor({ state: 'visible' });
    await host.page.waitForFunction(() => window.__hostSounds.includes('assassin'));
    const assassinDetail = await screen.page.locator('#fxDetail').textContent();
    assert.ok(assassinDetail.includes(teamName(assassinActor)) && assassinDetail.includes(assassin.word));
    assert.equal(await screen.page.locator('#board .cn-card.c-red, #board .cn-card.c-blue, #board .cn-card.c-neutral, #board .cn-card.c-assassin').count(), 25);
    await shot(screen.page, '11-screen-assassin-fx.png');
    await screen.page.waitForTimeout(1900);
    await shot(screen.page, '07-screen-gameover.png');
    await activeCaptain.waitForFunction(() => !document.getElementById('ccOver').classList.contains('hidden'));
    await shot(activeCaptain, '08-captain-gameover.png');

    step('10. 新局重置与备份不泄密');
    await host.page.click('#btnQuickNew');
    await screen.page.waitForFunction(() => !document.querySelector('.clue-banner').classList.contains('is-over'));
    assert.equal(await screen.page.locator('#board .cn-card.c-red, #board .cn-card.c-blue, #board .cn-card.c-neutral, #board .cn-card.c-assassin').count(), 0);
    const unauthBackup = await screen.context.request.get(`${base}/api/host/backup`);
    assert.equal(unauthBackup.status(), 401);
    const authBackup = await host.context.request.get(`${base}/api/host/backup`);
    const backupText = await authBackup.text();
    assert.equal(authBackup.status(), 200);
    assert.equal(backupText.includes(app.config.hostKey), false);
    assert.equal(JSON.parse(backupText).game.cards.length, 25);

    step('11. 三队模式：绿队 PIN、绿队队员上报、刺客单队出局与投影三队布局');
    await host.page.click('[data-team-mode="triad"]');
    await host.page.waitForFunction(() => document.querySelector('[data-team-mode="triad"]').classList.contains('active'));
    await host.page.click('#btnQuickNew');
    await screen.page.locator('#greenBoard').waitFor({ state: 'visible' });
    const newRoundClues = await screen.page.locator('#clueSide').textContent();
    assert.equal(newRoundClues.includes('对方测试') || newRoundClues.includes('终局线索'), false, '新局不得混入旧局最近线索');
    assert.deepEqual(app.service.game.teams, ['red', 'blue', 'green']);
    assert.equal(app.service.game.cards.filter(card => card.role === 'neutral').length, 2);
    await host.page.click('[data-bmode="editRole"]');
    assert.equal(await host.page.locator('#hostBoard .mp-green').count(), 25, '三队模式每张未翻牌都应提供绿队改色按钮');
    await host.page.click('[data-bmode="reveal"]');
    await green.page.goto(`${base}/captain?team=green`);
    await green.page.locator('#loginView').waitFor({ state: 'visible' });
    assert.equal(await green.page.locator('#pickGreen').isVisible(), true);
    await green.page.fill('#capPassword', '7903');
    await green.page.click('#btnLogin');
    await green.page.locator('#mainView').waitFor({ state: 'visible' });
    await joinOperative(greenOp.page, 'green', '青苔');
    await hostAction('forceTurn', { team: 'green' });
    await hostAction('giveClue', { word: '绿队密报', number: 2, team: 'green', force: true });
    const greenOwn = app.service.game.cards.find(card => !card.revealed && card.role === 'green');
    await operativeGuess(greenOp.page, greenOwn.index);
    await screen.page.locator(`#board .cn-card[data-index="${greenOwn.index}"].c-green`).waitFor({ state: 'visible' });
    const triadAssassin = app.service.game.cards.find(card => card.role === 'assassin');
    await operativeGuess(greenOp.page, triadAssassin.index);
    await screen.page.locator('#greenBoard.is-eliminated').waitFor({ state: 'visible' });
    await screen.page.locator('#outcomeFx.fx-assassin.is-active').waitFor({ state: 'visible' });
    assert.equal(app.service.game.phase, 'playing');
    assert.deepEqual(app.service.game.eliminatedTeams, ['green']);
    await shot(screen.page, '12-screen-triad-elimination.png');
    await screen.page.waitForTimeout(1900);
    await shot(screen.page, '13-screen-triad.png');

    step('12. 切回两队后绿队会话失效，全部页面零脚本错误、零 404/500');
    await host.page.click('[data-team-mode="classic"]');
    await host.page.waitForFunction(() => document.querySelector('[data-team-mode="classic"]').classList.contains('active'));
    await host.page.click('#btnQuickNew');
    await green.page.locator('#loginView').waitFor({ state: 'visible', timeout: 6000 });
    await greenOp.page.locator('#opJoinView').waitFor({ state: 'visible', timeout: 6000 });
    for (const [id, page] of [['captain', red.page], ['operative', operative.page]]) {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${id} 手机横向溢出`);
    }
    assert.deepEqual(pageErrors, [], pageErrors.join('\n'));
    assert.deepEqual(badResponses, [], badResponses.join('\n'));
    console.log('\n✅ 多角色浏览器 E2E 全部通过');
    console.log(`   请求计数：${JSON.stringify(requestCounts)}`);
    console.log(`   截图目录：${shotDir}`);
  } finally {
    for (const context of contexts) { try { await context.close(); } catch { /* ignore */ } }
    await browser.close();
    await app.stop();
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch(error => {
  console.error('E2E 失败：', error);
  process.exit(1);
});
