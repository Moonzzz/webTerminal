import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';

const E2E_SSH_HOST = process.env.WEBTERMINAL_E2E_SSH_HOST || '127.0.0.1';
const E2E_SSH_PORT = Number(process.env.WEBTERMINAL_E2E_SSH_PORT || 2022);
const E2E_SSH_USERNAME = process.env.WEBTERMINAL_E2E_SSH_USERNAME || 'mobile-e2e';
const E2E_SSH_PASSWORD = process.env.WEBTERMINAL_E2E_SSH_PASSWORD || 'mobile-e2e-password';
const E2E_AUTH_USERNAME = process.env.WEBTERMINAL_AUTH_USERNAME || 'admin';
const E2E_AUTH_PASSWORD = process.env.WEBTERMINAL_AUTH_PASSWORD || 'webTerminal';
const E2E_FIXTURE_URL = process.env.WEBTERMINAL_E2E_FIXTURE_URL || 'http://127.0.0.1:3201';

test.beforeEach(async ({ page }) => {
  await resetFixture();
  await openRuntimeTerminal(page);
});

test('mobile layout keeps toolbar below terminal without covering xterm', async ({ page }) => {
  const terminalBox = await getBox(page.locator('.terminal-container'));
  const toolbarBox = await getBox(page.locator('.mobile-terminal-bar'));
  const pageBox = await getBox(page.locator('.terminal-page'));

  expect(terminalBox.width).toBeGreaterThan(300);
  expect(terminalBox.height).toBeGreaterThan(300);
  expect(toolbarBox.width).toBeGreaterThan(300);
  expect(terminalBox.y + terminalBox.height).toBeLessThanOrEqual(toolbarBox.y + 1);
  expect(toolbarBox.y + toolbarBox.height).toBeLessThanOrEqual(pageBox.y + pageBox.height + 1);
  await expectMonospace(page);
});

test('shortcut bar supports horizontal drag without sending shortcut', { tag: '@cdp' }, async ({ page }) => {
  await page.locator('.xterm-helper-textarea').focus();
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
  const fixed = page.locator('.terminal-shortcut-row > button');
  await expect(fixed).toHaveText(['', '粘贴', '设置']);
  const positions = () => fixed.evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().left));
  const initial = await positions();
  const grid = await getTerminalRows(page);
  const shortcutScroll = page.locator('.terminal-shortcut-scroll');
  const before = await shortcutScroll.evaluate((element) => ({
    left: element.scrollLeft,
    max: element.scrollWidth - element.clientWidth,
  }));

  expect(before.max).toBeGreaterThan(0);

  const box = await getBox(shortcutScroll);
  await touchDrag(page, {
    from: { x: box.x + box.width - 30, y: box.y + box.height / 2 },
    to: { x: box.x + 30, y: box.y + box.height / 2 },
    steps: 8,
    durationMs: 350,
  });

  await expect
    .poll(() => shortcutScroll.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(before.left + 20);
  expect(await positions()).toEqual(initial);
  expect(await getTerminalRows(page)).toBe(grid);
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();

  await expect.poll(async () => (await readFixtureState()).inputs.length).toBe(0);
});

test('shortcut tap sends input once through the real terminal session', async ({ page }) => {
  const input = page.locator('.xterm-helper-textarea');
  await expect(input).not.toBeFocused();
  await expect(input).toHaveCSS('font-size', '16px');
  await page.locator('.xterm-screen').tap();
  await expect(input).toBeFocused();
  await tapShortcut(page, 'Tab');
  await expect(input).toBeFocused();

  await expect
    .poll(async () => (await readFixtureState()).inputs.join(''))
    .toBe('\t');
});

test('terminal supports vertical touch drag and blocks page scroll', { tag: '@cdp' }, async ({ page }) => {
  const before = await getFirstVisibleFixtureLine(page);
  const box = await getBox(page.locator('.terminal-container'));

  await touchDrag(page, {
    from: { x: box.x + box.width / 2, y: box.y + 90 },
    to: { x: box.x + box.width / 2, y: box.y + Math.min(box.height - 40, 330) },
    steps: 10,
  });

  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect.poll(() => getFirstVisibleFixtureLine(page)).toBeLessThan(before);
  expect((await readFixtureState()).inputs).toEqual([]);
});

test('fast terminal drag scrolls farther than slow drag', { tag: '@cdp' }, async ({ page }) => {
  const slow = await measureTerminalDrag(page, 1000);

  await resetFixture();
  await openRuntimeTerminal(page);
  const fast = await measureTerminalDrag(page, 120);

  expect(fast).toBeGreaterThan(slow * 1.2);
});

test('viewport resize refits terminal dimensions and reports backend resize', async ({ page }) => {
  const beforeRows = await getTerminalRows(page);
  const beforeWindowChangeCount = (await readFixtureState()).windowChanges.length;

  await page.setViewportSize({ width: 412, height: 620 });

  await expect.poll(() => getTerminalRows(page)).not.toBe(beforeRows);
  await expect
    .poll(async () => (await readFixtureState()).windowChanges.length)
    .toBeGreaterThan(beforeWindowChangeCount);

  const lastWindow = (await readFixtureState()).windowChanges.at(-1);
  expect(lastWindow?.cols).toBeGreaterThan(0);
  expect(lastWindow?.rows).toBeGreaterThan(0);
});

test('终端触摸拖动后可见历史内容实际移动', { tag: '@cdp' }, async ({ page }) => {
  const before = await getFirstVisibleFixtureLine(page);
  const box = await getBox(page.locator('.terminal-container'));

  await touchDrag(page, {
    from: { x: box.x + box.width / 2, y: box.y + 90 },
    to: { x: box.x + box.width / 2, y: box.y + Math.min(box.height - 40, 330) },
    steps: 10,
    delayMs: 20,
  });

  await expect.poll(() => getFirstVisibleFixtureLine(page)).toBeLessThan(before);
  const afterTouch = await getFirstVisibleFixtureLine(page);

  await touchDrag(page, {
    from: { x: box.x + box.width / 2, y: box.y + Math.min(box.height - 40, 330) },
    to: { x: box.x + box.width / 2, y: box.y + 90 },
    steps: 10,
    delayMs: 20,
  });
  await expect.poll(() => getFirstVisibleFixtureLine(page)).toBeGreaterThan(afterTouch);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('移动端缩放后末行完整显示且透明余量小于一行', async ({ page }) => {
  await expectTerminalFitsAfterResize(page, 412);
});

test('桌面端缩放后末行完整显示且透明余量小于一行', async ({ browser, page: mobilePage }) => {
  const context = await browser.newContext({
    baseURL: new URL(mobilePage.url()).origin,
    viewport: { width: 1280, height: 900 },
    isMobile: false,
    hasTouch: false,
  });
  try {
    const page = await context.newPage();
    await openRuntimeTerminal(page, { mobile: false });
    await expect(page.locator('.xterm-rows')).toHaveCSS('font-size', '16px');
    await expectMonospace(page);
    await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
    await expectTerminalFitsAfterResize(page, 1280);
  } finally {
    await context.close();
  }
});

test('粘贴经真实 SSH 发送且复制模式包含终端历史', async ({ page }) => {
  const text = 'WEBTERMINAL_ACCEPTANCE_PASTE';
  await page.getByRole('button', { name: '打开粘贴输入', exact: true }).tap();
  await page.getByLabel('粘贴输入', { exact: true }).fill(text);
  await page.getByRole('button', { name: '发送', exact: true }).tap();
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe(text);
  await expect.poll(async () => (await readTerminalText(page)).replace(/\n/g, '')).toContain(text);

  await page.getByRole('button', { name: '选择 terminal 文本', exact: true }).tap();
  const dialog = page.getByRole('dialog', { name: '选择 terminal 文本' });
  await expect(dialog).toContainText('WEBTERMINAL_E2E_LINE_001');
  await expect(dialog).toContainText(text);
  await dialog.getByRole('button', { name: '关闭', exact: true }).tap();
  await expect(dialog).toBeHidden();
});

test('自定义快捷键刷新后保留并经真实 SSH 发送', async ({ page }) => {
  const text = 'WEBTERMINAL_ACCEPTANCE_SHORTCUT';
  await page.getByRole('button', { name: '自定义快捷键', exact: true }).tap();
  await page.getByRole('button', { name: '文本', exact: true }).tap();
  await page.getByLabel('自定义快捷键名称', { exact: true }).fill('验收');
  await page.getByLabel('自定义快捷键发送内容', { exact: true }).fill(text);
  await page.getByRole('button', { name: '添加', exact: true }).tap();
  await page.getByRole('button', { name: '验收 上移', exact: true }).tap();
  const labels = page.locator('.terminal-shortcut-button');
  const order = await labels.allTextContents();
  expect(order.slice(-2)).toEqual(['验收', 'End']);
  const active = page.locator('.terminal-shortcut-editor-item:has(:checked, .terminal-shortcut-custom-summary)');
  await expect(active.locator('span')).toHaveText(order);
  await page.getByRole('button', { name: '完成', exact: true }).tap();

  await page.reload();
  await page.getByLabel('SSH 密码', { exact: true }).fill(E2E_SSH_PASSWORD);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await waitForTerminalText(page, 'WEBTERMINAL_E2E_PROMPT$');
  await expect(labels).toHaveText(order);
  const shortcut = page.locator('.terminal-shortcut-button', { hasText: '验收' });
  await shortcut.scrollIntoViewIfNeeded();
  await tapShortcut(page, '验收');
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe(text);
});

test('窄屏完整显示常用按键，编辑器顺序与工具栏一致', async ({ page }) => {
  for (const width of [412, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 415 });
    const keys = page.locator('.terminal-shortcut-button');
    await expect(keys.nth(2)).toHaveText('Ctrl+C');
    await expect.poll(() => keys.evaluateAll(buttons => {
      const bar = buttons[0].parentElement!.getBoundingClientRect();
      return buttons.slice(0, 3).every(key => {
        const bounds = key.getBoundingClientRect();
        return bounds.left >= bar.left - 0.5 && bounds.right <= bar.right + 0.5 &&
          key.scrollWidth <= key.clientWidth + 1;
      });
    }), { message: '常用按键在 ' + width + 'px 下不裁切' }).toBe(true);
  }
  await page.getByRole('button', { name: '自定义快捷键', exact: true }).tap();
  await page.getByRole('button', { name: 'Esc 上移', exact: true }).tap();
  await expect(page.locator('.terminal-shortcut-editor-item span').first()).toHaveText('Esc');
  const firstKey = page.locator('.terminal-shortcut-button').first();
  await expect(firstKey).toHaveText('Esc');
  await expect(firstKey).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByRole('button', { name: 'Esc 上移', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '完成', exact: true })).toBeInViewport({ ratio: 1 });
  await expect.poll(() => getTerminalRows(page)).toBeGreaterThanOrEqual(6);
  await page.getByRole('button', { name: '完成', exact: true }).tap();
  await expect(firstKey).toBeInViewport({ ratio: 0.99 });
  expect((await readFixtureState()).inputs).toEqual([]);
});

test('刷新恢复原 SSH 会话、最终进度与滚动历史，并继续接收新输出', async ({ page }) => {
  await emitFixtureOutput('\r\nDOWNLOAD=0%\r\x1b[2KDOWNLOAD=50%\r\x1b[2KDOWNLOAD=100%');
  await waitForTerminalText(page, 'DOWNLOAD=100%');
  const sessionId = await storedSessionId(page);
  expect((await readFixtureState()).sessionsOpened).toBe(1);

  await page.reload();
  // The SSH process continues writing while the browser waits for its password.
  await emitFixtureOutput('\r\nOUTPUT_WHILE_DETACHED');
  await page.setViewportSize({ width: 740, height: 412 });
  await page.getByLabel('SSH 密码', { exact: true }).fill(E2E_SSH_PASSWORD);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await expect(page.locator('.terminal-container')).toHaveAttribute('data-ready', 'true');
  await waitForTerminalText(page, 'OUTPUT_WHILE_DETACHED');
  expect(await readTerminalText(page)).toContain('DOWNLOAD=100%');
  expect(await storedSessionId(page)).toBe(sessionId);
  expect((await readFixtureState()).sessionsOpened).toBe(1);

  await page.getByRole('button', { name: '选择 terminal 文本', exact: true }).tap();
  const dialog = page.getByRole('dialog', { name: '选择 terminal 文本' });
  await expect(dialog).toContainText('WEBTERMINAL_E2E_LINE_001');
  await expect(dialog).toContainText('DOWNLOAD=100%');
  await expect(dialog).not.toContainText('DOWNLOAD=0%');
  await expect(dialog).not.toContainText('DOWNLOAD=50%');
  await expect(dialog).not.toContainText('Connecting to');
  await expect(dialog).not.toContainText('Session resumed');
  await dialog.getByRole('button', { name: '关闭', exact: true }).tap();

  await emitFixtureOutput('\r\nOUTPUT_AFTER_RESTORE');
  await waitForTerminalText(page, 'OUTPUT_AFTER_RESTORE');
  await tapShortcut(page, 'Tab');
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('\t');
});

test('备用屏幕刷新恢复后退出，主屏幕历史仍可复制', async ({ page }) => {
  await emitFixtureOutput('\x1b[?1049h\x1b[HALT_SCREEN_READY\x1b[?2004h');
  await waitForTerminalText(page, 'ALT_SCREEN_READY');
  const sessionId = await storedSessionId(page);
  await page.reload();
  await page.getByLabel('SSH 密码', { exact: true }).fill(E2E_SSH_PASSWORD);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await expect(page.locator('.terminal-container')).toHaveAttribute('data-ready', 'true');
  await waitForTerminalText(page, 'ALT_SCREEN_READY');
  expect(await storedSessionId(page)).toBe(sessionId);
  expect((await readFixtureState()).sessionsOpened).toBe(1);
  await emitFixtureOutput('\x1b[?1049l\r\nRETURNED_TO_SHELL');
  await waitForTerminalText(page, 'RETURNED_TO_SHELL');
  await page.getByRole('button', { name: '选择 terminal 文本', exact: true }).tap();
  const dialog = page.getByRole('dialog', { name: '选择 terminal 文本' });
  await expect(dialog).toContainText('WEBTERMINAL_E2E_LINE_001');
  await expect(dialog).toContainText('RETURNED_TO_SHELL');
  await expect(dialog).not.toContainText('ALT_SCREEN_READY');
});

test('鼠标滚轮在会话刷新前后均通过 SGR 格式到达 SSH 程序', async ({ browser, page: mobilePage }) => {
  const context = await browser.newContext({
    baseURL: new URL(mobilePage.url()).origin,
    viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false,
  });
  try {
    const page = await context.newPage();
    await openRuntimeTerminal(page, { mobile: false });
    await emitFixtureOutput('\x1b[?1000h\x1b[?1006h\r\nMOUSE_MODE_READY');
    await waitForTerminalText(page, 'MOUSE_MODE_READY');
    await emitFixtureOutput('\x1b[?1000$p\x1b[?1006$p');
    await expect.poll(async () => (await readFixtureState()).inputs.join('')).toContain('\x1b[?1006;1$y');
    const wheel = async () => {
      const box = await getBox(page.locator('.terminal-container .xterm-screen'));
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -600);
    };
    await wheel();
    await expect.poll(async () => (await readFixtureState()).inputs.join('')).toMatch(/\x1b\[<64;\d+;\d+M/);
    const before = (await readFixtureState()).inputs.length;
    await page.reload();
    await page.getByLabel('SSH 密码', { exact: true }).fill(E2E_SSH_PASSWORD);
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await expect(page.locator('.terminal-container')).toHaveAttribute('data-ready', 'true');
    await waitForTerminalText(page, 'MOUSE_MODE_READY');
    await wheel();
    await expect.poll(async () => (await readFixtureState()).inputs.slice(before).join(''))
      .toMatch(/\x1b\[<64;\d+;\d+M/);
  } finally {
    await context.close();
  }
});

test('SSH 进程退出前的最后输出在连接关闭后仍完整显示', { tag: '@cdp' }, async ({ page }) => {
  await emitFixtureOutput('\r\nFINAL_OUTPUT_BEFORE_EXIT', true);
  await waitForTerminalText(page, 'FINAL_OUTPUT_BEFORE_EXIT');
  await expect(page.getByRole('status')).toContainText('连接已断开');
  await expect(page.locator('.terminal-container')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.xterm-helper-textarea')).toHaveJSProperty('readOnly', true);
  await expect(page.locator('.direction-pad')).toBeDisabled();
  await expect(page.getByRole('button', { name: '打开粘贴输入' })).toBeDisabled();
  const before = await getFirstVisibleFixtureLine(page);
  await touchDrag(page, { from: { x: 160, y: 140 }, to: { x: 160, y: 380 }, steps: 6 });
  await expect.poll(() => getFirstVisibleFixtureLine(page)).toBeLessThan(before);
  await page.getByRole('button', { name: '选择 terminal 文本' }).tap();
  await expect(page.getByRole('dialog')).toContainText('FINAL_OUTPUT_BEFORE_EXIT');
  expect((await readFixtureState()).inputs).toEqual([]);
});

test('恢复确认前能回复实时终端查询，同时阻止快捷键输入', async ({ page }) => {
  let releaseReady!: () => void;
  const readySeen = new Promise<void>((resolve) => { releaseReady = resolve; });
  await page.routeWebSocket('**/ws/terminal', (client) => {
    const server = client.connectToServer();
    let sent = 0;
    let readyFrame: string | Buffer | undefined;
    client.onMessage((frame) => {
      sent++;
      if (sent === 3) {
        // auth, init, restore-ready. Hold the acknowledgement so live output
        // is parsed while the browser is still catching up at the old size.
        readyFrame = frame;
        releaseReady();
        return;
      }
      if (readyFrame) {
        // Preserve secure-envelope order when the query reply arrives.
        server.send(readyFrame);
        readyFrame = undefined;
      }
      server.send(frame);
    });
  });
  await page.reload();
  await page.getByLabel('SSH 密码', { exact: true }).fill(E2E_SSH_PASSWORD);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await readySeen;
  await expect(page.locator('.terminal-container')).toHaveAttribute('data-ready', 'false');
  await tapShortcut(page, 'Tab');
  await emitFixtureOutput('\r\nQUERY_DURING_RESTORE\x1b[5n');
  await expect(page.locator('.terminal-container')).toHaveAttribute('data-ready', 'true');
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('\x1b[0n');
  expect((await readFixtureState()).sessionsOpened).toBe(1);
});

test('超限粘贴明确断开浏览器，刷新仍恢复原 SSH 会话', async ({ page }) => {
  const sessionId = await storedSessionId(page);
  await page.getByRole('button', { name: '打开粘贴输入', exact: true }).tap();
  await page.getByLabel('粘贴输入', { exact: true }).fill('x'.repeat(64 * 1024 + 1));
  await page.getByRole('button', { name: '发送', exact: true }).tap();
  await expect(page.getByRole('status')).toContainText('Terminal input backlog exceeds limit');
  expect((await readFixtureState()).inputs).toEqual([]);
  await page.reload();
  await page.getByLabel('SSH 密码', { exact: true }).fill(E2E_SSH_PASSWORD);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await expect(page.locator('.terminal-container')).toHaveAttribute('data-ready', 'true');
  expect(await storedSessionId(page)).toBe(sessionId);
  expect((await readFixtureState()).sessionsOpened).toBe(1);
  await tapShortcut(page, 'Tab');
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('\t');
});

async function setPageHidden(page: Page, hidden: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('切回前台后新连接在快照前失败，上一屏仍可回看与复制', async ({ page }) => {
  let rejectNext = false;
  let closeNext: (() => Promise<void>) | undefined;
  await page.routeWebSocket('**/ws/terminal', (client) => {
    if (rejectNext) closeNext = () => client.close({ code: 1000 });
    else client.connectToServer();
  });
  await page.reload();
  await page.getByLabel('SSH 密码', { exact: true }).fill(E2E_SSH_PASSWORD);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await waitForTerminalText(page, 'WEBTERMINAL_E2E_PROMPT$');
  await expect(page.getByRole('status')).toHaveCount(0);
  rejectNext = true;
  await setPageHidden(page, true);
  await setPageHidden(page, false);
  await expect.poll(() => Boolean(closeNext)).toBe(true);
  await expect(page.getByRole('status')).toContainText('正在连接');
  await expect(page.locator('.xterm-rows')).toBeVisible();
  await expect(page.getByRole('button', { name: '打开粘贴输入' })).toBeDisabled();
  await closeNext!();
  await expect(page.getByRole('status')).toContainText('连接已断开');
  await expect(page.locator('.terminal-container')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.xterm-helper-textarea')).toHaveJSProperty('readOnly', true);
  await expect(page.getByRole('button', { name: '打开粘贴输入' })).toBeDisabled();
  await page.getByRole('button', { name: '选择 terminal 文本' }).tap();
  await expect(page.getByRole('dialog')).toContainText('WEBTERMINAL_E2E_LINE_001');
  expect((await readFixtureState()).sessionsOpened).toBe(1);
});

test('反复切后台与暂停消费后恢复最新快照，原 SSH 和输入继续可用', async ({ page }) => {
  let received = 0;
  let sent = 0;
  let hold = false;
  const pending: Array<string | Buffer> = [];
  let release = () => {};
  await page.routeWebSocket('**/ws/terminal', (client) => {
    const server = client.connectToServer();
    server.onMessage((frame) => { received++; client.send(frame); });
    client.onMessage((frame) => {
      sent++;
      if (hold) pending.push(frame);
      else server.send(frame);
    });
    release = () => {
      hold = false;
      for (const frame of pending.splice(0)) server.send(frame);
    };
  });
  await page.reload();
  await page.getByLabel('SSH 密码', { exact: true }).fill(E2E_SSH_PASSWORD);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await waitForTerminalText(page, 'WEBTERMINAL_E2E_PROMPT$');
  await expect(page.getByRole('status')).toHaveCount(0);
  const sessionId = await storedSessionId(page);
  const terminalInput = await page.locator('.xterm-helper-textarea').elementHandle();
  for (let cycle = 1; cycle <= 3; cycle++) {
    const beforeSent = sent;
    await setPageHidden(page, true);
    await expect.poll(() => sent).toBeGreaterThan(beforeSent);
    const beforeReceived = received;
    const marker = `BACKGROUND_LATEST_${cycle}`;
    await emitFixtureOutput('\r\x1b[2Kprogress'.repeat(30_000) + `\r\x1b[2K${marker}`);
    expect(received - beforeReceived).toBeLessThanOrEqual(8);
    await setPageHidden(page, false);
    await waitForTerminalText(page, marker);
    await expect(page.getByRole('status')).toHaveCount(0);
    expect(await storedSessionId(page)).toBe(sessionId);
    expect(await terminalInput!.evaluate((input) => input.isConnected)).toBe(true);
    await expect(page.locator('.xterm-helper-textarea')).toHaveCount(1);
  }
  // An in-place snapshot must not close and reopen an active software keyboard.
  await page.locator('.xterm-screen').tap();
  const input = page.locator('.xterm-helper-textarea');
  await expect(input).toBeFocused();
  await input.evaluate(element => {
    element.addEventListener('blur', () => element.setAttribute('data-blurred', 'true'));
    const container = element.closest('.terminal-container')!;
    const observer = new MutationObserver(() => {
      if (container.getAttribute('aria-busy') !== 'true') return;
      observer.disconnect();
      // Mobile IMEs can insert text without keydown, even when a shortcut
      // handler would have blocked an equivalent hardware key.
      const accepted = element.dispatchEvent(new InputEvent('beforeinput', {
        inputType: 'insertText', data: 'x', bubbles: true, cancelable: true,
      }));
      element.setAttribute('data-input-blocked', String(!accepted));
      element.dispatchEvent(new InputEvent('input', {
        inputType: 'insertText', data: 'x', bubbles: true,
      }));
    });
    observer.observe(container, { attributes: true, attributeFilter: ['aria-busy'] });
  });
  const beforeReceived = received;
  hold = true;
  await emitFixtureOutput('\r\x1b[2Kprogress'.repeat(100_000) + '\r\x1b[2KSLOW_CONSUMER_LATEST');
  await expect.poll(() => pending.length).toBeGreaterThan(0);
  // Simulate a stalled consumer without a visibility notification.
  await page.waitForTimeout(500);
  expect(received - beforeReceived).toBeLessThanOrEqual(8);
  release();
  await waitForTerminalText(page, 'SLOW_CONSUMER_LATEST');
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(input).toHaveAttribute('data-input-blocked', 'true');
  await expect(input).not.toHaveAttribute('data-blurred');
  await expect(input).toBeFocused();
  expect((await readFixtureState()).sessionsOpened).toBe(1);
  await tapShortcut(page, 'Tab');
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('\t');
});

test('全屏应用触摸滚轮上报手指所在区域和正确方向', { tag: '@cdp' }, async ({ page }) => {
  await emitFixtureOutput('\x1b[?1049h\x1b[H\x1b[?1002h\x1b[?1006hMOUSE_READY');
  await waitForTerminalText(page, 'MOUSE_READY');
  const box = await getBox(page.locator('.xterm-screen'));
  const x = box.x + box.width / 2;
  const upper = { x, y: box.y + box.height / 3 };
  const lower = { x, y: upper.y + 120 };
  await touchDrag(page, { from: upper, to: lower, steps: 8 });
  const reports = async () => (await readFixtureState()).inputs.join('');
  await expect.poll(reports).toMatch(/\x1b\[<64;\d{2};\d{2}M/);
  await touchDrag(page, { from: lower, to: upper, steps: 8 });
  await expect.poll(reports).toMatch(/\x1b\[<65;\d{2};\d{2}M/);
  expect(await reports()).not.toContain(';1;1M');
});

test('键盘动画不改变列数且仅提交最终行数', async ({ page }) => {
  const before = await readFixtureState();
  const initial = before.windowChanges.at(-1)!;
  const width = page.viewportSize()!.width;
  await page.locator('.xterm-screen').tap();
  // The prompt is on the last row. Check the native editor before typing
  // anything, since an echoed character can hide a stale IME anchor.
  const anchorError = () => page.locator('.xterm-helper-textarea').evaluate(input => {
    const row = document.querySelector('.xterm-rows > div:last-child')!;
    return Math.abs(input.getBoundingClientRect().top - row.getBoundingClientRect().top);
  });
  const frames = await page.evaluate(async () => {
    const viewport = window.visualViewport!;
    const samples = [];
    for (const height of [800, 740, 680, 620, 560, 500]) {
      Object.defineProperties(viewport, {
        height: { configurable: true, value: height },
        width: { configurable: true, value: window.innerWidth - height % 27 },
      });
      viewport.dispatchEvent(new Event('resize'));
      // Read both boxes in one frame. A subsequent fit may detach the old last row.
      await new Promise(requestAnimationFrame);
      const toolbar = document.querySelector('.mobile-terminal-bar')!.getBoundingClientRect();
      const row = document.querySelector('.xterm-rows > div:last-child')!.getBoundingClientRect();
      samples.push({ height, width: toolbar.width, bottom: toolbar.bottom, overlap: row.bottom - toolbar.top });
    }
    return samples;
  });
  for (const frame of frames) {
    expect(frame.overlap).toBeLessThanOrEqual(0.5);
    expect(frame.bottom).toBeCloseTo(frame.height, 0);
    expect(frame.width).toBe(width);
  }
  await expect.poll(async () => (await readFixtureState()).windowChanges.at(-1)?.rows)
    .toBeLessThan(initial.rows);
  const changes = (await readFixtureState()).windowChanges.slice(before.windowChanges.length);
  expect(changes).toEqual([{ cols: initial.cols, rows: await getTerminalRows(page) }]);
  await expect.poll(anchorError).toBeLessThan(1);

  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, 'width');
    Reflect.deleteProperty(viewport, 'height');
    viewport.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => (await readFixtureState()).windowChanges.at(-1)).toEqual(initial);
  await expect.poll(anchorError).toBeLessThan(1);
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
});

test('备用屏换行前拼音预览和输入框留在网格内，选词只发送一次', { tag: '@cdp' }, async ({ page }) => {
  const { cols } = (await readFixtureState()).windowChanges.at(-1)!;
  await emitFixtureOutput('\x1b[?1049h\x1b[H' + 'PROMPT ' + 'a'.repeat(cols - 10));
  await waitForTerminalText(page, 'PROMPT ');
  await page.locator('.xterm-screen').tap();
  const editor = page.locator('.xterm-helper-textarea');
  await expect(editor).toBeFocused();
  const client = await page.context().newCDPSession(page);
  const compose = (text: string) => client.send('Input.imeSetComposition', {
    text, selectionStart: text.length, selectionEnd: text.length,
  });
  const sent = async () => (await readFixtureState()).inputs.join('');
  await compose('zhong');
  await compose('zhongwenshuru');
  const preview = page.locator('.composition-view.active');
  await expect(preview).toHaveText('zhongwenshuru');
  const grid = await getBox(page.locator('.xterm-screen'));
  for (const target of [preview, editor]) {
    const box = await getBox(target);
    expect(box.x).toBeGreaterThanOrEqual(grid.x - 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(grid.x + grid.width + 0.5);
  }
  expect(await preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await sent()).toBe('');
  await client.send('Input.insertText', { text: '中文输入' });
  await expect.poll(sent).toBe('中文输入');
  await expect(preview).toHaveCount(0);
  await compose('quxiao');
  await compose('');
  await page.keyboard.insertText('123');
  await expect.poll(sent).toBe('中文输入123');
  await expect(editor).toBeFocused();
  await client.detach();
});

test('无鼠标模式的备用屏每次滑动只翻一页，退出后恢复本地历史滚动', { tag: '@cdp' }, async ({ page }) => {
  await emitFixtureOutput('\x1b[?1049h\x1b[HPAGER_READY');
  await waitForTerminalText(page, 'PAGER_READY');
  const upper = { x: 160, y: 120 };
  const lower = { x: 160, y: 360 };
  const inputs = async () => (await readFixtureState()).inputs.join('');
  await touchDrag(page, { from: upper, to: lower, steps: 6 });
  await expect.poll(inputs).toBe('\x1b[5~');
  await touchDrag(page, { from: lower, to: upper, steps: 6 });
  await expect.poll(inputs).toBe('\x1b[5~\x1b[6~');
  await emitFixtureOutput('\x1b[?1049l');
  await waitForTerminalText(page, 'WEBTERMINAL_E2E_PROMPT$');
  const before = await getFirstVisibleFixtureLine(page);
  await touchDrag(page, { from: upper, to: lower, steps: 6 });
  await expect.poll(() => getFirstVisibleFixtureLine(page)).toBeLessThan(before);
  expect(await inputs()).toBe('\x1b[5~\x1b[6~');
});

async function requireFreshPassword(page: Page) {
  // Force a fresh SSH authentication. A resumed session would not check the password.
  await page.evaluate(() => {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith('webTerminal-terminal-session:')) sessionStorage.removeItem(key);
    }
  });
  await page.reload();
  const input = page.getByLabel('SSH 密码', { exact: true });
  await expect(input).toHaveAttribute('type', 'password');
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(input).toBeFocused();
  return input;
}

test('SSH 密码首字符在输入法确认和键盘缩高后保留，可直接回车连接', async ({ page }) => {
  const input = await requireFreshPassword(page);
  await input.press('Enter');
  await expect(page.locator('.ssh-password-panel').getByRole('alert')).toContainText('请输入 SSH 密码');
  const [first, ...rest] = Array.from(E2E_SSH_PASSWORD);
  await page.keyboard.insertText(first);
  const length = () => input.evaluate(element => (element as HTMLInputElement).value.length);
  await expect.poll(length).toBe(first.length);
  // Firefox's insertText completes its own IME composition. Start a separate
  // composition with a non-empty field and try to submit before it completes.
  await input.dispatchEvent('compositionstart');
  await input.evaluate(element => (element as HTMLInputElement).form!.requestSubmit());
  await expect(input).toBeFocused();
  await page.setViewportSize({ width: 375, height: 240 });
  await expect.poll(length).toBe(first.length);
  await input.dispatchEvent('compositionend');
  await page.keyboard.insertText(rest.join(''));
  await input.press('Enter');
  await waitForTerminalText(page, 'WEBTERMINAL_E2E_PROMPT$');
  expect((await readFixtureState()).sessionsOpened).toBe(2);
});

test('SSH 认证失败后清空密码并归还焦点，原页面手动重输即可连接', async ({ page }) => {
  const input = await requireFreshPassword(page);
  const panel = page.locator('.ssh-password-panel');
  const target = await panel.locator('.ssh-password-target').innerText();
  await input.fill('rejected-local-test-password');
  await input.press('Enter');
  await expect(panel.getByRole('alert')).toContainText('SSH 身份验证失败');
  await expect(panel.locator('.ssh-password-target')).toHaveText(target);
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await expect(page.locator('.xterm')).toHaveCount(0);
  expect(await storedSessionId(page)).toBeNull();
  expect((await readFixtureState()).sessionsOpened).toBe(1);

  const [first, ...rest] = Array.from(E2E_SSH_PASSWORD);
  await page.keyboard.insertText(first);
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await page.keyboard.insertText(rest.join(''));
  await input.press('Enter');
  await waitForTerminalText(page, 'WEBTERMINAL_E2E_PROMPT$');
  await expect(page.locator('.xterm')).toHaveCount(1);
  expect((await readFixtureState()).sessionsOpened).toBe(2);
});

test('横屏短视口保留终端、编辑器与快捷栏，旋转后重新计算列数', async ({ page }) => {
  const portrait = page.viewportSize()!;
  const initial = (await readFixtureState()).windowChanges.at(-1)!;
  await page.setViewportSize({ width: 812, height: 270 });
  await expect.poll(async () => (await readFixtureState()).windowChanges.at(-1)?.cols)
    .toBeGreaterThan(initial.cols);
  await page.getByRole('button', { name: '自定义快捷键', exact: true }).tap();
  const row = page.locator('.terminal-shortcut-row');
  await expect(row).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.terminal-container')).toBeVisible();
  await page.getByRole('button', { name: '组合键', exact: true }).tap();
  await page.getByLabel('自定义快捷键名称', { exact: true }).tap();
  await expect(page.getByLabel('自定义快捷键名称', { exact: true })).toHaveCSS('font-size', '16px');
  await page.getByRole('button', { name: '打开粘贴输入' }).tap();
  await expect(page.locator('.terminal-paste-input')).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '关闭', exact: true }).tap();
  await page.setViewportSize(portrait);
  await expect.poll(async () => (await readFixtureState()).windowChanges.at(-1)?.cols)
    .toBe(initial.cols);
});

test('面板焦点互斥，长按只打开复制，关闭后触屏按需唤起键盘', { tag: '@cdp' }, async ({ page }) => {
  const input = page.locator('.xterm-helper-textarea');
  await page.locator('.xterm-screen').tap();
  await expect(input).toBeFocused();
  await page.getByRole('button', { name: '打开粘贴输入' }).tap();
  await expect(page.locator('.terminal-paste-input')).toBeFocused();
  await expect(page.locator('.terminal-container')).toHaveJSProperty('inert', true);
  await page.getByRole('button', { name: '自定义快捷键', exact: true }).tap();
  await expect(page.getByRole('dialog')).toBeFocused();
  await expect(page.locator('.terminal-paste-input')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(input).not.toBeFocused();
  const client = await page.context().newCDPSession(page);
  try {
    await dispatchTouch(client, 'touchStart', 150, 180);
    await expect(page.getByRole('dialog', { name: '选择 terminal 文本' })).toBeFocused();
    await dispatchTouch(client, 'touchEnd', 0, 0);
  } finally {
    await client.detach();
  }
  await expect(page.locator('.mobile-terminal-bar')).toHaveJSProperty('inert', true);
  await page.keyboard.press('Escape');
  await expect(page.locator('.terminal-container')).toHaveJSProperty('inert', false);
  await expect(input).not.toBeFocused();
  await page.locator('.xterm-screen').tap();
  await expect(input).toBeFocused();
  expect((await readFixtureState()).inputs).toEqual([]);
});

test('桌面窗口跨过工具栏断点时粘贴草稿仍可编辑，关闭后归还终端焦点', async ({ browser, page }) => {
  const desktop = await browser.newPage({
    baseURL: new URL(page.url()).origin, viewport: { width: 560, height: 700 },
    isMobile: false, hasTouch: false,
  });
  try {
    await openRuntimeTerminal(desktop);
    const input = desktop.locator('.xterm-helper-textarea');
    const paste = desktop.locator('.terminal-paste-input');
    await expect(input).toBeFocused();
    await desktop.getByRole('button', { name: '打开粘贴输入' }).click();
    await paste.fill('unsubmitted draft');
    await desktop.setViewportSize({ width: 1000, height: 670 });
    await expect(desktop.locator('.xterm-rows')).toHaveCSS('font-size', '16px');
    await expect(paste).toBeInViewport();
    await expect(paste).toBeFocused();
    await expect(paste).toHaveValue('unsubmitted draft');
    await desktop.keyboard.press('Escape');
    await expect(desktop.locator('.mobile-terminal-bar')).toBeHidden();
    await expect(input).toBeFocused();
    await desktop.keyboard.type('a');
    await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('a');
  } finally {
    await desktop.close();
  }
});

test('切换屏幕模式时正在进行的滑动不向新程序发送输入', { tag: '@cdp' }, async ({ page }) => {
  const client = await page.context().newCDPSession(page);
  try {
    await dispatchTouch(client, 'touchStart', 150, 180);
    await dispatchTouch(client, 'touchMove', 150, 260);
    await emitFixtureOutput('\x1b[?1049h\x1b[H\x1b[?1002h\x1b[?1006hMOUSE_MODE');
    await waitForTerminalText(page, 'MOUSE_MODE');
    await dispatchTouch(client, 'touchMove', 150, 360);
    await dispatchTouch(client, 'touchEnd', 0, 0);
  } finally {
    await client.detach();
  }
  await tapShortcut(page, 'Tab');
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('\t');
});

test('剪贴板降级路径保持粘贴框焦点和选区', async ({ page }) => {
  await page.getByRole('button', { name: '打开粘贴输入' }).tap();
  const paste = page.locator('.terminal-paste-input');
  await paste.fill('abcdef');
  await paste.evaluate(element => {
    const input = element as HTMLTextAreaElement;
    input.setSelectionRange(1, 4);
    input.addEventListener('blur', () => { input.dataset.blurred = 'true'; });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = command => {
      if (command !== 'copy') return false;
      const event = new ClipboardEvent('copy', { cancelable: true, clipboardData: new DataTransfer() });
      document.dispatchEvent(event);
      // Firefox creates its own DataTransfer when constructing a ClipboardEvent.
      input.dataset.copied = event.clipboardData!.getData('text/plain');
      return true;
    };
  });
  await emitFixtureOutput('\x1b]52;c;' + Buffer.from('复制内容').toString('base64') + '\x07');
  await expect(paste).toHaveAttribute('data-copied', '复制内容');
  await expect(paste).not.toHaveAttribute('data-blurred');
  await expect(paste).toBeFocused();
  await expect(paste).toHaveJSProperty('selectionStart', 1);
  await expect(paste).toHaveJSProperty('selectionEnd', 4);
  expect((await readFixtureState()).inputs).toEqual([]);
});

test('浏览器拒绝所有剪贴板写入时，终端仍继续解析输出', async ({ page }) => {
  await page.evaluate(() => {
    const deny = () => { throw new DOMException('Clipboard blocked', 'NotAllowedError'); };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: deny } });
    document.execCommand = deny;
  });
  await emitFixtureOutput('\x1b]52;c;YWJj\x07\r\nOUTPUT_AFTER_DENIED_COPY');
  await waitForTerminalText(page, 'OUTPUT_AFTER_DENIED_COPY');
  await emitFixtureOutput('\r\nFOLLOWING_FRAME');
  await waitForTerminalText(page, 'FOLLOWING_FRAME');
  await expect(page.getByRole('status')).toHaveCount(0);
});

async function emitFixtureOutput(data: string, end = false) {
  const response = await fetch(`${E2E_FIXTURE_URL}/output`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data, end }),
  });
  expect(response.ok).toBe(true);
}

async function storedSessionId(page: Page) {
  return page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((key) => key.startsWith('webTerminal-terminal-session:'));
    return key ? sessionStorage.getItem(key) : null;
  });
}

async function expectMonospace(page: Page) {
  // Browsers can silently resolve an unknown font to a proportional face.
  // xterm measures "W" to choose its cell width, so inspect actual glyph widths.
  const widths = await page.locator('.xterm-rows').evaluate(element => {
    const style = getComputedStyle(element);
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = style.fontSize + ' ' + style.fontFamily;
    return ['W', 'i', '0', 'M'].map(char => ctx.measureText(char).width);
  });
  expect(Math.min(...widths)).toBeGreaterThan(0);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(0.1);
}

async function expectTerminalFitsAfterResize(page: Page, width: number) {
  for (const height of [900, 760, 620, 500, 621, 901]) {
    const beforeRows = await getTerminalRows(page);
    const beforeHeight = page.viewportSize()!.height;
    await page.setViewportSize({ width, height });
    if (Math.abs(height - beforeHeight) > 32) {
      await expect.poll(() => getTerminalRows(page)).not.toBe(beforeRows);
    }
    await expect.poll(() => page.locator('.terminal-container').evaluate((container) => {
      const box = container.getBoundingClientRect();
      const screen = container.querySelector('.xterm-screen')!.getBoundingClientRect();
      const lastRow = container.querySelector('.xterm-rows > div:last-child')!.getBoundingClientRect();
      const xterm = container.querySelector('.xterm')!.getBoundingClientRect();
      const buffer = getComputedStyle(container, '::after');
      const remainingHeight = box.bottom - xterm.bottom;
      return {
        fits: Math.max(screen.bottom, lastRow.bottom) <= box.bottom + 0.5,
        noFixedGap: xterm.top >= box.top - 0.5 && xterm.top <= box.top + 0.5 &&
          remainingHeight >= -0.5 && remainingHeight < lastRow.height + 0.5,
        bufferFillsRemainder: Math.abs(parseFloat(buffer.height) - remainingHeight) <= 0.5,
        bufferIsTransparent: buffer.backgroundColor === 'rgba(0, 0, 0, 0)',
      };
    }), { message: `窗口 ${width}×${height} 下末行完整显示，透明块仅承接不足一行的余量` }).toEqual({
      fits: true,
      noFixedGap: true,
      bufferFillsRemainder: true,
      bufferIsTransparent: true,
    });
    await waitForTerminalText(page, 'WEBTERMINAL_E2E_PROMPT$');
  }
}

async function openRuntimeTerminal(page: Page, { mobile = true }: { mobile?: boolean } = {}) {
  await page.goto('/');
  await page.evaluate(() => {
    window.localStorage.removeItem('webTerminal-node-memory');
    window.sessionStorage.removeItem('webTerminal-custom-node');
  });

  await page.goto('/login');
  await page.getByLabel('用户名').fill(E2E_AUTH_USERNAME);
  await page.getByLabel('密码').fill(E2E_AUTH_PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();

  await expect(page.getByRole('button', { name: '打开 SSH' })).toBeVisible();
  await fillInput(page.locator('input[placeholder="192.168.1.10"]'), E2E_SSH_HOST);
  await fillInput(page.locator('input[placeholder="22"]'), String(E2E_SSH_PORT));
  await fillInput(page.locator('input[placeholder="root"]'), E2E_SSH_USERNAME);
  await page.getByRole('button', { name: '打开 SSH' }).click();

  await expect(page).toHaveURL(/\/terminal\/custom$/);
  await page.getByLabel('SSH 密码').fill(E2E_SSH_PASSWORD);
  await page.getByRole('button', { name: '连接' }).click();

  await expect(page.locator('.terminal-container .xterm')).toBeVisible();
  if (mobile) {
    await expect(page.locator('.mobile-terminal-bar')).toBeVisible();
  } else {
    await expect(page.locator('.mobile-terminal-bar')).toBeHidden();
  }
  await waitForTerminalText(page, 'WEBTERMINAL_E2E_PROMPT$');
  await waitForVisibleScrollback(page);
}

async function waitForTerminalText(page: Page, text: string) {
  await expect.poll(() => readTerminalText(page)).toContain(text);
}

async function readTerminalText(page: Page) {
  return page.locator('.terminal-container').innerText();
}

async function waitForVisibleScrollback(page: Page) {
  await expect
    .poll(() => getFirstVisibleFixtureLine(page))
    .toBeGreaterThan(1);
}

async function getFirstVisibleFixtureLine(page: Page) {
  const text = await readTerminalText(page);
  const match = text.match(/WEBTERMINAL_E2E_LINE_(\d{3})/);
  if (!match) {
    throw new Error(`Missing visible fixture line in terminal text: ${text}`);
  }
  return Number(match[1]);
}

async function getTerminalRows(page: Page) {
  return page.locator('.terminal-container .xterm-rows').evaluate((element) => element.childElementCount);
}

async function measureTerminalDrag(page: Page, durationMs: number) {
  const before = await getFirstVisibleFixtureLine(page);
  const box = await getBox(page.locator('.terminal-container'));

  await touchDrag(page, {
    from: { x: box.x + box.width / 2, y: box.y + 90 },
    to: { x: box.x + box.width / 2, y: box.y + Math.min(box.height - 40, 330) },
    steps: 12,
    durationMs,
  });

  await page.waitForTimeout(350);
  return before - await getFirstVisibleFixtureLine(page);
}

async function tapShortcut(page: Page, label: string) {
  const button = page.locator('.terminal-shortcut-button', { hasText: label }).first();
  const box = await getBox(button);

  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

async function fillInput(locator: Locator, value: string) {
  await locator.focus();
  await locator.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await locator.fill(value);
}

async function resetFixture() {
  await fetch(`${E2E_FIXTURE_URL}/reset`, { method: 'POST' });
}

async function readFixtureState(): Promise<{
  inputs: string[];
  sessionsOpened: number;
  windowChanges: Array<{ cols: number; rows: number }>;
}> {
  const response = await fetch(`${E2E_FIXTURE_URL}/state`);
  if (!response.ok) {
    throw new Error(`Fixture state request failed: ${response.status}`);
  }
  return response.json() as Promise<{
    inputs: string[];
    sessionsOpened: number;
    windowChanges: Array<{ cols: number; rows: number }>;
  }>;
}

async function getBox(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function touchDrag(
  page: Page,
  options: {
    from: { x: number; y: number };
    to: { x: number; y: number };
    steps: number;
    delayMs?: number;
    durationMs?: number;
  }
) {
  const client = await page.context().newCDPSession(page);
  // Specify gesture time independently of CDP round-trip latency and CI load.
  const end = Date.now();
  const timestamp = (progress: number) => options.durationMs === undefined
    ? undefined : (end - options.durationMs * (1 - progress)) / 1000;

  try {
    await dispatchTouch(client, 'touchStart', options.from.x, options.from.y, timestamp(0));

    for (let index = 1; index <= options.steps; index += 1) {
      const progress = index / options.steps;
      await dispatchTouch(
        client,
        'touchMove',
        lerp(options.from.x, options.to.x, progress),
        lerp(options.from.y, options.to.y, progress),
        timestamp(progress)
      );

      if (options.delayMs) {
        await page.waitForTimeout(options.delayMs);
      }
    }

    await dispatchTouch(client, 'touchEnd', 0, 0, timestamp(1));
  } finally {
    await client.detach();
  }
}

async function dispatchTouch(
  client: CDPSession,
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  x: number,
  y: number,
  timestamp?: number
) {
  await client.send('Input.dispatchTouchEvent', {
    type, timestamp,
    touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(x), y: Math.round(y) }],
  });
}

function lerp(start: number, end: number, progress: number) {
  return start + (end - start) * progress;
}

test('四向拖动仅在释放时发送并支持取消与应用模式', { tag: '@cdp' }, async ({ page }, info) => {
  const pad = page.locator('.direction-pad');
  await page.locator('.xterm-screen').tap();
  const { x, y, width, height } = await getBox(pad);
  const cx = x + width / 2;
  const cy = y + height / 2;
  const inputs = async () => (await readFixtureState()).inputs.join('');
  const client = await page.context().newCDPSession(page);
  await pad.tap();
  await dispatchTouch(client, 'touchStart', cx, cy);
  await dispatchTouch(client, 'touchMove', cx - 64, cy);
  await expect(pad).toHaveAttribute('data-direction', 'arrow-left');
  await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx, cy - 45);
  await page.mouse.move(cx, cy);
  await page.mouse.up();
  expect(await inputs()).toBe('');
  let expected = '';
  for (const [dx, dy, code] of [[0, -50, 'A'], [0, 22, 'B'], [64, 0, 'C'], [-64, 0, 'D']] as const) {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + dx, cy + dy, { steps: 5 });
    if (code === 'A') await page.screenshot({ path: info.outputPath('direction.png') });
    expect(await inputs()).toBe(expected);
    await page.mouse.up();
    expected += '\x1b[' + code;
    await expect.poll(inputs).toBe(expected);
  }
  await emitFixtureOutput('\x1b[?1hAPP_CURSOR');
  await waitForTerminalText(page, 'APP_CURSOR');
  await dispatchTouch(client, 'touchStart', cx, cy);
  await dispatchTouch(client, 'touchMove', cx, cy - 60);
  await dispatchTouch(client, 'touchEnd', 0, 0);
  await client.detach();
  await expect.poll(inputs).toBe(expected + '\x1bOA');
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
  await pad.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(inputs).toBe(expected + '\x1bOA\x1bOD');
});

test('手机组合器预览、限制和发送与编辑隔离', async ({ page }, info) => {
  const press = (name: string) => page.getByRole('button', { name, exact: true }).tap();
  await press('自定义快捷键');
  await expect(page.locator('.direction-pad')).toBeDisabled();
  await press('组合键');
  await press('Shift');
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('无法可靠区分');
  await expect(page.getByRole('button', { name: '添加' })).toBeDisabled();
  await page.getByLabel('主键').selectOption('F5');
  await expect(page.locator('output')).toHaveText('发送 \\x1b[15;6~');
  await page.screenshot({ path: info.outputPath('composer.png') });
  await press('添加');
  await press('文本');
  await page.getByLabel('自定义快捷键发送内容').fill('pwd');
  await page.getByLabel('发送后按 Enter').check();
  await press('添加');
  await press('高级');
  await page.getByLabel('自定义快捷键发送内容').fill('\\xG');
  await expect(page.getByRole('button', { name: '添加' })).toBeDisabled();
  await page.getByLabel('自定义快捷键发送内容').fill('\\e[3~');
  await page.getByLabel('自定义快捷键名称').fill('删除字符');
  await press('添加');
  expect((await readFixtureState()).inputs).toEqual([]);
  await press('完成');
  await press('Ctrl+Shift+F5');
  await press('pwd');
  await press('删除字符');
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('\x1b[15;6~pwd\r\x1b[3~');
});

test('方向拖动中失焦、打开设置或断线均取消本次输入', async ({ page }) => {
  const pad = page.locator('.direction-pad');
  const startDrag = async () => {
    const { x, y, width, height } = await getBox(pad);
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y - 35);
    await expect(pad).toHaveAttribute('data-direction', 'arrow-up');
  };
  const finishCancelled = async () => {
    await expect(pad).not.toHaveAttribute('data-direction', /.+/);
    await page.mouse.up();
  };

  await startDrag();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await finishCancelled();

  await startDrag();
  await page.getByRole('button', { name: '自定义快捷键', exact: true }).press('Enter');
  await expect(pad).toBeDisabled();
  await finishCancelled();
  await page.keyboard.press('Escape');
  await expect(pad).toBeEnabled();
  await pad.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('\x1b[C');

  await startDrag();
  await emitFixtureOutput('\r\nEND_DURING_DRAG', true);
  await expect(pad).toBeDisabled();
  await finishCancelled();
  expect((await readFixtureState()).inputs.join('')).toBe('\x1b[C');
});

test('Gboard 同时发出 Process 和 Enter 时不追加退格，后续真实退格正常发送', async ({ page }) => {
  const editor = page.locator('.xterm-helper-textarea');
  await editor.focus();
  // Reproduce the exact no-edit Android event pair recorded after committing a word.
  await editor.evaluate(element => {
    const input = element as HTMLTextAreaElement;
    input.value = 'hello ';
    const stamp = performance.now();
    for (const [key, keyCode] of [['Process', 229], ['Enter', 13]] as const) {
      for (const type of ['keydown', 'keyup']) {
        const event = new KeyboardEvent(type, { key, keyCode, bubbles: true, cancelable: true });
        Object.defineProperty(event, 'timeStamp', { value: stamp });
        input.dispatchEvent(event);
      }
    }
  });
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('\r');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await readFixtureState()).inputs.join('')).toBe('\r\x7f\r');
});
