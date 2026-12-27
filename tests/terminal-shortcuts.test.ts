import assert from 'node:assert/strict';
import test from 'node:test';
import type { Terminal } from '@xterm/xterm';
import { composeKey, dragDirection, preview } from '../frontend/components/terminal/shortcut-composer';
import { getDefaultShortcutItems, resolveShortcutInput } from '../frontend/components/terminal/shortcut-actions';
import { decodeShortcutInput, migrateShortcutItems, normalizeCustomShortcutDraft } from '../frontend/components/terminal/shortcut-storage';

const none = { Ctrl: false, Alt: false, Shift: false };
const ctrl = { ...none, Ctrl: true };
const terminal = (applicationCursorKeysMode: boolean) => ({ modes: { applicationCursorKeysMode } } as Terminal);

test('direction pad ignores center and ambiguous diagonals, then follows the dominant axis', () => {
  for (const [x, y] of [[0, 0], [13, 2], [32, 31]]) assert.equal(dragDirection(x, y), undefined);
  assert.equal(dragDirection(15, 0), 'arrow-right');
  assert.equal(dragDirection(-30, 12), 'arrow-left');
  assert.equal(dragDirection(20, 40), 'arrow-down');
  assert.equal(dragDirection(8, -20), 'arrow-up');
});

test('xterm modifiers, function keys, printable keys and unsupported combinations', () => {
  for (const [key, mods, value] of [
    ['C', ctrl, '\x03'], ['A', { ...none, Alt: true }, '\x1ba'], ['Z', { ...none, Shift: true }, 'Z'],
    ['9', none, '9'], ['Space', ctrl, '\x00'], ['Tab', { ...none, Shift: true }, '\x1b[Z'],
    ['F1', none, '\x1bOP'], ['F12', ctrl, '\x1b[24;5~'], ['Left', ctrl, '\x1b[1;5D'],
    ['Delete', { ...ctrl, Alt: true, Shift: true }, '\x1b[3;8~'],
    ['5', ctrl, undefined], ['Enter', ctrl, undefined], ['C', { ...ctrl, Shift: true }, undefined],
    ['F13', none, undefined],
  ] as const) assert.equal(composeKey(key, mods)?.input, value);
});

test('v1 and v2 presets migrate without changing explicit ordering or raw custom input', () => {
  const ids = ['tab', 'esc', 'ctrl-c', 'arrow-up', 'arrow-down', 'arrow-left', 'arrow-right'];
  const legacy = ids.map(actionId => ({ type: 'built-in', actionId }));
  assert.deepEqual(migrateShortcutItems(ids), getDefaultShortcutItems());
  assert.deepEqual(migrateShortcutItems(legacy), getDefaultShortcutItems());
  assert.deepEqual(migrateShortcutItems([]), []);
  const custom = { type: 'custom', label: 'old', id: 'old', input: '  \\e\r' };
  const ordered = [legacy[3], custom, legacy[0]];
  assert.deepEqual(migrateShortcutItems(ordered), ordered);
  assert.deepEqual(migrateShortcutItems([...legacy, custom]), [...legacy, custom]);
});

test('custom cursor bindings survive storage and resolve separately for each terminal mode', () => {
  const binding = composeKey('Up', none)!;
  const item = normalizeCustomShortcutDraft('up', binding.input, binding.applicationInput)!;
  const [stored] = migrateShortcutItems(JSON.parse(JSON.stringify([item])));
  assert.equal(resolveShortcutInput(stored, terminal(true)), '\x1bOA');
  assert.equal(resolveShortcutInput(stored, terminal(false)), '\x1b[A');
  assert.equal(resolveShortcutInput({ type: 'built-in', actionId: 'arrow-left' }, terminal(true)), '\x1bOD');
});

test('plain text stays literal, raw sequences reject malformed escapes and excess length', () => {
  const text = '  echo \\n \r';
  assert.equal(normalizeCustomShortcutDraft('test', text)?.input, text);
  assert.equal(decodeShortcutInput('\\e[3~\\x03\\r'), '\x1b[3~\x03\r');
  assert.equal(decodeShortcutInput(preview(text)), text);
  for (const invalid of ['\\', '\\u', '\\x1', '\\xgg']) assert.equal(decodeShortcutInput(invalid), undefined);
  assert.equal(normalizeCustomShortcutDraft('test', 'x'.repeat(257)), undefined);
});

test('legacy mixed keys survive a real storage read, edit and reload including literal escapes', async () => {
  const { readStoredShortcutItems, writeStoredShortcutItems } = await import('../frontend/components/terminal/shortcut-storage');
  const custom = { type: 'custom', id: 'custom-1', label: 'cmd', input: '\\e\r ' };
  const ordered = [{ type: 'built-in', actionId: 'arrow-down' }, custom, { type: 'built-in', actionId: 'esc' }];
  let raw = '';
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: {
      getItem: () => raw,
      setItem: (_key: string, value: string) => { raw = value; },
    } },
  });
  try {
    for (const version of [1, 2]) {
      raw = JSON.stringify({ version, items: version === 1 ? ['arrow-down', custom, 'esc'] : ordered });
      const items = readStoredShortcutItems();
      assert.deepEqual(items, ordered);
      writeStoredShortcutItems(items.reverse());
      assert.deepEqual(readStoredShortcutItems(), [...ordered].reverse());
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
