import { expect, type AndroidDevice, type Page } from '@playwright/test';
import { setTimeout as delay } from 'node:timers/promises';

type CliState = {
  version: string; sessionsOpened: number; inputs: string[]; prompts: string[];
  applicationCursor: boolean; windowChanges: { cols: number; rows: number }[];
};

export async function runCodexChecks({ page, device, fixtureURL, typeKeys, capture, check, report }: {
  page: Page; device: AndroidDevice; fixtureURL: string;
  typeKeys: (text: string) => Promise<void>;
  capture: (name: string) => Promise<void>;
  check: (name: string, verify: () => Promise<void>) => Promise<void>;
  report: Record<string, unknown>;
}) {
  const state = async (): Promise<CliState> => (await fetch(fixtureURL + '/state')).json();
  const screen = page.locator('.xterm-rows');
  const text = async () => (await screen.innerText()).replaceAll('\u00a0', ' ');
  const tap = (x: number, y: number) => device.input.tap({ x, y });
  const point = async (selector: string) => {
    const box = (await page.locator(selector).boundingBox())!;
    return { x: Math.round((box.x + box.width / 2) * 2.625), y: Math.round(279 + (box.y + box.height / 2) * 2.625) };
  };
  const drag = async (dx: number, dy: number) => {
    const from = await point('.direction-pad');
    await device.input.swipe(from, [from, { x: from.x + dx, y: from.y + dy }], 45);
  };
  const grid = () => page.evaluate(() => [
    innerWidth, innerHeight, document.querySelector('.xterm-rows')!.childElementCount,
    document.querySelector('.mobile-terminal-bar')!.getBoundingClientRect().top,
  ]);
  const initial = await state();
  const size = await grid();
  report.grid = size;
  report.initial = initial;
  const stable = async () => {
    await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
    expect(await grid()).toEqual(size);
    expect(size[1]).toBeLessThan(600);
    const current = await state();
    expect(current.windowChanges).toEqual(initial.windowChanges);
    expect(current.sessionsOpened).toBe(1);
  };
  const inputs = async () => (await state()).inputs.slice(initial.inputs.length).join('');
  let expected = '';
  const received = async (keys: string) => {
    expected += keys;
    await expect.poll(inputs).toBe(expected);
  };
  // Codex in inline mode does not normally enable DECCKM. Test SS3 separately
  // by toggling only this terminal mode via the fixture, never painting CLI content.
  const cursorMode = async (enabled: boolean) => {
    const response = await fetch(fixtureURL + '/output', {
      method: 'POST', body: JSON.stringify({ data: enabled ? '\x1b[?1h' : '\x1b[?1l' }),
    });
    expect(response.ok).toBe(true);
    await delay(250);
  };
  try {
    await check('Real Codex TUI and Gboard slash menu', async () => {
      expect(initial.version).toMatch(/^codex-cli /);
      expect(initial.applicationCursor).toBe(false);
      await stable();
      await tap(82, 2180);
      await delay(500);
      await tap(1020, 1870);
      await received('/');
      await expect.poll(text).toMatch(/›\s*\/model\b/);
      await tap(82, 2180);
      await delay(400);
      await stable();
    });
    await check('One down gesture advances one Codex menu item', async () => {
      await drag(0, 54);
      await received('\x1b[B');
      await expect.poll(text).toMatch(/›\s*\/presets\b/);
      await capture('menu');
      await stable();
    });
    await check('Fixture-enabled application cursor Up returns to first item', async () => {
      await cursorMode(true);
      try {
        await drag(0, -145);
        await received('\x1bOA');
        await expect.poll(text).toMatch(/›\s*\/model\b/);
      } finally {
        await cursorMode(false);
      }
      await stable();
    });
    await check('Cancel menu and submit one Gboard prompt to loopback', async () => {
      await device.input.tap(await point('.terminal-shortcut-button[aria-label="Esc"]'));
      await received('\x1b');
      await expect.poll(text).not.toContain('/model');
      await tap(990, 2022);
      await received('\x7f');
      await typeKeys('hello ');
      await received('hello ');
      await tap(995, 2180);
      await received('\r');
      await expect.poll(async () => (await state()).prompts).toEqual(['hello']);
      await expect(screen).toContainText('OFFLINE_ROW_080');
      await stable();
    });
    await check('Native touch scrollback reaches earlier CLI output and returns', async () => {
      const first = async () => Number((await text()).match(/OFFLINE_ROW_(\d+)/)?.[1]);
      const before = await first();
      const from = { x: 450, y: 530 };
      const to = { x: 450, y: 1220 };
      await device.input.swipe(from, [from, to], 90);
      await expect.poll(first).toBeLessThan(before);
      report.scroll = [before, await first()];
      await capture('history');
      await device.input.swipe(to, [to, { x: 450, y: 380 }], 40);
      await expect(screen).toContainText('OFFLINE_ROW_080');
      await stable();
    });
    await check('One Up recalls the previous CLI submission', async () => {
      await drag(0, -145);
      await received('\x1b[A');
      await expect.poll(text).toMatch(/›\s*hello\b/);
      await capture('recall');
      await stable();
      expect((await state()).prompts).toEqual(['hello']);
    });
  } finally {
    report.cli = await state();
  }
}
