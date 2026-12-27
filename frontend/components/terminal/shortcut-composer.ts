import type { ShortcutActionId } from './types';

export type Direction = Extract<ShortcutActionId, `arrow-${string}`>;
export function dragDirection(dx: number, dy: number): Direction | undefined {
  const x = Math.abs(dx);
  const y = Math.abs(dy);
  if (Math.max(x, y) < 14 || Math.max(x, y) < Math.min(x, y) * 1.2) return;
  if (x > y) return dx > 0 ? 'arrow-right' : 'arrow-left';
  return dy > 0 ? 'arrow-down' : 'arrow-up';
}

const cursor = new Map(Object.entries({ Up: 'A', Down: 'B', Right: 'C', Left: 'D', Home: 'H', End: 'F' }));
const tilde = new Map(Object.entries({
  Insert: 2, Delete: 3, PgUp: 5, PgDn: 6, F5: 15, F6: 17, F7: 18, F8: 19,
  F9: 20, F10: 21, F11: 23, F12: 24,
}));
const simple = new Map(Object.entries({
  Esc: '\x1b', Tab: '\t', Enter: '\r', Backspace: '\x7f', Space: ' ',
}));
const functionKeys = ['F1', 'F2', 'F3', 'F4'];
export const keyGroups = {
  字母: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
  数字: [...'0123456789'],
  特殊键: [...simple.keys(), ...cursor.keys(), ...Array.from(tilde.keys()).slice(0, 4)],
  功能键: [...functionKeys, ...Array.from(tilde.keys()).slice(4)],
};

export type Binding = { input: string; applicationInput?: string };
export type Modifiers = { Ctrl: boolean; Alt: boolean; Shift: boolean };

// Traditional xterm sequences, without assuming an extended keyboard protocol.
export function composeKey(key: string, { Ctrl, Alt, Shift }: Modifiers): Binding | undefined {
  const modifier = 1 + Number(Shift) + Number(Alt) * 2 + Number(Ctrl) * 4;
  const prefix = Alt ? '\x1b' : '';
  if (/^[A-Z]$/.test(key)) {
    if (Ctrl && Shift) return;
    const letter = Ctrl ? String.fromCharCode(key.charCodeAt(0) - 64) : Shift ? key : key.toLowerCase();
    return { input: prefix + letter };
  }
  if (/^\d$/.test(key) && !Ctrl && !Shift) return { input: prefix + key };
  if (key === 'Tab' && modifier === 2) return { input: '\x1b[Z' };
  if (key === 'Space' && Ctrl && !Shift) return { input: prefix + '\x00' };
  if (simple.has(key) && !Ctrl && !Shift) return { input: prefix + simple.get(key)! };

  const code = cursor.get(key);
  if (code && modifier === 1) return { input: '\x1b[' + code, applicationInput: '\x1bO' + code };
  const fn = functionKeys.indexOf(key);
  if (fn >= 0 || code) {
    const suffix = code ?? 'PQRS'[fn];
    return { input: modifier === 1 ? '\x1bO' + suffix : '\x1b[1;' + modifier + suffix };
  }
  if (tilde.has(key)) {
    return { input: '\x1b[' + tilde.get(key) + (modifier === 1 ? '' : ';' + modifier) + '~' };
  }
}

export function preview(input: string) {
  return input.replace(/[\\\x00-\x1f\x7f]/g, char =>
    char === '\\' ? '\\\\' : '\\x' + char.charCodeAt(0).toString(16).padStart(2, '0'));
}
