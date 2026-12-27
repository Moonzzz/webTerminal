import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ManagedTerminalSession, type TerminalPeer } from '../backend/lib/terminal-session';
import type { SshConnectorParams } from '../backend/lib/ssh-connector';
import type { ServerMessage } from '../shared/terminal-protocol';

class Peer implements TerminalPeer {
  messages: ServerMessage[] = [];
  closed = false;
  private listeners: Array<(message: ServerMessage) => void> = [];
  send(message: ServerMessage) {
    this.messages.push(message);
    for (const listener of this.listeners) listener(message);
  }
  close() { this.closed = true; }
  isOpen() { return !this.closed; }
  wait<T extends ServerMessage['type']>(type: T, predicate: (message: Extract<ServerMessage, { type: T }>) => boolean = () => true): Promise<Extract<ServerMessage, { type: T }>> {
    return new Promise((resolve) => {
      const match = (message: ServerMessage) => {
        if (message.type === type && predicate(message as Extract<ServerMessage, { type: T }>)) {
          resolve(message as Extract<ServerMessage, { type: T }>);
        }
      };
      this.listeners.push(match);
      for (const message of this.messages) match(message);
    });
  }
}

function fixture() {
  const inputs: string[] = [];
  const sizes: number[][] = [];
  let sshClosed = false;
  let removed = 0;
  let connectorParams!: SshConnectorParams;
  let resized = () => {};
  const session = new ManagedTerminalSession({
    id: 'session', target: { name: 'fixture', host: 'localhost', port: 22, username: 'test', password: 'test' },
    cols: 40, rows: 5,
    settings: { scrollbackLines: 10, outputBufferBytes: 1024 * 1024, resumeTtlMs: 1000,
      keepaliveIntervalMs: 1000, keepaliveCountMax: 3 },
    onClosed: () => { removed++; },
    createConnector: (params) => {
      connectorParams = params;
      return { connect: () => {}, write: (data) => inputs.push(data),
        resize: (cols, rows) => { sizes.push([cols, rows]); resized(); }, close: () => { sshClosed = true; } };
    },
  });
  session.connect();
  return { session, inputs, sizes, get sshClosed() { return sshClosed; },
    get removed() { return removed; }, output: (data: string) => connectorParams.onOutput(data),
    finish: () => connectorParams.onClose(),
    fail: connectorParams.onError,
    nextResize: () => new Promise<void>((resolve) => { resized = resolve; }) };
}

test('只有认证失败才提示重新输入密码，失败的 SSH 会话不可恢复', async () => {
  for (const code of ['ssh-authentication', undefined] as const) {
    const f = fixture();
    const peer = new Peer();
    f.session.attach(peer, false);
    await peer.wait('restore');
    f.fail('fixture error', code);
    const error = await peer.wait('error');
    assert.equal(error.code, code);
    assert.equal(error.message, 'fixture error');
    assert.equal(f.sshClosed, true);
    assert.equal(peer.closed, true);
    assert.equal(f.removed, 1);
  }
});

test('恢复期间仅接受当前连接的协议回复，确认后才开放用户输入', async (t) => {
  const f = fixture();
  t.after(() => f.session.close());
  const peer = new Peer();
  f.session.attach(peer, false);
  const restore = await peer.wait('restore');
  f.session.write(peer, 'blocked');
  f.session.reply(peer, 'stale', 'blocked reply');
  f.session.reply(peer, restore.restoreId, 'query reply');
  assert.deepEqual(f.inputs, ['query reply']);
  f.session.completeRestore(peer, restore.restoreId, 60, 8);
  await peer.wait('restored');
  f.session.write(peer, 'accepted');
  assert.deepEqual(f.inputs, ['query reply', 'accepted']);
});

test('连接接管取消旧尺寸操作并拒绝旧连接输入、回复和确认', async (t) => {
  const f = fixture();
  t.after(() => f.session.close());
  const old = new Peer();
  f.session.attach(old, false);
  const first = await old.wait('restore');
  f.session.completeRestore(old, first.restoreId, 100, 20);
  const current = new Peer();
  f.session.attach(current, true);
  const second = await current.wait('restore');
  assert.equal(old.closed, true);
  assert.deepEqual(f.sizes, []);
  assert.deepEqual([second.cols, second.rows], [40, 5]);
  f.session.completeRestore(current, second.restoreId, 60, 8);
  await current.wait('restored');
  f.session.write(old, 'stale input');
  f.session.reply(old, second.restoreId, 'stale reply');
  f.session.resize(old, 100, 20);
  f.session.completeRestore(old, second.restoreId, 100, 20);
  f.session.detach(old);
  f.session.write(current, 'current input');
  assert.deepEqual(f.inputs, ['current input']);
  assert.deepEqual(f.sizes, [[60, 8]]);
});

test('恢复超时只断开浏览器，原 SSH 会话仍可重新接管', async (t) => {
  const f = fixture();
  t.after(() => f.session.close());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const expired = new Peer();
  f.session.attach(expired, false);
  t.mock.timers.tick(30_000);
  assert.equal(expired.closed, true);
  assert.equal(f.sshClosed, false);
  assert.equal(f.session.isClosed(), false);
  t.mock.timers.reset();
  const resumed = new Peer();
  f.session.attach(resumed, true);
  const restore = await resumed.wait('restore');
  f.session.completeRestore(resumed, restore.restoreId, 40, 5);
  await resumed.wait('restored');
  f.session.write(resumed, 'resumed');
  assert.deepEqual(f.inputs, ['resumed']);
});

test('断开超过保留期限后释放 SSH 与注册项，重复关闭不会重复释放', (t) => {
  const f = fixture();
  t.after(() => f.session.close());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const peer = new Peer();
  f.session.attach(peer, false);
  f.session.detach(peer);
  t.mock.timers.tick(1000);
  assert.equal(f.sshClosed, true);
  assert.equal(f.session.isClosed(), true);
  f.session.close();
  assert.equal(f.removed, 1);
});

test('SSH 结束前先发布排队的最后输出，再关闭浏览器连接', async (t) => {
  const f = fixture();
  t.after(() => f.session.close());
  const peer = new Peer();
  f.session.attach(peer, false);
  await peer.wait('restore');
  f.output('final output');
  f.finish();
  const output = await peer.wait('output');
  assert.equal(output.data, 'final output');
  // The flush operation follows output parsing in the same terminal queue.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(peer.closed, true);
  assert.equal(f.sshClosed, true);
});

test('后台暂停后维护最新状态，回前台接管原 SSH 并恢复输入', async (t) => {
  const f = fixture();
  t.after(() => f.session.close());
  const old = new Peer();
  f.session.attach(old, false);
  const first = await old.wait('restore');
  f.session.completeRestore(old, first.restoreId, 40, 5);
  await old.wait('restored');
  f.session.suspend(old);
  const count = old.messages.length;
  f.output('BACKGROUND_LATEST');
  const current = new Peer();
  f.session.attach(current, true);
  const latest = await current.wait('restore');
  assert.equal(old.messages.length, count);
  assert.ok(latest.data.includes('BACKGROUND_LATEST'));
  assert.equal(f.sshClosed, false);
  f.session.completeRestore(current, latest.restoreId, 40, 5);
  await current.wait('restored');
  f.session.write(current, 'resumed');
  assert.deepEqual(f.inputs, ['resumed']);
});

test('旧消费确认不释放新窗口，退出时最终快照保留未发输出', async (t) => {
  const f = fixture();
  t.after(() => f.session.close());
  const old = new Peer();
  f.session.attach(old, false);
  const previous = await old.wait('restore');
  const peer = new Peer();
  f.session.attach(peer, true);
  const current = await peer.wait('restore');
  for (let sequence = 1; sequence <= 12; sequence++) f.output(String(sequence));
  await peer.wait('output', (message) => message.sequence === 8);
  f.session.acknowledgeOutput(old, current.restoreId, 1);
  f.session.acknowledgeOutput(peer, previous.restoreId, 1);
  assert.equal(peer.messages.filter((message) => message.type === 'output').length, 8);
  f.finish();
  const final = await peer.wait('restore', (message) => message.restoreId !== current.restoreId);
  assert.ok(final.data.includes('123456789101112'));
  assert.equal(peer.closed, true);
});

test('尺寸不变时持续小块输出不会重启恢复，待发增量继续消费且输入开放', async (t) => {
  const f = fixture();
  t.after(() => f.session.close());
  const peer = new Peer();
  f.session.attach(peer, false);
  const snapshot = await peer.wait('restore');
  for (let i = 0; i < 9; i++) f.output('x');
  await peer.wait('output', (message) => message.sequence === 8);
  f.session.completeRestore(peer, snapshot.restoreId, 40, 5);
  await peer.wait('restored');
  f.session.acknowledgeOutput(peer, snapshot.restoreId, 1);
  const pending = await peer.wait('output', (message) => message.sequence === 9);
  assert.equal(pending.data, 'x');
  assert.equal(peer.messages.filter((message) => message.type === 'restore').length, 1);
  assert.deepEqual(f.sizes, []);
  f.session.write(peer, '\x03');
  assert.deepEqual(f.inputs, ['\x03']);
});

test('尺寸变化作废旧增量后只替换一次快照，恢复中输入明确丢弃', async (t) => {
  const f = fixture();
  t.after(() => f.session.close());
  const peer = new Peer();
  f.session.attach(peer, false);
  const first = await peer.wait('restore');
  for (let i = 0; i < 9; i++) f.output('x');
  await peer.wait('output', (message) => message.sequence === 8);
  const resized = f.nextResize();
  f.session.completeRestore(peer, first.restoreId, 60, 8);
  await resized;
  for (let i = 1; i <= 8; i++) f.session.acknowledgeOutput(peer, first.restoreId, i);
  f.session.write(peer, 'discarded\r');
  const second = await peer.wait('restore', (message) => message.restoreId !== first.restoreId);
  assert.deepEqual([second.cols, second.rows], [60, 8]);
  for (let i = 0; i < 9; i++) f.output('y');
  await peer.wait('output', (message) => message.sequence === second.sequence + 8);
  f.session.completeRestore(peer, second.restoreId, 60, 8);
  await peer.wait('restored', (message) => message.restoreId === second.restoreId);
  f.session.acknowledgeOutput(peer, second.restoreId, second.sequence + 1);
  await peer.wait('output', (message) => message.sequence === second.sequence + 9);
  assert.equal(peer.messages.filter((message) => message.type === 'restore').length, 2);
  assert.deepEqual(f.sizes, [[60, 8]]);
  f.session.write(peer, 'accepted');
  assert.deepEqual(f.inputs, ['accepted']);
});
