import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Terminal } from '@xterm/headless';
import { TerminalRestoreController, type TerminalSurface } from '../frontend/components/terminal/terminal-restore-controller';
import type { ClientMessage, ServerMessage } from '../shared/terminal-protocol';

const restoreId = '00000000-0000-0000-0000-000000000001';
const snapshot: Extract<ServerMessage, { type: 'restore' }> = {
  type: 'restore', restoreId, data: '', sequence: 5, cols: 40, rows: 5, scrollback: 10,
};

function surface(terminal: Terminal): TerminalSurface {
  return {
    reset(scrollback) {
      terminal.reset();
      terminal.options.scrollback = scrollback;
    },
    resize: ({ cols, rows }) => terminal.resize(cols, rows),
    measure: () => undefined,
    write: (data, complete) => terminal.write(data, complete),
  };
}

function fixture() {
  const terminal = new Terminal({ cols: 40, rows: 5, allowProposedApi: true });
  const sent: ClientMessage[] = [];
  const input: string[] = [];
  const controller = new TerminalRestoreController({
    terminal: { ...surface(terminal), measure: () => ({ cols: 60, rows: 8 }) },
    send: async (message) => { sent.push(message); },
    onInput: (data) => input.push(data),
    onPhaseChange: () => {},
  });
  const listener = terminal.onData((data) => controller.onTerminalData(data));
  return { terminal, sent, input, controller, dispose: () => {
    controller.close(); listener.dispose(); terminal.dispose();
  } };
}

test('快照解析抑制回复和副作用，实时查询在恢复确认前仍能回复', async (t) => {
  const f = fixture();
  t.after(f.dispose);
  let effects = 0;
  f.terminal.parser.registerOscHandler(52, () => {
    if (f.controller.acceptsSideEffects) effects++;
    return true;
  });
  await f.controller.handle({ ...snapshot, data: '\x1b[5n\x1b]52;c;aA==\x07' });
  assert.deepEqual(f.sent, [{ type: 'restore-ready', restoreId, cols: 60, rows: 8 }]);
  assert.equal(effects, 0);
  assert.equal(f.controller.interactive, false);
  f.controller.onTerminalData('user input');
  await f.controller.handle({ type: 'output', data: '\x1b[5n\x1b]52;c;aA==\x07', firstSequence: 6, sequence: 6 });
  assert.deepEqual(f.sent[1], { type: 'terminal-reply', restoreId, data: '\x1b[0n' });
  assert.equal(effects, 1);
  assert.deepEqual(f.input, []);
  await f.controller.handle({ type: 'restored', restoreId, cols: 60, rows: 8 });
  f.controller.onTerminalData('user input');
  assert.deepEqual(f.input, ['user input']);
});

test('增量在旧尺寸解析，确认屏障后才切换尺寸并开放输入', async (t) => {
  const f = fixture();
  t.after(f.dispose);
  await f.controller.handle(snapshot);
  await f.controller.handle({ type: 'output', data: 'old dimensions', firstSequence: 6, sequence: 6 });
  assert.deepEqual([f.terminal.cols, f.terminal.rows], [40, 5]);
  await f.controller.handle({ type: 'restored', restoreId, cols: 60, rows: 8 });
  assert.deepEqual([f.terminal.cols, f.terminal.rows], [60, 8]);
  assert.equal(f.controller.interactive, true);
  await f.controller.handle({ type: 'output', data: '\r\nnew dimensions', firstSequence: 7, sequence: 7 });
});

test('输出缺号、重复快照和错误确认均拒绝继续恢复', async (t) => {
  const f = fixture();
  t.after(f.dispose);
  await assert.rejects(f.controller.handle({ type: 'output', data: 'early', firstSequence: 1, sequence: 1 }), /sequence/);
  await f.controller.handle(snapshot);
  await assert.rejects(f.controller.handle(snapshot), /snapshot/);
  await assert.rejects(f.controller.handle({ type: 'restored', restoreId: 'stale', cols: 60, rows: 8 }), /acknowledgement/);
  await assert.rejects(f.controller.handle({ type: 'output', data: 'gap', firstSequence: 7, sequence: 7 }), /sequence/);
});

test('恢复中关闭可以结束未完成写入且不会发送恢复确认', async () => {
  const terminal = new Terminal({ cols: 40, rows: 5 });
  const sent: ClientMessage[] = [];
  const phases: string[] = [];
  const controller = new TerminalRestoreController({
    terminal: { ...surface(terminal), write: () => {} },
    send: async (message) => { sent.push(message); }, onInput: () => {},
    onPhaseChange: phase => phases.push(phase),
  });
  try {
    const pending = controller.handle(snapshot);
    controller.close();
    await pending;
    assert.deepEqual(sent, []);
    assert.deepEqual(phases, ['parsing-snapshot', 'closed']);
    assert.equal(controller.interactive, false);
  } finally { controller.close(); terminal.dispose(); }
});

test('合并增量连续解析后确认最后序号，缺失起始序号仍拒绝', async (t) => {
  const f = fixture();
  t.after(f.dispose);
  await f.controller.handle(snapshot);
  await f.controller.handle({ type: 'restored', restoreId, cols: 60, rows: 8 });
  await f.controller.handle({ type: 'output', data: 'abc', firstSequence: 6, sequence: 9 });
  assert.deepEqual(f.sent.at(-1), { type: 'output-ack', restoreId, sequence: 9 });
  await assert.rejects(f.controller.handle({ type: 'output', data: 'gap', firstSequence: 11, sequence: 12 }), /sequence/);
});

test('积压后允许用新恢复标识重建画面并继续接收增量', async (t) => {
  const f = fixture();
  t.after(f.dispose);
  await f.controller.handle(snapshot);
  await f.controller.handle({ type: 'restored', restoreId, cols: 60, rows: 8 });
  const nextId = '00000000-0000-0000-0000-000000000002';
  await f.controller.handle({ ...snapshot, restoreId: nextId, sequence: 100, data: 'latest' });
  assert.equal(f.controller.interactive, false);
  await f.controller.handle({ type: 'restored', restoreId: nextId, cols: 60, rows: 8 });
  await f.controller.handle({ type: 'output', data: '!', firstSequence: 101, sequence: 101 });
  assert.equal(f.terminal.buffer.active.getLine(0)?.translateToString(true), 'latest!');
});

test('复用终端时先排空旧连接未完成写入，再重置为新快照', async (t) => {
  const f = fixture();
  t.after(f.dispose);
  await f.controller.handle(snapshot);
  await f.controller.handle({ type: 'restored', restoreId, cols: 60, rows: 8 });
  const pending = f.controller.handle({ type: 'output', data: 'stale', firstSequence: 6, sequence: 6 });
  f.controller.close();
  const next = new TerminalRestoreController({
    terminal: surface(f.terminal), send: async () => {}, onInput: () => {},
    onPhaseChange: () => {},
  });
  t.after(() => next.close());
  await next.handle({ ...snapshot, data: 'latest' });
  await pending;
  assert.equal(f.terminal.buffer.active.getLine(0)?.translateToString(true), 'latest');
  assert.equal(f.sent.some((message) => message.type === 'output-ack'), false);
});
