import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { dragDirection, type Direction } from './shortcut-composer';
import type { ShortcutItem } from './types';

const directions = ['arrow-up', 'arrow-right', 'arrow-down', 'arrow-left'] as const;
const names = ['上', '右', '下', '左'];

export function DirectionPad({ disabled, send }: {
  disabled: boolean;
  send: (item: ShortcutItem) => void;
}) {
  const origin = useRef<{ id: number; x: number; y: number } | null>(null);
  const [active, setActive] = useState<Direction>();
  const button = useRef<HTMLButtonElement>(null);

  function cancel() {
    const id = origin.current?.id;
    origin.current = null;
    setActive(undefined);
    if (id !== undefined && button.current?.hasPointerCapture(id)) button.current.releasePointerCapture(id);
  }

  useLayoutEffect(() => {
    if (disabled) cancel();
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, [disabled]);

  function direction(event: PointerEvent) {
    const start = origin.current;
    if (start && start.id === event.pointerId) {
      return dragDirection(event.clientX - start.x, event.clientY - start.y);
    }
  }

  return (
    <button ref={button} type="button" className="terminal-toolbar-button direction-pad"
      aria-label="方向键，拖动后松开发送，或使用键盘方向键"
      aria-keyshortcuts="ArrowUp ArrowRight ArrowDown ArrowLeft"
      disabled={disabled} data-direction={active}
      onContextMenu={e => e.preventDefault()}
      onPointerDown={e => {
        if (disabled || !e.isPrimary || e.button !== 0 || origin.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        origin.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      }}
      onPointerMove={e => {
        if (origin.current?.id === e.pointerId) setActive(direction(e));
      }}
      onPointerCancel={e => { if (origin.current?.id === e.pointerId) cancel(); }}
      onLostPointerCapture={e => { if (origin.current?.id === e.pointerId) cancel(); }}
      onPointerUp={e => {
        if (origin.current?.id !== e.pointerId) return;
        const actionId = direction(e);
        cancel();
        if (!disabled && actionId) send({ type: 'built-in', actionId });
      }}
      onKeyDown={e => {
        const actionId = directions.find(id => id.replace('-', '') === e.key.toLowerCase());
        if (!actionId || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
        e.preventDefault();
        if (!disabled && !e.repeat && !origin.current) send({ type: 'built-in', actionId });
      }}
    >
      <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" fill="none"
        stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        {directions.map((id, i) => (
          <path key={id} d="M11.8 7 16 2.8 20.2 7 M16 3v8" transform={'rotate(' + i * 90 + ' 16 16)'}
            className={active === id ? 'chosen' : undefined} />
        ))}
        <circle cx="16" cy="16" r="1.5" />
      </svg>
      {active && <span aria-hidden="true">{names[directions.indexOf(active)]}</span>}
    </button>
  );
}
