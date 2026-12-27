import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Terminal } from '@xterm/headless';
import { createTerminalLayout, validGrid, visibleBounds } from '../frontend/components/terminal/terminal-layout';
import { consumeRows, dragVelocity, flingStep, scrollMode } from '../frontend/components/terminal/touch-scroll';
import { MAX_TERMINAL_DIMENSION, type TerminalDimensions } from '../shared/terminal-protocol';

test('视口只采纳稳定的高度与偏移，忽略捏合、零高度和非法数值', () => {
  const base = { height: 500.45, offsetTop: 40.75, scale: 1 };
  assert.deepEqual(visibleBounds(base), { height: 500, top: 41 });
  assert.deepEqual(visibleBounds({ ...base, offsetTop: -3 }), { height: 500, top: 0 });
  for (const change of [{ scale: 1.25 }, { scale: NaN }, { height: 0 }, { height: Infinity }, { offsetTop: NaN }]) {
    assert.equal(visibleBounds({ ...base, ...change }), undefined);
  }
});

test('终端尺寸必须是有效整行整列，超大窗口与协议上限一致', () => {
  assert.equal(validGrid(undefined), undefined);
  for (const [cols, rows] of [[1, 24], [80, 0], [NaN, 24], [80, 2.1], [Infinity, 24]]) {
    assert.equal(validGrid({ cols, rows }), undefined);
  }
  assert.deepEqual(validGrid({ cols: 2, rows: 1 }), { cols: 2, rows: 1 });
  assert.deepEqual(validGrid({ cols: 1500, rows: 2400 }), {
    cols: MAX_TERMINAL_DIMENSION, rows: MAX_TERMINAL_DIMENSION,
  });
});

test('布局只提交可交互时的最终尺寸，切换会话和卸载取消待执行任务', t => {
  const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
  const media = Object.assign(new EventTarget(), { matches: true });
  const frames = new Map<number, () => void>();
  const delays = new Map<number, () => void>();
  function runNext(queue: Map<number, () => void>) {
    assert.equal(queue.size, 1);
    const [id, callback] = queue.entries().next().value!;
    queue.delete(id);
    callback();
  }
  let id = 0;
  let disconnected = false;
  const window = Object.assign(new EventTarget(), {
    visualViewport: viewport, matchMedia: () => media,
    requestAnimationFrame: (cb: () => void) => { frames.set(++id, cb); return id; },
    cancelAnimationFrame: (key: number) => frames.delete(key),
    setTimeout: (cb: () => void) => { delays.set(++id, cb); return id; },
    clearTimeout: (key: number) => delays.delete(key),
  });
  const document = { hidden: false };
  const globals = {
    window, document,
    getComputedStyle: () => ({
      getPropertyValue: (key: string) => key === '--terminal-font-size' ? '14px' : 'monospace',
    }),
    ResizeObserver: class { observe() {} disconnect() { disconnected = true; } },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const css = new Map<string, string>();
  const page = { style: { setProperty: css.set.bind(css), removeProperty: css.delete.bind(css) } };
  const container = { clientWidth: 390, clientHeight: 730 };
  const term = {
    cols: 80, rows: 24, options: { fontSize: 16, fontFamily: '' },
    resize(cols: number, rows: number) { Object.assign(term, { cols, rows }); },
  };
  const changes: TerminalDimensions[] = [];
  let interactive = false;
  let target = { cols: 43, rows: 40 };
  const grid = {
    term, addon: { proposeDimensions: () => target }, canResize: () => interactive,
    resized: (size: TerminalDimensions) => changes.push(size),
  };
  const layout = createTerminalLayout(page as unknown as HTMLElement, container as HTMLElement);
  layout.setGrid(grid);
  runNext(frames);
  assert.equal(delays.size, 0);
  assert.deepEqual(layout.measure(), target);
  assert.equal(term.rows, 24);
  layout.apply(target); // server restore acknowledgement
  assert.equal(term.options.fontSize, 14);
  assert.equal(term.options.fontFamily, 'monospace');
  assert.equal(term.rows, 40);
  assert.deepEqual(changes, []);
  interactive = true;
  for (const height of [700, 600, 500]) {
    viewport.height = height;
    target = { cols: 43, rows: height / 20 };
    viewport.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('resize'));
    assert.equal(delays.size, 0);
    runNext(frames);
    assert.equal(css.get('--terminal-visual-viewport-height'), height + 'px');
    assert.equal(term.rows, 40);
  }
  runNext(delays);
  assert.deepEqual(changes, [{ cols: 43, rows: 25 }]);
  assert.equal(term.rows, 25);
  layout.schedule();
  runNext(frames);
  runNext(delays);
  assert.equal(changes.length, 1);
  target = { cols: 42, rows: 21 };
  for (const reason of ['hidden', 'suspended', 'pinch', 'empty', 'detached']) {
    layout.schedule();
    runNext(frames);
    if (reason === 'hidden') document.hidden = true;
    if (reason === 'suspended') interactive = false;
    if (reason === 'pinch') viewport.scale = 2;
    if (reason === 'empty') container.clientWidth = 0;
    if (reason === 'detached') layout.setGrid(undefined);
    else runNext(delays);
    assert.equal(delays.size, 0);
    assert.equal(changes.length, 1);
    document.hidden = false;
    interactive = true;
    viewport.scale = 1;
    container.clientWidth = 390;
  }
  media.matches = false;
  layout.setGrid(grid);
  runNext(frames);
  assert.deepEqual(changes.at(-1), target);
  assert.equal(delays.size, 0);
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  runNext(frames);
  layout.dispose();
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(frames.size + delays.size + css.size, 0);
  assert.equal(disconnected, true);
});

test('根据 xterm 真实缓冲区与鼠标模式在本地历史、翻页和滚轮间切换', async t => {
  const terminal = new Terminal({ allowProposedApi: true });
  t.after(() => terminal.dispose());
  const write = (data: string) => new Promise<void>(resolve => terminal.write(data, resolve));
  assert.equal(scrollMode(terminal), 'history');
  await write('\x1b[?1049h');
  assert.equal(scrollMode(terminal), 'page');
  await write('\x1b[?1002h\x1b[?1006h');
  assert.equal(scrollMode(terminal), 'mouse');
  await write('\x1b[?1002l\x1b[?1006l');
  assert.equal(scrollMode(terminal), 'page');
  await write('\x1b[?1049l');
  assert.equal(scrollMode(terminal), 'history');
});

test('滑动保留不足一行的余量，支持反向和小数行高', () => {
  const state = { rowHeight: 17.5, remainder: 0 };
  assert.deepEqual([4, 6, 8, -6, -12, -35].map(dy => consumeRows(state, dy)), [0, 0, 1, 0, -1, -2]);
  assert.equal(state.remainder, 0);
});

test('甩动速度平滑、可立即反向，惯性距离与帧率无关', () => {
  const speed = dragVelocity(0, 96, 48);
  assert.equal(speed, 2);
  assert.ok(dragVelocity(speed, 2, 16) > 1);
  assert.ok(dragVelocity(speed, -2, 16) < 0);
  assert.equal(dragVelocity(0, 40, 0), 4);
  const one = flingStep(speed, 150);
  let velocity = speed;
  let pixels = 0;
  for (const elapsed of [14, 16, 72, 16, 32]) {
    const step = flingStep(velocity, elapsed);
    velocity = step.velocity;
    pixels += step.pixels;
  }
  assert.ok(Math.abs(velocity - one.velocity) < 1e-8);
  assert.ok(Math.abs(pixels - one.pixels) < 1e-8);
});
