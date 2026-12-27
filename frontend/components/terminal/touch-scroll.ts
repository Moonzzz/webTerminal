import type { Terminal } from '@xterm/xterm';

const DRAG_PX = 10;
const LONG_PRESS_MS = 520;
const PAGE_SWIPE_PX = 48;
const MAX_MOUSE_STEPS = 4;
const MIN_FLING_SPEED = 0.32;
const VELOCITY_WINDOW_MS = 65;
const FLING_DECAY_MS = 150;

export function scrollMode(term: Pick<Terminal, 'modes' | 'buffer'>) {
  const tracking = term.modes.mouseTrackingMode;
  if (tracking !== 'none' && tracking !== 'x10') return 'mouse';
  return term.buffer.active.type === 'alternate' ? 'page' : 'history';
}

type Drag = {
  mode: ReturnType<typeof scrollMode>;
  startX: number;
  startY: number;
  lastY: number;
  time: number;
  rowHeight: number;
  remainder: number;
  velocity: number;
  vertical: boolean;
};

// Keep sub-row movement across touch events and momentum frames. The public
// xterm scroll API accepts integer rows, independent of renderer DOM structure.
export function consumeRows(drag: Pick<Drag, 'remainder' | 'rowHeight'>, pixels: number) {
  drag.remainder += pixels;
  const rows = Math.trunc(drag.remainder / drag.rowHeight) || 0;
  drag.remainder -= rows * drag.rowHeight;
  return rows;
}

// Smooth coalesced touch events without keeping a history of pointer positions.
// Changing direction must stop the previous motion immediately.
export function dragVelocity(previous: number, pixels: number, elapsed: number) {
  const speed = Math.max(-4, Math.min(4, pixels / Math.max(1, elapsed)));
  if (!previous || previous * speed < 0) return speed;
  return speed + (previous - speed) * Math.exp(-elapsed / VELOCITY_WINDOW_MS);
}

// Integrate the decay over the frame, so dropping frames changes the number
// of repaints, not the distance scrolled.
export function flingStep(speed: number, elapsed: number) {
  const velocity = speed * Math.exp(-Math.max(0, elapsed) / FLING_DECAY_MS);
  return { velocity, pixels: (speed - velocity) * FLING_DECAY_MS };
}

/** One touch sequence has a single outcome: native tap, copy, drag or cancellation. */
export function setupTerminalGestures(
  container: HTMLElement,
  term: Terminal,
  enabled: (mode: Drag['mode']) => boolean,
  copy: () => void
) {
  let drag: Drag | undefined;
  let pressTimer = 0;
  let momentum = 0;
  let suppressTap = false;

  function cancel() {
    window.clearTimeout(pressTimer);
    window.cancelAnimationFrame(momentum);
    drag = undefined;
  }

  function current(state: Drag) {
    return enabled(state.mode) && !term.hasSelection() && scrollMode(term) === state.mode;
  }

  function start(event: TouchEvent) {
    cancel();
    suppressTap = false;
    const mode = scrollMode(term);
    if (event.touches.length !== 1 || !enabled(mode)) return;
    const touch = event.touches[0];
    const root = term.element ?? container;
    const style = getComputedStyle(root);
    const height = root.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    drag = {
      mode,
      startX: touch.clientX, startY: touch.clientY, lastY: touch.clientY,
      time: event.timeStamp,
      rowHeight: Math.max(1, height / term.rows),
      remainder: 0, velocity: 0, vertical: false,
    };
    pressTimer = window.setTimeout(() => {
      if (!drag || !current(drag)) return;
      cancel();
      suppressTap = true;
      copy();
    }, LONG_PRESS_MS);
  }

  function scrollHistory(state: Drag, pixels: number) {
    const rows = consumeRows(state, pixels);
    if (rows) term.scrollLines(-rows);
  }

  function move(event: TouchEvent) {
    if (!drag || event.touches.length !== 1 || !current(drag)) {
      cancel();
      return;
    }
    const touch = event.touches[0];
    const dy = touch.clientY - drag.startY;
    if (!drag.vertical) {
      const dx = touch.clientX - drag.startX;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_PX) return;
      window.clearTimeout(pressTimer);
      suppressTap = true;
      if (Math.abs(dx) > Math.abs(dy)) {
        cancel();
        return;
      }
      drag.vertical = true;
    }
    if (event.cancelable) event.preventDefault();
    const pixels = touch.clientY - drag.lastY;
    const elapsed = Math.max(1, event.timeStamp - drag.time);
    drag.lastY = touch.clientY;
    drag.time = event.timeStamp;

    switch (drag.mode) {
      case 'history':
        drag.velocity = dragVelocity(drag.velocity, pixels, elapsed);
        scrollHistory(drag, pixels);
        break;
      case 'page':
        // No local history on the alternate screen. Never send a stream
        // of arrow keys or repeat a page command after the finger lifts.
        if (Math.abs(dy) >= PAGE_SWIPE_PX) {
          term.input(dy > 0 ? '\x1b[5~' : '\x1b[6~');
          cancel();
        }
        break;
      case 'mouse': {
        const rows = consumeRows(drag, pixels);
        for (let i = 0; i < Math.min(MAX_MOUSE_STEPS, Math.abs(rows)); i++) {
          // xterm chooses the negotiated protocol and clips the coordinates.
          term.element?.dispatchEvent(new WheelEvent('wheel', {
            bubbles: true, cancelable: true,
            clientX: touch.clientX, clientY: touch.clientY,
            deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: -Math.sign(rows),
          }));
        }
      }
    }
  }

  function end(event: TouchEvent) {
    const state = drag;
    cancel();
    if (suppressTap && event.cancelable) event.preventDefault();
    if (!state?.vertical || state.mode !== 'history' ||
        event.timeStamp - state.time > 100 || Math.abs(state.velocity) < MIN_FLING_SPEED) return;

    let last = performance.now();
    const step = (now: number) => {
      if (!current(state)) return;
      const next = flingStep(state.velocity, now - last);
      last = Math.max(last, now);
      state.velocity = next.velocity;
      scrollHistory(state, next.pixels);
      if (Math.abs(state.velocity) >= 0.05) momentum = window.requestAnimationFrame(step);
    };
    momentum = window.requestAnimationFrame(step);
  }

  const events = new AbortController();
  const options = { capture: true, passive: false, signal: events.signal };
  container.addEventListener('touchstart', start, options);
  container.addEventListener('touchmove', move, options);
  container.addEventListener('touchend', end, options);
  container.addEventListener('touchcancel', cancel, options);

  return {
    cancel,
    dispose() {
      cancel();
      events.abort();
    },
  };
}
