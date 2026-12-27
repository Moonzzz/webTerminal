import { writeFile } from 'node:fs/promises';
import { runCodexChecks } from './codex-checks';
import { setTimeout as delay } from 'node:timers/promises';
import { _android, chromium, expect, test, type Browser, type Page } from '@playwright/test';
import { adb } from './android-device';

// Physical pixels for portrait Gboard at 1080 x 2400, 420 dpi, English then Pinyin.
const keys = new Map<string, { x: number; y: number }>();
for (const [row, x, y] of [
  ['qwertyuiop', 60, 1715],
  ['asdfghjkl', 112, 1865],
  ['zxcvbnm', 219, 2020],
] as const) {
  [...row].forEach((letter, index) => keys.set(letter, { x: x + index * 107, y }));
}
keys.set(' ', { x: 600, y: 2180 });

function layout(page: Page) {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
      return { x, y, width, height };
    };
    return {
      width: innerWidth, height: innerHeight, visual: visualViewport!.height,
      screen: rect('.xterm-screen'), bar: rect('.mobile-terminal-bar'),
      cursor: rect('.xterm-helper-textarea'), rows: document.querySelector('.xterm-rows')!.childElementCount,
    };
  });
}

type Layout = Awaited<ReturnType<typeof layout>>;
type State = { sessionsOpened: number; inputs: string[]; windowChanges: { cols: number; rows: number }[] };

function cursorVisible({ cursor, screen, bar }: Layout) {
  return cursor.x >= screen.x && cursor.x + cursor.width <= screen.x + screen.width + 1 &&
    cursor.y >= screen.y && cursor.y + cursor.height <= bar.y;
}

async function sampleFrames(page: Page) {
  // Retain only changed geometry. Stop sampling before collecting the report.
  return page.evaluateHandle(() => {
    const frames: number[][] = [];
    let active = true;
    const tick = () => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const current = [
        innerWidth, innerHeight, visualViewport!.height, visualViewport!.offsetTop,
        Math.round(rect('.xterm-screen').height), Math.round(rect('.mobile-terminal-bar').top),
        Math.round(rect('.xterm-helper-textarea').top),
      ];
      if (String(frames.at(-1)?.slice(1)) !== String(current)) {
        frames.push([Math.round(performance.now()), ...current]);
      }
      if (active) requestAnimationFrame(tick);
    };
    tick();
    return () => { active = false; return frames; };
  });
}

const codex = process.env.WEBTERMINAL_E2E_CODEX === '1';
test(codex ? 'Android Chrome Gboard through SSH to offline Codex CLI' : 'Android Chrome Gboard and SSH in one live session', async ({ baseURL, request }, info) => {
  const env = process.env;
  const serial = env.ANDROID_SERIAL!.trim();
  const devices = await _android.devices({ omitDriverInstall: true });
  const device = devices.find(candidate => candidate.serial() === serial);
  if (!device) throw new Error(`Playwright cannot find authorized device ${serial}`);
  device.setDefaultTimeout(12_000);

  const fixtureURL = 'http://127.0.0.1:' + (env.WEBTERMINAL_E2E_FIXTURE_PORT || '3201');
  const state = async (): Promise<State> => {
    const response = await request.get(fixtureURL + '/state');
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const checks: string[] = [];
  const report: Record<string, unknown> = { serial, model: device.model(), checks };
  const check = async (name: string, verify: () => Promise<void> | void) => {
    await test.step(name, verify);
    checks.push(name);
  };
  const capture = async (name: string) => {
    const path = info.outputPath(name + '.png');
    await writeFile(path, await device.screenshot());
    info.attachments.push({ name, path, contentType: 'image/png' });
  };
  const tap = (x: number, y: number) => device.input.tap({ x, y });
  const typeKeys = async (value: string) => {
    for (const letter of value) {
      await device.input.tap(keys.get(letter)!);
      await delay(100);
    }
  };
  const reverse = 'tcp:' + new URL(baseURL!).port;
  let forwarded: string | undefined;
  let reversed = false;
  let pinyin = false;
  let browser: Browser | undefined;
  let tab: Page | undefined;
  try {
    await check('Gboard and supported display', async () => {
      expect(adb('shell', 'wm', 'size').split('\n').at(-1)).toContain('1080x2400');
      expect(adb('shell', 'wm', 'density').split('\n').at(-1)).toContain('420');
      expect(adb('shell', 'settings', 'get', 'secure', 'default_input_method')).toContain('latin.LatinIME');
      report.android = adb('shell', 'getprop', 'ro.build.version.release');
    });
    adb('reverse', '--no-rebind', reverse, reverse);
    reversed = true;
    forwarded = adb('forward', 'tcp:0', 'localabstract:chrome_devtools_remote');
    const endpoint = 'http://127.0.0.1:' + forwarded;
    const login = baseURL + '/login?android=' + Date.now();
    adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', login, 'com.android.chrome');
    await expect.poll(async () => fetch(endpoint + '/json/version').then(r => r.ok, () => false)).toBe(true);
    browser = await chromium.connectOverCDP(endpoint, { timeout: 12_000 });
    report.chrome = browser.version();
    const findLogin = () => browser!.contexts().flatMap(c => c.pages()).find(p => p.url() === login);
    await expect.poll(() => Boolean(findLogin())).toBe(true);
    const page = tab = findLogin()!;
    await page.bringToFront();
    page.setDefaultTimeout(10_000);

    // Only login and target setup use DOM actions. All SSH password and terminal keys use Gboard.
    await page.getByLabel('用户名').fill('android-e2e');
    await page.getByLabel('密码').fill(env.WEBTERMINAL_ANDROID_LOGIN!);
    await page.getByRole('button', { name: '登录' }).click();
    for (const [placeholder, value] of [
      ['192.168.1.10', '127.0.0.1'], ['22', env.WEBTERMINAL_E2E_SSH_PORT || '2022'], ['root', 'mobile-e2e'],
    ]) {
      const field = page.getByPlaceholder(placeholder, { exact: true });
      // Chrome Android may append to the numeric port field when using fill().
      await field.evaluate((element, next) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, next);
        element.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
      await expect(field).toHaveValue(value);
    }
    await page.getByRole('button', { name: '打开 SSH' }).click();
    const password = page.getByLabel('SSH 密码');
    const secret = env.WEBTERMINAL_ANDROID_SSH!;
    const keyboardOpen = () => page.evaluate(() => innerHeight < 600);
    await expect(password).toBeVisible();
    await delay(1300);
    if (!await keyboardOpen()) {
      const box = (await password.boundingBox())!;
      await tap(Math.round((box.x + box.width / 2) * 2.625), Math.round(279 + (box.y + box.height / 2) * 2.625));
    }
    await expect.poll(keyboardOpen).toBe(true);
    await expect(password).toBeFocused();
    await delay(500);
    await check('First password key arrives once', async () => {
      await typeKeys(secret[0]);
      await expect.poll(async () => await password.inputValue() === secret[0]).toBe(true);
      await delay(900);
      await capture('first-key');
    });
    await check('Full password through Gboard', async () => {
      await typeKeys(secret.slice(1));
      await expect.poll(async () => await password.inputValue() === secret).toBe(true);
      await page.getByRole('button', { name: '连接', exact: true }).click();
      await expect(page.locator('.xterm-rows')).toContainText(codex ? 'Ask Codex' : 'PROMPT$', { timeout: 15_000 });
    });
    const rows = page.locator('.xterm-rows');
    await delay(950);
    if (!await keyboardOpen()) await tap(550, 930);
    await expect.poll(keyboardOpen).toBe(true);
    await delay(650);
    if (codex) {
      await runCodexChecks({ page, device, fixtureURL, typeKeys, capture, check, report });
      return;
    }
    const start = await layout(page);
    report.start = start;
    await check('English commit reaches SSH and echoes', async () => {
      await typeKeys('hello ');
      await expect.poll(async () => (await state()).inputs.join('')).toBe('hello ');
      await expect(rows).toContainText('hello');
      await capture('english');
    });
    await check('Cursor advances above the toolbar', async () => {
      const after = await layout(page);
      report.after = after;
      expect(after.cursor.x).toBeGreaterThan(start.cursor.x);
      expect(cursorVisible(after)).toBe(true);
    });
    const firstLine = async () => Number((await rows.innerText()).match(/LINE_(\d+)/)?.[1]);
    const bottom = await firstLine();
    report.bottom = bottom;
    await check('Scroll into history with keyboard open', async () => {
      // Playwright 1.61 sends only segments to the Android driver. Include the origin.
      const from = { x: 425, y: 530 };
      await device.input.swipe(from, [from, { x: 425, y: 1230 }], 90);
      await expect.poll(firstLine).toBeLessThan(bottom);
      report.history = await firstLine();
      expect(await keyboardOpen()).toBe(true);
      await capture('history');
    });
    await check('Swipe back to prompt', async () => {
      const from = { x: 500, y: 1220 };
      await device.input.swipe(from, [from, { x: 500, y: 380 }], 40);
      await expect(rows).toContainText('PROMPT$');
    });

    const sampler = await sampleFrames(page);
    const cycles: Layout[] = [];
    report.cycles = cycles;
    const initial = (await state()).windowChanges;
    const before = initial.length;
    const cols = initial.at(-1)!.cols;
    expect(cols).toBeGreaterThan(0);
    report.initial = initial;
    await check('Two keyboard cycles preserve SSH columns and rows', async () => {
      for (const open of [false, true, false, true]) {
        if (open) await tap(540, 900);
        else await device.input.press('Back');
        await expect.poll(keyboardOpen).toBe(open);
        await delay(750);
        cycles.push(await layout(page));
      }
      const sizes = (await state()).windowChanges.slice(before);
      report.sizes = sizes;
      expect(sizes).toEqual([39, 22, 39, 22].map(rows => ({ cols, rows })));
    });
    const frames = await sampler.evaluate(stop => stop());
    report.frames = frames;
    await check('Settled visual viewport and cursor', () => {
      for (const [index, view] of cycles.entries()) {
        expect(view.width).toBe(412);
        expect(view.height).toBe(Math.round(view.visual));
        expect(view.rows).toBe(index % 2 ? 22 : 39);
        expect(cursorVisible(view)).toBe(true);
      }
    });
    await check('Grid does not oscillate', () => {
      const heights = frames.map(frame => frame[5]).filter((h, i, all) => !i || h !== all[i - 1]);
      expect(heights).toHaveLength(5);
      expect(new Set(heights).size).toBe(2);
    });
    await check('Pinyin composition stays local', async () => {
      await tap(324, 2180);
      pinyin = true;
      await delay(650);
      await typeKeys('nihao');
      await delay(500);
      await capture('pinyin');
      const composing = await state();
      report.composing = composing;
      expect(composing.inputs.join('')).toBe('hello ');
    });
    await check('Candidate commits to SSH once and echoes', async () => {
      await tap(85, 1577);
      await expect(rows).toContainText('你好');
      await capture('chinese');
      const final = await state();
      report.final = final;
      expect(final.inputs.join('')).toBe('hello 你好');
    });
    await check('Single SSH session with stable columns', async () => {
      const final = await state();
      expect(final.sessionsOpened).toBe(1);
      expect(final.windowChanges.every(size => size.cols === cols)).toBe(true);
    });

    // Use the physical Gboard viewport, not Playwright's emulated touchscreen.
    const fixed = page.locator('.terminal-shortcut-row > button');
    const positions = () => fixed.evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().left));
    const original = await positions();
    const grid = await layout(page);
    const point = async (selector: string, fraction = 0.5) => {
      const box = (await page.locator(selector).boundingBox())!;
      return { x: Math.round((box.x + box.width * fraction) * 2.625),
        y: Math.round(279 + (box.y + box.height / 2) * 2.625) };
    };
    const stable = async () => {
      expect(await positions()).toEqual(original);
      await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
      expect(await keyboardOpen()).toBe(true);
      const after = await layout(page);
      expect(after.screen).toEqual(grid.screen);
      expect(after.bar).toEqual(grid.bar);
      expect(after.rows).toBe(grid.rows);
    };
    await check('Native Tab tap keeps Gboard open', async () => {
      await device.input.tap(await point('.terminal-shortcut-button[aria-label="Tab"]'));
      await expect.poll(async () => (await state()).inputs.join('')).toBe('hello 你好\t');
      await stable();
    });
    await check('Native shortcut swipe keeps Gboard and fixed actions in place', async () => {
      const from = await point('.terminal-shortcut-scroll', 0.85);
      const to = await point('.terminal-shortcut-scroll', 0.15);
      await device.input.swipe(from, [from, to], 70);
      const scroll = page.locator('.terminal-shortcut-scroll');
      await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(20);
      await stable();
      expect((await state()).inputs.join('')).toBe('hello 你好\t');
      await capture('toolbar-scrolled');
    });
    await check('Native direction gesture sends once without hiding Gboard', async () => {
      const from = await point('.direction-pad');
      await device.input.tap(from);
      await device.input.swipe(from, [from, { x: from.x, y: from.y - 180 }], 55);
      await expect.poll(async () => (await state()).inputs.join('')).toBe('hello 你好\t\x1b[A');
      await stable();
      report.toolbar = await state();
    });
  } catch (error) {
    if (tab) await capture('failure').catch(() => {});
    throw error;
  } finally {
    const path = info.outputPath('android-report.json');
    await writeFile(path, JSON.stringify(report, null, 2));
    info.attachments.push({ name: 'android-report', path, contentType: 'application/json' });
    if (pinyin) await tap(324, 2180).catch(() => {});
    await tab?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await Promise.all(devices.map(d => d.close().catch(() => {})));
    try {
      if (forwarded) adb('forward', '--remove', 'tcp:' + forwarded);
    } finally {
      if (reversed) adb('reverse', '--remove', reverse);
    }
  }
});
