import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TerminalOutputFlow } from '../backend/lib/terminal-output-flow';
import type { ServerMessage } from '../shared/terminal-protocol';

function fixture() {
  const sent: Extract<ServerMessage, { type: 'output' }>[] = [];
  let snapshots = 0;
  const flow = new TerminalOutputFlow((output) => sent.push(output), () => { snapshots++; });
  return { flow, sent, get snapshots() { return snapshots; } };
}

test('空闲回显立即发送，消费确认释放窗口后才合并拥堵输出', () => {
  const f = fixture();
  f.flow.push('a', 1);
  assert.deepEqual(f.sent, [{ type: 'output', data: 'a', firstSequence: 1, sequence: 1 }]);
  for (let sequence = 2; sequence <= 12; sequence++) f.flow.push(String(sequence), sequence);
  assert.equal(f.sent.length, 8);
  f.flow.acknowledge(1);
  assert.deepEqual(f.sent.at(-1), { type: 'output', data: '9101112', firstSequence: 9, sequence: 12 });
  assert.equal(f.snapshots, 0);
});

test('无效或重复消费确认不能绕过消息和字节窗口', () => {
  const f = fixture();
  for (let sequence = 1; sequence <= 4; sequence++) f.flow.push('x'.repeat(128 * 1024), sequence);
  assert.equal(f.sent.length, 2);
  f.flow.acknowledge(999);
  assert.equal(f.sent.length, 2);
  f.flow.acknowledge(1);
  assert.equal(f.sent.length, 2);
  f.flow.acknowledge(1);
  assert.equal(f.sent.length, 2);
  f.flow.acknowledge(2);
  assert.equal(f.sent.length, 3);
  assert.deepEqual([f.sent[2].firstSequence, f.sent[2].sequence], [3, 4]);
});

test('后台未确认时输出始终有界，消费恢复后只请求一次最新快照', () => {
  for (const data of ['x', 'x'.repeat(64 * 1024)]) {
    const f = fixture();
    for (let sequence = 1; sequence <= 10_000; sequence++) f.flow.push(data, sequence);
    const sentBeforeAck = f.sent.slice();
    assert.ok(sentBeforeAck.length <= 8);
    assert.equal(f.flow.needsSnapshot, true);
    assert.equal(f.flow.hasPending, false);
    assert.equal(f.snapshots, 0);
    for (const output of sentBeforeAck) f.flow.acknowledge(output.sequence);
    assert.equal(f.snapshots, 1);
    f.flow.push('latest', 10_001);
    f.flow.acknowledge(1);
    assert.equal(f.snapshots, 1);
    assert.equal(f.sent.length, sentBeforeAck.length);
  }
});

test('尺寸屏障作废未发增量后必须等待在途输出消费，再切换快照', () => {
  const f = fixture();
  for (let sequence = 1; sequence <= 9; sequence++) f.flow.push('x', sequence);
  assert.equal(f.flow.hasPending, true);
  f.flow.invalidate();
  for (let sequence = 1; sequence <= 7; sequence++) f.flow.acknowledge(sequence);
  assert.equal(f.snapshots, 0);
  f.flow.acknowledge(8);
  assert.equal(f.snapshots, 1);
  assert.equal(f.sent.length, 8);
});
